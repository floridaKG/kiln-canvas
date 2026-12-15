import {
  AutoresearchLoop,
  Branch,
  CheckRun,
  CheckResult,
  CheckSuite,
  Revision,
  Trial,
  Variant,
  LoopId,
  VariantId,
  type BranchId,
  type CheckStatus,
  type MetricDirection,
  type LiveCheck,
  type ObjectId,
  type PrototypeSource,
  type RunId,
  type RevisionId,
  type RoomId,
  type RunStatus,
  type TrialOutcome,
} from '@kiln/protocol';
import type { Authority } from './authority.ts';
import type { Session } from './auth.ts';
import { staticCheckEvaluator, type CheckEvaluator, type CheckOutcome } from './checks/evaluator.ts';
import type { VisualEvaluator, VisualScreenshot } from './checks/visual.ts';
import { now } from './clock.ts';
import { invalid, notFound, upstream } from './errors.ts';
import { asApiError } from './generation/failure.ts';
import { renderSource } from './generation/render.ts';
import type { ProposedVariant, VariantGenerator, VariantRequest } from './generation/seam.ts';
import type { VariantGeneratorFor } from './generation/room-provider.ts';
import {
  newBranchId,
  newLoopId,
  newRunId,
  newRevisionId,
  newSuiteId,
  newTrialId,
  newVariantId,
} from './ids.ts';
import type { RoomHub } from './realtime/hub.ts';
import type {
  CreatedLoopResponse,
  CreateLoopBody,
  CreateVariantBody,
  CreatedVariantResponse,
  LoopTreeResponse,
  FrontierPoint,
  LoopFrontier,
  RaceBody,
  RaceCandidate,
  RaceResponse,
  RecordTrialBody,
  TrialResponse,
  VariantNode,
} from './schemas.ts';
import type { Repository } from './store/repository.ts';

function exitCode(status: CheckStatus): number | null {
  if (status === 'passed') return 0;
  if (status === 'failed') return 1;
  return null;
}

/** A measured race candidate plus the two things the wire shape does not carry. */
type ScoredCandidate = RaceCandidate & {
  readonly passes: boolean;
  readonly screenshots: readonly VisualScreenshot[];
};

/** The best of a set of measurements, in the loop's own direction. */
function bestOf(scores: readonly number[], direction: MetricDirection): number | null {
  if (scores.length === 0) return null;
  return direction === 'maximize' ? Math.max(...scores) : Math.min(...scores);
}

/**
 * The Try -> Measure -> Keep/Discard loop, offline. One iteration renders a variant
 * of a prototype revision, runs the loop's pinned check suite over it, records the
 * run and the trial, and lands a revision only when a human-acceptable candidate is
 * actually green. No model call, no network, no browser.
 */
export class LoopRunner {
  private readonly repository: Repository;
  private readonly hub: RoomHub;
  private readonly authority: Authority;
  private readonly generatorFor: VariantGeneratorFor;
  private readonly evaluator: CheckEvaluator;
  private readonly visual: VisualEvaluator | null;

  constructor(
    repository: Repository,
    hub: RoomHub,
    authority: Authority,
    generatorFor: VariantGeneratorFor,
    evaluator: CheckEvaluator = staticCheckEvaluator,
    visual: VisualEvaluator | null = null,
  ) {
    this.repository = repository;
    this.hub = hub;
    this.authority = authority;
    this.generatorFor = generatorFor;
    this.evaluator = evaluator;
    this.visual = visual;
  }

  createLoop(session: Session, roomId: RoomId, input: CreateLoopBody): CreatedLoopResponse {
    const card = this.authority.requireCard(roomId, input.objectId);
    this.authority.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
    if (card.type !== 'prototype') {
      throw invalid(`a loop measures a prototype; ${card.id} is a ${card.type} card`);
    }
    const createdAt = now();
    const suite = CheckSuite.parse({
      id: newSuiteId(),
      roomId,
      objectId: card.id,
      name: `${card.title} check bar`,
      checks: card.checkBar,
      createdAt,
    });
    const loop = AutoresearchLoop.parse({
      id: newLoopId(),
      roomId,
      objectId: card.id,
      suiteId: suite.id,
      metricName: input.metricName,
      direction: input.direction,
      iterationBudget: input.iterationBudget,
      iterationsUsed: 0,
      status: 'running',
      bestScore: null,
      bestVariantId: null,
      createdAt,
    });
    this.repository.transaction(() => {
      this.repository.insertCheckSuite(suite);
      this.repository.insertLoop(loop);
    });
    return { loop, suite };
  }

