import {
  Branch,
  CheckRun,
  CheckResult,
  CheckSuite,
  CherryPickRequest,
  Revision,
  type CheckStatus,
  type LoopId,
  type MergeRequestId,
  type BranchId,
  type ObjectId,
  type PrototypeSource,
  type RevisionId,
  type RoomId,
  type RunStatus,
} from '@kiln/protocol';
import type { Authority } from '../authority.ts';
import type { Session } from '../auth.ts';
import { staticCheckEvaluator, type CheckEvaluator } from '../checks/evaluator.ts';
import { now } from '../clock.ts';
import { invalid, notFound } from '../errors.ts';
import { asApiError } from '../generation/failure.ts';
import type {
  ComposeRequest,
  ProposedVariant,
  VariantGenerator,
} from '../generation/seam.ts';
import type { VariantGeneratorFor } from '../generation/room-provider.ts';
import { newBranchId, newRevisionId, newRunId } from '../ids.ts';
import type { RoomHub } from '../realtime/hub.ts';
import type { Repository } from '../store/repository.ts';
import { composeSections } from './sections.ts';
import { composeIncomplete, sectionDuplicate, sectionNotKept, sectionUnknown } from '../errors.ts';
import { ComposeSectionsResponse } from '../schemas.ts';
import type { ComposeSectionsBody, SynthesizeBody, SynthesizeResponse } from '../schemas.ts';

function exitCode(status: CheckStatus): number | null {
  if (status === 'passed') return 0;
  if (status === 'failed') return 1;
  return null;
}

/**
 * Cherry-pick synthesize: compose one candidate from the two branch revisions through
 * the variant generator seam (the configured provider when there is one, the
 * deterministic fusion otherwise), run the loop's pinned check suite over it with the
 * same evaluator a trial uses, record the run, and store the candidate server-side as
 * the merge's candidate revision. A client never supplies this content: `accept`
 * promotes what the server composed.
 *
 * A green attempt moves the merge to `synthesized`, which is what separates a merge
 * with a stored candidate from a merely proposed one; a red one names no candidate,
 * is marked `conflicted`, and drops back to `ready`. Either way the candidate revision
 * and its check run are immutable history, and only a human `accept` can promote it.
 */
export class MergeSynthesizer {
  private readonly repository: Repository;
  private readonly hub: RoomHub;
  private readonly authority: Authority;
  private readonly generatorFor: VariantGeneratorFor;
  private readonly evaluator: CheckEvaluator;

  constructor(
    repository: Repository,
    hub: RoomHub,
    authority: Authority,
    generatorFor: VariantGeneratorFor,
    evaluator: CheckEvaluator = staticCheckEvaluator,
  ) {
    this.repository = repository;
    this.hub = hub;
    this.authority = authority;
    this.generatorFor = generatorFor;
    this.evaluator = evaluator;
  }