  /**
   * Enters one direction into the race. A variant is bound to a branch and a
   * revision, may name a parent variant (a direction derived from an earlier kept
   * variant), and carries no measurement yet: `recordTrial` measures it.
   */
  createVariant(
    session: Session,
    roomId: RoomId,
    loopId: LoopId,
    input: CreateVariantBody,
  ): CreatedVariantResponse {
    const loop = this.requireLoop(roomId, loopId);
    const card = this.authority.requireCard(roomId, loop.objectId);
    this.authority.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
    if (loop.status === 'converged' || loop.status === 'abandoned') {
      throw invalid(`loop ${loop.id} is ${loop.status}`);
    }
    const branch = this.requireBranch(roomId, loop.objectId, input.branchId);
    const revision = this.requireBoundRevision(loop.objectId, branch, input.revisionId);
    const parent =
      input.parentVariantId === undefined
        ? null
        : this.requireParentVariant(loop, input.parentVariantId);
    const createdAt = now();
    const rationale = input.direction.rationale ?? null;
    const variant = Variant.parse({
      id: newVariantId(),
      loopId: loop.id,
      branchId: branch.id,
      label: input.direction.label,
      params: input.params,
      revisionId: revision.revisionId,
      parentVariantId: parent === null ? null : parent.id,
      direction: { label: input.direction.label, rationale },
      createdAt,
    });
    this.repository.insertVariant(variant);
    // A direction is now a protocol event: persist, then broadcast the variant itself
    // and the loop it belongs to, so a live client never needs a snapshot to learn
    // that the tree grew.
    this.publishVariant(roomId, variant);
    this.publishLoopUpdate(roomId, loop, null);
    return { variant, branch, revision };
  }

  /**
   * The variant tree: roots plus every descendant, each with the branch and revision
   * it is bound to, its trials with their deltas, its best score and whether it was
   * kept or discarded. One read rebuilds the whole race.
   */
  /**
   * The score frontier: every measured variant, in trial order, with its parent link and
   * the best score so far. The running best is computed here so a client plotting a
   * climbing line never has to re-derive it, and the order is the measurement order, not
   * a re-sort of equal scores.
   */
  frontier(session: Session, roomId: RoomId, loopId: LoopId): LoopFrontier {
    const loop = this.requireLoop(roomId, loopId);
    const card = this.authority.requireCard(roomId, loop.objectId);
    this.authority.permit(session, 'room.read', roomId, card.ownerSponsorId);
    const variants = new Map(
      this.repository.variantsForLoop(loop.id).map((variant) => [variant.id, variant]),
    );
    const trials = this.repository.trialsForLoop(loop.id);
    const measuredAt = new Map(trials.map((trial, index) => [trial.variantId, index + 1]));
    const points: FrontierPoint[] = [];
    let running: number | null = null;
    for (const [index, trial] of trials.entries()) {
      const variant = variants.get(trial.variantId);
      if (variant === undefined) {
        throw new Error(`trial ${trial.id} names a missing variant ${trial.variantId}`);
      }
      running =
        running === null
          ? trial.score
          : loop.direction === 'maximize'
            ? Math.max(running, trial.score)
            : Math.min(running, trial.score);
      points.push({
        variantId: variant.id,
        parentVariantId: variant.parentVariantId,
        label: variant.label,
        trialSeq: measuredAt.get(variant.id) ?? index + 1,
        trialId: trial.id,
        score: trial.score,
        scoreDelta: trial.scoreDelta,
        frontierScore: running,
        state: this.stateOfTrial(trial, variants),
      });
    }
    points.sort((left, right) => left.trialSeq - right.trialSeq);
    return {
      loopId: loop.id,
      objectId: loop.objectId,
      direction: loop.direction,
      metricName: loop.metricName,
      bestScore: loop.bestScore,
      bestVariantId: loop.bestVariantId,
      points,
    };
  }

  /** A trial's outcome decides its variant's state; an unmeasured variant is pending. */
  private stateOfTrial(
    trial: Trial,
    variants: ReadonlyMap<string, Variant>,
  ): 'kept' | 'discarded' | 'pending' {
    if (trial.outcome.outcome === 'keep') return 'kept';
    if (trial.outcome.outcome === 'discard') return 'discarded';
    return variants.has(trial.variantId) ? 'pending' : 'pending';
  }

  loopTree(session: Session, roomId: RoomId, loopId: LoopId): LoopTreeResponse {
    const loop = this.requireLoop(roomId, loopId);
    const card = this.authority.requireCard(roomId, loop.objectId);
    this.authority.permit(session, 'room.read', roomId, card.ownerSponsorId);
    const suite = this.repository.checkSuite(loop.suiteId);
    if (suite === null) throw new Error(`loop ${loop.id} references a missing suite ${loop.suiteId}`);
    const variants = this.repository.variantsForLoop(loop.id);
    const trials = this.repository.trialsForLoop(loop.id);
    const branches = new Map(
      this.repository.branchesForObject(loop.objectId).map((branch) => [branch.id, branch]),
    );
    const sources = this.repository.variantSourcesForLoop(loop.id);
    const nodes: VariantNode[] = [];
    for (const variant of variants) {
      const branch = branches.get(variant.branchId);
      if (branch === undefined) {
        throw new Error(`variant ${variant.id} is bound to a missing branch ${variant.branchId}`);
      }
      const revision = this.repository.revision(variant.revisionId);
      if (revision === null) {
        throw new Error(`variant ${variant.id} is bound to a missing revision ${variant.revisionId}`);
      }
      const measured = trials.filter((trial) => trial.variantId === variant.id);
      nodes.push({
        variant,
        branch,
        revision,
        source: sources.get(variant.id) ?? null,
        trials: measured,
        bestScore: bestOf(
          measured.map((trial) => trial.score),
          loop.direction,
        ),
        state: this.variantState(measured),
        childVariantIds: variants
          .filter((candidate) => candidate.parentVariantId === variant.id)
          .map((candidate) => candidate.id),
      });
    }
    const known = new Set(nodes.map((node) => node.variant.id));
    return {
      loop,
      suite,
      roots: nodes
        .filter(
          (node) =>
            node.variant.parentVariantId === null || !known.has(node.variant.parentVariantId),
        )
        .map((node) => node.variant.id),
      variants: nodes,
    };
  }