  async synthesize(
    session: Session,
    roomId: RoomId,
    mergeId: MergeRequestId,
    input: SynthesizeBody,
  ): Promise<SynthesizeResponse> {
    const merge = this.repository.merge(mergeId);
    if (merge === null || merge.roomId !== roomId) {
      throw notFound(`merge ${mergeId} is not in room ${roomId}`);
    }
    const targetCard = this.authority.requireCard(roomId, merge.targetObjectId);
    const sourceCard = this.authority.requireCard(roomId, merge.sourceObjectId);
    // Synthesis is a proposal, not a promotion: an agent holding `revision.propose`
    // may build and measure the candidate, and still cannot accept it.
    this.authority.permit(session, 'revision.propose', roomId, targetCard.ownerSponsorId);
    if (merge.status === 'accepted') throw invalid(`merge ${mergeId} is already accepted`);
    if (merge.status === 'rejected') throw invalid(`merge ${mergeId} was rejected`);
    if (targetCard.type !== 'prototype' || sourceCard.type !== 'prototype') {
      throw invalid(
        `a synthesized candidate fuses prototype source; ` +
          `${sourceCard.type} -> ${targetCard.type} has nothing to fuse`,
      );
    }
    const targetRevision = this.requireRevisionOf(merge.targetObjectId, merge.targetRevisionId);
    const sourceRevision = this.requireRevisionOf(merge.sourceObjectId, merge.sourceRevisionId);
    if (targetRevision.payload.type !== 'prototype' || sourceRevision.payload.type !== 'prototype') {
      throw invalid('both merge revisions must carry prototype source');
    }
    const loop =
      input.loopId === undefined
        ? this.mergeLoop(roomId, merge)
        : this.requireMergeLoop(roomId, input.loopId, merge);
    const suite = this.requireSuite(loop.suiteId);
    // Fusion resolves the generator for this room too, so a room that brought its own
    // provider composes on it and a room without one keeps the injected default.
    const composed = await this.compose(
      {
        card: targetCard,
        sourceRevision: {
          revisionId: sourceRevision.revisionId,
          source: sourceRevision.payload.source,
        },
        targetRevision: {
          revisionId: targetRevision.revisionId,
          source: targetRevision.payload.source,
        },
        parts: merge.parts,
        suite,
      },
      this.generatorFor(roomId),
    );
    const head = this.repository.headRevision(merge.targetObjectId);
    if (head === null) throw invalid(`card ${merge.targetObjectId} has no revisions`);

    const startedAt = now();
    const startedAtMs = performance.now();
    const outcomes = this.evaluator.evaluate(composed.source, suite.checks);
    const durationMs = Math.max(0, Math.round(performance.now() - startedAtMs));
    const finishedAt = now();
    const results: CheckResult[] = outcomes.map((outcome) => ({
      checkId: outcome.checkId,
      status: outcome.status,
      exitCode: exitCode(outcome.status),
      detail: outcome.detail.slice(0, 1000),
      durationMs,
    }));
    const failed = outcomes.filter((outcome) => outcome.status === 'failed').length;
    const skipped = outcomes.filter((outcome) => outcome.status === 'skipped').length;
    // Green means every assertion passed: a skipped check is not evidence, exactly
    // as the loop refuses to keep a variant with skips.
    const green = outcomes.length > 0 && failed === 0 && skipped === 0;
    const runStatus: RunStatus = failed === 0 ? 'passed' : 'failed';

    const branch = this.mergeBranch(roomId, merge, targetRevision, session);
    const candidate = Revision.parse({
      revisionId: newRevisionId(),
      objectId: merge.targetObjectId,
      parentRevisionId: head.revisionId,
      seq: head.seq + 1,
      author: session.actor,
      payload: { ...targetRevision.payload, source: composed.source },
      createdAt: finishedAt,
    });
    const run = CheckRun.parse({
      id: newRunId(),
      suiteId: suite.id,
      roomId,
      objectId: merge.targetObjectId,
      revisionId: candidate.revisionId,
      status: runStatus,
      results,
      startedAt,
      finishedAt,
    });

    const updated = this.repository.transaction(() => {
      this.repository.insertRevision(candidate, roomId);
      this.repository.insertCheckRun(run);
      this.repository.updateBranchHead(branch.id, candidate.revisionId);
      return this.repository.recordSynthesis(merge.id, {
        candidateRevisionId: green ? candidate.revisionId : null,
        // A red attempt on a merge that had a candidate is no longer synthesized: it
        // falls back to `ready` so the status never claims a candidate that is gone.
        status: green ? 'synthesized' : merge.status === 'synthesized' ? 'ready' : merge.status,
        mergeBranchId: branch.id,
        attemptRevisionId: candidate.revisionId,
        conflict: green ? 'none' : 'conflicted',
        updatedAt: finishedAt,
      });
    });
    const merged = this.repository.branch(branch.id);
    if (merged === null) throw new Error(`merge branch ${branch.id} vanished during a synthesis`);

    this.hub.publish(roomId, (seq) => ({ type: 'server.checkRunRecorded', seq, run }));
    this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision: candidate }));
    this.authority.publishSnapshot(roomId);
    return {
      merge: updated,
      branch: merged,
      candidateRevisionId: green ? candidate.revisionId : null,
      revision: candidate,
      run,
    };
  }

  /** One composition, with its failures mapped onto the room's error surface. */
  private async compose(
    request: ComposeRequest,
    generator: VariantGenerator,
  ): Promise<ProposedVariant> {
    try {
      return await generator.compose(request);
    } catch (error) {
      const mapped = asApiError(error);
      if (mapped !== null) throw mapped;
      throw error;
    }
  }

  /** The branch the candidate is built on: created on the first attempt, reused after. */

  /**
   * Compose a candidate from chosen sections rather than whole branches.
   *
   * Each part names a branch, its kept revision, and the sections to take from it; the
   * server reads those sections out of that revision's TSX and splices them in the order
   * given, so the same list composes byte-identical source and a human can diff two
   * compositions. It records a real `CheckRun` against the composed source and stores the
   * candidate as the merge's attempt — and it never accepts: promotion stays a human act.
   */
  composeSections(
    session: Session,
    roomId: RoomId,
    mergeId: MergeRequestId,
    input: ComposeSectionsBody,
  ): ComposeSectionsResponse {
    const merge = this.repository.merge(mergeId);
    if (merge === null || merge.roomId !== roomId) {
      throw notFound(`merge ${mergeId} is not in room ${roomId}`);
    }
    const targetCard = this.authority.requireCard(roomId, merge.targetObjectId);
    // Composing is a proposal: it measures a candidate and promotes nothing.
    this.authority.permit(session, 'revision.propose', roomId, targetCard.ownerSponsorId);
    if (merge.status === 'accepted') throw invalid(`merge ${mergeId} is already accepted`);
    if (merge.status === 'rejected') throw invalid(`merge ${mergeId} was rejected`);

    const branches = new Set(input.parts.map((part) => part.fromBranchId));
    if (branches.size < 2) {
      throw composeIncomplete(
        `a compose needs two branches: this one names only ${[...branches].join(', ')}`,
      );
    }

    const resolved: {
      readonly fromBranchId: BranchId;
      readonly revisionId: RevisionId;
      readonly sectionKeys: readonly string[];
      readonly tsx: string;
      readonly source: PrototypeSource;
    }[] = [];
    for (const part of input.parts) {
      const branch = this.repository.branch(part.fromBranchId);
      if (branch === null || branch.roomId !== roomId) {
        throw notFound(`branch ${part.fromBranchId} is not in room ${roomId}`);
      }
      if (branch.id !== merge.sourceBranchId && branch.objectId !== merge.targetObjectId) {
        throw invalid(`branch ${part.fromBranchId} is not one of merge ${mergeId}'s branches`);
      }
      if (branch.headRevisionId !== part.revisionId) {
        throw sectionNotKept(
          `branch ${part.fromBranchId} keeps revision ${branch.headRevisionId}, not ${part.revisionId}: sections come from the kept revision`,
        );
      }
      const revision = this.requireRevisionOf(branch.objectId, part.revisionId);
      if (revision.payload.type !== 'prototype') {
        throw invalid(`revision ${part.revisionId} is a ${revision.payload.type}, which has no sections`);
      }
      resolved.push({
        fromBranchId: branch.id,
        revisionId: revision.revisionId,
        sectionKeys: part.sectionKeys,
        tsx: revision.payload.source.js,
        source: revision.payload.source,
      });
    }

    const frame = resolved[0];
    if (frame === undefined) throw composeIncomplete('a compose needs at least one part');
    const composed = composeSections({ parts: resolved, frame: frame.source });
    if (!composed.ok) {
      throw composed.refusal.kind === 'unknown-section'
        ? sectionUnknown(composed.refusal.reason)
        : sectionDuplicate(composed.refusal.reason);
    }

    const loop = this.mergeLoop(roomId, merge);
    const suite = this.requireSuite(loop.suiteId);
    const startedAt = now();
    const startedAtMs = performance.now();
    const outcomes = this.evaluator.evaluate(composed.source, suite.checks);
    const durationMs = Math.max(0, Math.round(performance.now() - startedAtMs));
    const finishedAt = now();
    const results: CheckResult[] = outcomes.map((outcome) => ({
      checkId: outcome.checkId,
      status: outcome.status,
      exitCode: exitCode(outcome.status),
      detail: outcome.detail.slice(0, 1000),
      durationMs,
    }));
    const failed = outcomes.filter((outcome) => outcome.status === 'failed').length;
    const skipped = outcomes.filter((outcome) => outcome.status === 'skipped').length;
    const green = outcomes.length > 0 && failed === 0 && skipped === 0;

    const head = this.repository.headRevision(merge.targetObjectId);
    if (head === null) throw invalid(`card ${merge.targetObjectId} has no revisions`);
    const targetRevision = this.requireRevisionOf(merge.targetObjectId, merge.targetRevisionId);
    if (targetRevision.payload.type !== 'prototype') {
      throw invalid('the merge target revision must carry prototype source');
    }
    const branch = this.mergeBranch(roomId, merge, targetRevision, session);
    const candidate = Revision.parse({
      revisionId: newRevisionId(),
      objectId: merge.targetObjectId,
      parentRevisionId: head.revisionId,
      seq: head.seq + 1,
      author: session.actor,
      payload: { ...targetRevision.payload, source: composed.source },
      createdAt: finishedAt,
    });
    const run = CheckRun.parse({
      id: newRunId(),
      suiteId: suite.id,
      roomId,
      objectId: merge.targetObjectId,
      revisionId: candidate.revisionId,
      status: failed === 0 ? 'passed' : 'failed',
      results,
      startedAt,
      finishedAt,
    });

    this.repository.transaction(() => {
      this.repository.insertRevision(candidate, roomId);
      this.repository.insertCheckRun(run);
      this.repository.updateBranchHead(branch.id, candidate.revisionId);
      this.repository.recordSynthesis(merge.id, {
        candidateRevisionId: green ? candidate.revisionId : null,
        status: green ? 'synthesized' : merge.status === 'synthesized' ? 'ready' : merge.status,
        mergeBranchId: branch.id,
        attemptRevisionId: candidate.revisionId,
        conflict: 'none',
        updatedAt: finishedAt,
      });
    });
    this.hub.publish(roomId, (seq) => ({ type: 'server.checkRunRecorded', seq, run }));
    this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision: candidate }));
    this.authority.publishSnapshot(roomId);

    return ComposeSectionsResponse.parse({
      mergeId: merge.id,
      revisionId: candidate.revisionId,
      source: composed.source,
      sections: composed.sections,
      run,
      green,
    });
  }

  private mergeBranch(
    roomId: RoomId,
    merge: CherryPickRequest,
    targetRevision: Revision,
    session: Session,
  ): Branch {
    const attempt = this.repository.mergeAttempt(merge.id);
    if (attempt.mergeBranchId !== null) {
      const existing = this.repository.branch(attempt.mergeBranchId);
      if (existing !== null) return existing;
    }
    const branch = Branch.parse({
      id: newBranchId(),
      roomId,
      objectId: merge.targetObjectId,
      name: `merge ${merge.id}`,
      parentRevisionId: merge.targetRevisionId,
      headRevisionId: targetRevision.revisionId,
      createdBy: session.actor,
      createdAt: now(),
    });
    this.repository.insertBranch(branch);
    return branch;
  }

  private requireRevisionOf(objectId: ObjectId, revisionId: Revision['revisionId']): Revision {
    const revision = this.repository.revision(revisionId);
    if (revision === null || revision.objectId !== objectId) {
      throw invalid(`revision ${revisionId} does not belong to ${objectId}`);
    }
    return revision;
  }

  private requireMergeLoop(roomId: RoomId, loopId: LoopId, merge: CherryPickRequest) {
    const loop = this.repository.loop(loopId);
    if (loop === null || loop.roomId !== roomId) {
      throw notFound(`loop ${loopId} is not in room ${roomId}`);
    }
    if (loop.objectId !== merge.targetObjectId && loop.objectId !== merge.sourceObjectId) {
      throw invalid(
        `loop ${loopId} measures ${loop.objectId}, not the merge target ${merge.targetObjectId} or its fork card ${merge.sourceObjectId}`,
      );
    }
    return loop;
  }

  /**
   * The loop whose suite gates the merge: the most recent one on the target card when
   * it has one, otherwise the race loop on the fork card (the merge's source).
   */
  private mergeLoop(roomId: RoomId, merge: CherryPickRequest) {
    const targetLoop = this.latestLoopOn(roomId, merge.targetObjectId);
    if (targetLoop !== null) return targetLoop;
    const forkLoop = this.latestLoopOn(roomId, merge.sourceObjectId);
    if (forkLoop !== null) return forkLoop;
    throw invalid(
      `neither the merge target ${merge.targetObjectId} nor its fork card ${merge.sourceObjectId} has a loop, so a candidate has no suite to measure`,
    );
  }

  private latestLoopOn(roomId: RoomId, objectId: ObjectId) {
    const loops = this.repository.loops(roomId).filter((loop) => loop.objectId === objectId);
    return loops[loops.length - 1] ?? null;
  }

  private requireSuite(suiteId: CheckSuite['id']): CheckSuite {
    const suite = this.repository.checkSuite(suiteId);
    if (suite === null) throw new Error(`check suite ${suiteId} is missing`);
    return suite;
  }
}