  /**
   * Race Directions: ask the generator for `count` candidates, measure every one with
   * the loop's pinned suite, persist a variant, a run and a trial per candidate, and
   * keep only the best passing one. A race is one step for the human and `count`
   * iterations for the loop, so the budget is checked up front.
   */
  async race(
    session: Session,
    roomId: RoomId,
    loopId: LoopId,
    input: RaceBody,
  ): Promise<RaceResponse> {
    const loop = this.requireLoop(roomId, loopId);
    const card = this.authority.requireCard(roomId, loop.objectId);
    this.authority.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
    if (loop.status === 'converged' || loop.status === 'abandoned') {
      throw invalid(`loop ${loop.id} is ${loop.status}`);
    }
    const remaining = loop.iterationBudget - loop.iterationsUsed;
    if (input.count > remaining) {
      throw invalid(
        `loop ${loop.id} has ${remaining} iteration(s) left and the race asks for ${input.count}`,
      );
    }
    if (card.type !== 'prototype') {
      throw invalid(`a race measures a prototype; ${card.id} is a ${card.type} card`);
    }
    const suite = this.repository.checkSuite(loop.suiteId);
    if (suite === null) throw new Error(`loop ${loop.id} references a missing suite ${loop.suiteId}`);
    const head = this.repository.headRevision(loop.objectId);
    if (head === null) throw invalid(`card ${loop.objectId} has no revisions`);
    if (head.payload.type !== 'prototype') {
      throw invalid(`revision ${head.revisionId} carries no prototype source to measure`);
    }
    // The generator is resolved for this room at call time: a room with its own
    // provider generates against it, every other room keeps the injected default.
    const proposed = await this.generate(
      {
        card,
        baseRevision: { revisionId: head.revisionId, source: head.payload.source },
        suite,
        count: input.count,
        ...(input.direction === undefined ? {} : { direction: input.direction }),
      },
      this.generatorFor(roomId),
    );
    const branch = this.raceBranch(roomId, loop, head, session);
    const prior = this.repository.trialsForLoop(loop.id);
    const baseline = prior[0] === undefined ? 0 : prior[0].score;

    const candidates: ScoredCandidate[] = [];
    for (const candidate of proposed) {
      const startedAt = now();
      const runId = newRunId();
      const measured = await this.measure(candidate.source, suite.checks);
      const outcomes = measured.outcomes;
      const durationMs = measured.durationMs;
      const finishedAt = now();
      const results: CheckResult[] = outcomes.map((outcome) => ({
        checkId: outcome.checkId,
        status: outcome.status,
        exitCode: exitCode(outcome.status),
        detail: outcome.detail.slice(0, 1000),
        durationMs,
      }));
      const passed = outcomes.filter((outcome) => outcome.status === 'passed').length;
      const failed = outcomes.filter((outcome) => outcome.status === 'failed').length;
      const skipped = outcomes.filter((outcome) => outcome.status === 'skipped').length;
      const total = outcomes.length;
      const score = total === 0 ? 0 : passed / total;
      const run = CheckRun.parse({
        id: runId,
        suiteId: suite.id,
        roomId,
        objectId: loop.objectId,
        revisionId: head.revisionId,
        status: failed === 0 ? 'passed' : 'failed',
        results,
        startedAt,
        finishedAt,
      });
      const variant = Variant.parse({
        id: newVariantId(),
        loopId: loop.id,
        branchId: branch.id,
        label: candidate.direction.label,
        params: {},
        revisionId: head.revisionId,
        // A race proposes fresh directions from the loop's head, so every candidate
        // is a root: it descends from no earlier variant.
        parentVariantId: null,
        direction: {
          label: candidate.direction.label,
          rationale: candidate.direction.rationale,
        },
        createdAt: startedAt,
      });
      const trial = Trial.parse({
        id: newTrialId(),
        loopId: loop.id,
        variantId: variant.id,
        runId: run.id,
        score,
        scoreDelta: score - baseline,
        outcome: { outcome: 'discard' },
        measuredAt: finishedAt,
      });
      candidates.push({
        variant,
        run,
        trial,
        source: candidate.source,
        screenshots: measured.screenshots,
        // A skipped check is not evidence, so only a clean candidate can be kept.
        passes: total > 0 && failed === 0 && skipped === 0,
      });
    }

    const winner = this.winnerOf(candidates, loop.direction);
    const produced: Revision | null =
      winner === null
        ? null
        : Revision.parse({
            revisionId: newRevisionId(),
            objectId: loop.objectId,
            parentRevisionId: head.revisionId,
            seq: head.seq + 1,
            author: session.actor,
            payload: { ...head.payload, source: winner.source },
            createdAt: now(),
          });
    // One decision per candidate: only the winner carries the revision it landed.
    const decided = candidates.map((candidate) => ({
      candidate,
      trial:
        produced !== null && candidate.variant.id === winner?.variant.id
          ? Trial.parse({
              ...candidate.trial,
              outcome: { outcome: 'keep', producedRevisionId: produced.revisionId },
            })
          : candidate.trial,
    }));
    const measured = [...prior, ...decided.map((entry) => entry.trial)];
    const bestScore = bestOf(
      measured.map((entry) => entry.score),
      loop.direction,
    );
    const bestVariantId = this.bestVariantOf(measured, loop.direction);
    const iterationsUsed = loop.iterationsUsed + decided.length;
    const nextStatus = iterationsUsed >= loop.iterationBudget ? 'converged' : 'running';

    const updated = this.repository.transaction(() => {
      for (const { candidate, trial } of decided) {
        this.repository.insertVariant(candidate.variant);
        this.repository.insertVariantSource(candidate.variant.id, candidate.source);
        this.repository.insertCheckRun(candidate.run);
        this.repository.insertTrial(trial, roomId);
      }
      for (const { candidate } of decided) {
        this.storeScreenshots(
          roomId,
          loop.objectId,
          candidate.run.revisionId,
          candidate.run.id,
          candidate.screenshots,
        );
      }
      if (produced !== null) {
        this.repository.insertRevision(produced, roomId);
        this.repository.updateCardContent(loop.objectId, produced.payload, produced.createdAt);
        this.repository.updateBranchHead(branch.id, produced.revisionId);
        // The kept candidate's shots belong to the revision it produced: that is the
        // revision a canvas shows when it opens the winner.
        if (winner !== null) {
          this.storeScreenshots(
            roomId,
            loop.objectId,
            produced.revisionId,
            winner.run.id,
            winner.screenshots,
          );
        }
      }
      this.repository.updateLoopBest(loop.id, bestScore, bestVariantId);
      const progressed = this.repository.updateLoopProgress(loop.id, iterationsUsed, nextStatus);
      const raced = this.repository.branch(branch.id);
      if (raced === null) throw new Error(`race branch ${branch.id} vanished during a race`);
      return { loop: progressed, branch: raced };
    });

    // Persist-before-broadcast, in tree order: the variant exists before the run that
    // measured it and the trial that decided it, and the loop update lands last with
    // the best score and the delta of the trials that just arrived.
    for (const { candidate, trial } of decided) {
      this.publishVariant(roomId, candidate.variant);
      this.hub.publish(roomId, (seq) => ({ type: 'server.checkRunRecorded', seq, run: candidate.run }));
      this.hub.publish(roomId, (seq) => ({ type: 'server.trialRecorded', seq, trial }));
    }
    this.publishLoopUpdate(
      roomId,
      updated.loop,
      decided[decided.length - 1]?.trial.scoreDelta ?? null,
    );
    if (produced !== null) {
      this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision: produced }));
      this.hub.publish(roomId, (seq) => ({
        type: 'server.cardDelta',
        seq,
        delta: { op: 'upsert', card: this.authority.requireCard(roomId, loop.objectId) },
      }));
      this.authority.publishStaleness(roomId, loop.objectId);
    }
    return {
      loop: updated.loop,
      branch: updated.branch,
      variants: decided.map(({ candidate, trial }) => ({
        variant: candidate.variant,
        run: candidate.run,
        trial,
        source: candidate.source,
      })),
      keptVariantId: winner === null ? null : winner.variant.id,
      keptRevisionId: produced === null ? null : produced.revisionId,
    };
  }

  async recordTrial(
    session: Session,
    roomId: RoomId,
    loopId: LoopId,
    input: RecordTrialBody,
  ): Promise<TrialResponse> {
    const loop = this.requireLoop(roomId, loopId);
    const card = this.authority.requireCard(roomId, loop.objectId);
    this.authority.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
    if (loop.status === 'converged' || loop.status === 'abandoned') {
      throw invalid(`loop ${loop.id} is ${loop.status}`);
    }
    if (loop.iterationsUsed >= loop.iterationBudget) {
      throw invalid(`loop ${loop.id} has used its ${loop.iterationBudget} iterations`);
    }
    const branch = this.repository.branch(input.branchId);
    if (branch === null || branch.roomId !== roomId || branch.objectId !== loop.objectId) {
      throw invalid(`branch ${input.branchId} is not a branch of ${loop.objectId}`);
    }
    const baseRevision = this.repository.revision(input.revisionId);
    if (baseRevision === null || baseRevision.objectId !== loop.objectId) {
      throw invalid(`revision ${input.revisionId} does not belong to ${loop.objectId}`);
    }
    if (baseRevision.payload.type !== 'prototype') {
      throw invalid(`revision ${input.revisionId} carries no prototype source to measure`);
    }
    const suite = this.repository.checkSuite(loop.suiteId);
    if (suite === null) throw new Error(`loop ${loop.id} references a missing suite ${loop.suiteId}`);
    const head = this.repository.headRevision(loop.objectId);
    if (head === null) throw invalid(`card ${loop.objectId} has no revisions`);

    const raced = this.resolveRacedVariant(loop, input, branch, baseRevision);
    const startedAt = now();
    const rendered = renderSource(baseRevision.payload.source, raced.params);
    const runId = newRunId();
    const evaluated = await this.measure(rendered, suite.checks);
    const outcomes = evaluated.outcomes;
    const durationMs = evaluated.durationMs;
    const finishedAt = now();

    const results: CheckResult[] = outcomes.map((outcome) => ({
      checkId: outcome.checkId,
      status: outcome.status,
      exitCode: exitCode(outcome.status),
      detail: outcome.detail.slice(0, 1000),
      durationMs,
    }));
    const passed = outcomes.filter((outcome) => outcome.status === 'passed').length;
    const failed = outcomes.filter((outcome) => outcome.status === 'failed').length;
    const skipped = outcomes.filter((outcome) => outcome.status === 'skipped').length;
    const total = outcomes.length;
    // A skipped check is not evidence, so a variant with skips is not kept.
    const keep = total > 0 && failed === 0 && skipped === 0;
    const runStatus: RunStatus = failed === 0 ? 'passed' : 'failed';
    const score = total === 0 ? 0 : passed / total;

    const variant =
      raced.variant ??
      Variant.parse({
        id: newVariantId(),
        loopId: loop.id,
        branchId: branch.id,
        label: input.label,
        params: input.params,
        revisionId: baseRevision.revisionId,
        parentVariantId: null,
        direction: { label: input.label, rationale: null },
        createdAt: startedAt,
      });
    const run = CheckRun.parse({
      id: runId,
      suiteId: suite.id,
      roomId,
      objectId: loop.objectId,
      revisionId: baseRevision.revisionId,
      status: runStatus,
      results,
      startedAt,
      finishedAt,
    });
    const produced: Revision | null = keep
      ? Revision.parse({
          revisionId: newRevisionId(),
          objectId: loop.objectId,
          parentRevisionId: head.revisionId,
          seq: head.seq + 1,
          author: session.actor,
          payload: { ...baseRevision.payload, source: rendered },
          createdAt: finishedAt,
        })
      : null;
    const outcome: TrialOutcome =
      produced === null
        ? { outcome: 'discard' }
        : { outcome: 'keep', producedRevisionId: produced.revisionId };
    // The delta is measured against the direction this variant descends from: its
    // parent variant's best, or the loop's baseline (its first trial) when it is a
    // root. A root's first trial therefore deltas against 0. It is computed before the
    // trial is built, so the stored row and the wire shape carry one value.
    const prior = this.repository.trialsForLoop(loop.id);
    const reference = this.referenceScore(loop, raced.parentVariantId, prior);
    const scoreDelta = score - reference;
    const trial = Trial.parse({
      id: newTrialId(),
      loopId: loop.id,
      variantId: variant.id,
      runId: run.id,
      score,
      scoreDelta,
      outcome,
      measuredAt: finishedAt,
    });

    const measured = [...prior, trial];
    const bestScore = bestOf(
      measured.map((entry) => entry.score),
      loop.direction,
    );
    const bestVariantId = this.bestVariantOf(measured, loop.direction);

    const iterationsUsed = loop.iterationsUsed + 1;
    const nextStatus = iterationsUsed >= loop.iterationBudget ? 'converged' : 'running';
    const updatedLoop = this.repository.transaction(() => {
      if (raced.variant === null) {
        this.repository.insertVariant(variant);
      }
      this.repository.insertCheckRun(run);
      this.repository.insertTrial(trial, roomId);
      this.storeScreenshots(
        roomId,
        loop.objectId,
        run.revisionId,
        run.id,
        evaluated.screenshots,
      );
      if (produced !== null) {
        this.repository.insertRevision(produced, roomId);
        this.repository.updateCardContent(loop.objectId, produced.payload, finishedAt);
        this.repository.updateBranchHead(branch.id, produced.revisionId);
      }
      this.repository.updateLoopBest(loop.id, bestScore, bestVariantId);
      return this.repository.updateLoopProgress(loop.id, iterationsUsed, nextStatus);
    });

    if (raced.variant === null) this.publishVariant(roomId, variant);
    this.hub.publish(roomId, (seq) => ({ type: 'server.checkRunRecorded', seq, run }));
    this.hub.publish(roomId, (seq) => ({ type: 'server.trialRecorded', seq, trial }));
    this.publishLoopUpdate(roomId, updatedLoop, scoreDelta);
    if (produced !== null) {
      this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision: produced }));
      this.hub.publish(roomId, (seq) => ({
        type: 'server.cardDelta',
        seq,
        delta: { op: 'upsert', card: this.authority.requireCard(roomId, loop.objectId) },
      }));
      this.authority.publishStaleness(roomId, loop.objectId);
    }
    return { variant, run, trial, loop: updatedLoop };
  }

  /**
   * One measurement, behind the seam. With a browser evaluator the candidate really runs:
   * the checks are answered by the page, and the shots come back to be stored once the
   * run row exists. Without one the deterministic evaluator answers, and the run is
   * exactly what it always was.
   */
  private async measure(
    source: PrototypeSource,
    checks: readonly LiveCheck[],
  ): Promise<{
    readonly outcomes: readonly CheckOutcome[];
    readonly durationMs: number;
    readonly screenshots: readonly VisualScreenshot[];
  }> {
    const startedAtMs = performance.now();
    if (this.visual === null) {
      const outcomes = this.evaluator.evaluate(source, checks);
      return {
        outcomes,
        durationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
        screenshots: [],
      };
    }
    const result = await this.visual.evaluate({ source, checks });
    return {
      outcomes: result.outcomes,
      durationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
      screenshots: result.screenshots,
    };
  }

  /**
   * Stores a measured candidate's shots. Called after the `CheckRun` row exists, because
   * a shot belongs to a run and the foreign key says so.
   */
  private storeScreenshots(
    roomId: RoomId,
    objectId: ObjectId,
    revisionId: RevisionId,
    runId: RunId,
    screenshots: readonly VisualScreenshot[],
  ): void {
    const at = now();
    for (const shot of screenshots) {
      this.repository.insertScreenshot({
        runId,
        roomId,
        objectId,
        revisionId,
        viewport: shot.viewport,
        contentType: shot.contentType,
        byteSize: shot.bytes.byteLength,
        bytes: shot.bytes,
        createdAt: at,
      });
    }
  }

  /** One generator call, with its failures mapped onto the room's error surface. */
  private async generate(
    request: VariantRequest,
    generator: VariantGenerator,
  ): Promise<readonly ProposedVariant[]> {
    let proposed: readonly ProposedVariant[];
    try {
      proposed = await generator.generate(request);
    } catch (error) {
      const mapped = asApiError(error);
      if (mapped !== null) throw mapped;
      throw error;
    }
    if (proposed.length === 0) {
      throw upstream(`the variant generator proposed no candidates for loop ${request.suite.objectId}`);
    }
    return proposed;
  }

  /**
   * A race needs a branch to bind its variants to, and reusing one named after the
   * loop keeps a second race in the same place instead of minting a branch per run.
   * The race branch follows the card's head, so a variant is always bound to a
   * revision the branch actually has.
   */
  private raceBranch(
    roomId: RoomId,
    loop: AutoresearchLoop,
    head: Revision,
    session: Session,
  ): Branch {
    const name = `race ${loop.id}`;
    const existing = this.repository
      .branchesForObject(loop.objectId)
      .find((branch) => branch.name === name);
    if (existing !== undefined) {
      if (existing.headRevisionId !== head.revisionId) {
        this.repository.updateBranchHead(existing.id, head.revisionId);
      }
      const updated = this.repository.branch(existing.id);
      if (updated === null) throw new Error(`race branch ${existing.id} vanished during a race`);
      return updated;
    }
    const branch = Branch.parse({
      id: newBranchId(),
      roomId,
      objectId: loop.objectId,
      name,
      parentRevisionId: head.revisionId,
      headRevisionId: head.revisionId,
      createdBy: session.actor,
      createdAt: now(),
    });
    this.repository.insertBranch(branch);
    return branch;
  }

  /** The best passing candidate; a tie keeps the earlier one. */
  private winnerOf(
    candidates: readonly ScoredCandidate[],
    direction: MetricDirection,
  ): ScoredCandidate | null {
    let winner: ScoredCandidate | null = null;
    for (const candidate of candidates) {
      if (!candidate.passes) continue;
      if (winner === null) {
        winner = candidate;
        continue;
      }
      const improves =
        direction === 'maximize'
          ? candidate.trial.score > winner.trial.score
          : candidate.trial.score < winner.trial.score;
      if (improves) winner = candidate;
    }
    return winner;
  }

  private requireLoop(roomId: RoomId, loopId: LoopId): AutoresearchLoop {
    const loop = this.repository.loop(loopId);
    if (loop === null || loop.roomId !== roomId) {
      throw notFound(`loop ${loopId} is not in room ${roomId}`);
    }
    return loop;
  }

  private requireBranch(roomId: RoomId, objectId: ObjectId, branchId: BranchId): Branch {
    const branch = this.repository.branch(branchId);
    if (branch === null || branch.roomId !== roomId || branch.objectId !== objectId) {
      throw invalid(`branch ${branchId} is not a branch of ${objectId}`);
    }
    return branch;
  }

  /**
   * A variant is bound to a revision on its branch: the branch's parent revision
   * (the fork point) or its head (what the branch has landed since). Anything else
   * is a revision the branch never had, so the binding would be a fiction.
   */
  private requireBoundRevision(
    objectId: ObjectId,
    branch: Branch,
    revisionId: RevisionId,
  ): Revision {
    const revision = this.repository.revision(revisionId);
    if (revision === null || revision.objectId !== objectId) {
      throw invalid(`revision ${revisionId} does not belong to ${objectId}`);
    }
    if (
      revision.revisionId !== branch.parentRevisionId &&
      revision.revisionId !== branch.headRevisionId
    ) {
      throw invalid(
        `revision ${revisionId} is not bound to branch ${branch.id} (parent ${branch.parentRevisionId}, head ${branch.headRevisionId})`,
      );
    }
    return revision;
  }

  private requireParentVariant(loop: AutoresearchLoop, variantId: VariantId): Variant {
    const parent = this.repository.variant(variantId);
    if (parent === null || parent.loopId !== loop.id) {
      throw invalid(`parent variant ${variantId} is not a variant of loop ${loop.id}`);
    }
    return parent;
  }


  private variantState(trials: readonly Trial[]): VariantNode['state'] {
    if (trials.length === 0) return 'pending';
    return trials.some((trial) => trial.outcome.outcome === 'keep') ? 'kept' : 'discarded';
  }

  /**
   * A trial either measures a variant the caller already entered into the race, or
   * mints one on the spot (the v1 shape). The raced variant supplies its own params,
   * branch and revision, so a measurement can never be attributed to a direction it
   * did not come from.
   */
  private resolveRacedVariant(
    loop: AutoresearchLoop,
    input: RecordTrialBody,
    branch: Branch,
    baseRevision: Revision,
  ): {
    readonly variant: Variant | null;
    readonly params: Readonly<Record<string, string | number | boolean>>;
    readonly parentVariantId: VariantId | null;
  } {
    if (input.variantId === undefined) {
      return { variant: null, params: input.params, parentVariantId: null };
    }
    const variant = this.repository.variant(input.variantId);
    if (variant === null || variant.loopId !== loop.id) {
      throw invalid(`variant ${input.variantId} is not a variant of loop ${loop.id}`);
    }
    if (variant.branchId !== branch.id) {
      throw invalid(`variant ${variant.id} is bound to branch ${variant.branchId}, not ${branch.id}`);
    }
    if (variant.revisionId !== baseRevision.revisionId) {
      throw invalid(
        `variant ${variant.id} is bound to revision ${variant.revisionId}, not ${baseRevision.revisionId}`,
      );
    }
    return { variant, params: variant.params, parentVariantId: variant.parentVariantId };
  }

  private referenceScore(
    loop: AutoresearchLoop,
    parentVariantId: VariantId | null,
    prior: readonly Trial[],
  ): number {
    if (parentVariantId !== null) {
      const parentScores = prior
        .filter((trial) => trial.variantId === parentVariantId)
        .map((trial) => trial.score);
      const parentBest = bestOf(parentScores, loop.direction);
      if (parentBest !== null) return parentBest;
    }
    const baseline = prior[0];
    return baseline === undefined ? 0 : baseline.score;
  }

  private bestVariantOf(measured: readonly Trial[], direction: MetricDirection): VariantId | null {
    let best: Trial | null = null;
    for (const trial of measured) {
      if (best === null) {
        best = trial;
        continue;
      }
      const improves = direction === 'maximize' ? trial.score > best.score : trial.score < best.score;
      if (improves) best = trial;
    }
    return best === null ? null : best.variantId;
  }

  /** One variant, broadcast after it is stored, so a client can never read a gap. */
  private publishVariant(roomId: RoomId, variant: Variant): void {
    this.hub.publish(roomId, (seq) => ({ type: 'server.variantCreated', seq, variant }));
  }

  /**
   * Where the loop stands after a change: its best measurement, the variant that
   * produced it, and the delta of the trial that just landed (null when none did).
   */
  private publishLoopUpdate(
    roomId: RoomId,
    loop: AutoresearchLoop,
    scoreDelta: number | null,
  ): void {
    this.hub.publish(roomId, (seq) => ({
      type: 'server.loopUpdated',
      seq,
      loopId: loop.id,
      bestScore: loop.bestScore,
      bestVariantId: loop.bestVariantId,
      scoreDelta,
      iterationsUsed: loop.iterationsUsed,
      status: loop.status,
    }));
  }
}
