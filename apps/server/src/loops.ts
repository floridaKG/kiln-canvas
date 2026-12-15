import {
  AutoresearchLoop,
  CheckRun,
  CheckResult,
  CheckSuite,
  Revision,
  Trial,
  Variant,
  LoopId,
  type CheckStatus,
  type PrototypeSource,
  type RoomId,
  type RunStatus,
  type TrialOutcome,
} from '@kiln/protocol';
import type { Authority } from './authority.ts';
import type { Session } from './auth.ts';
import { staticCheckEvaluator, type CheckEvaluator } from './checks/evaluator.ts';
import { now } from './clock.ts';
import { invalid, notFound } from './errors.ts';
import {
  newLoopId,
  newRunId,
  newRevisionId,
  newSuiteId,
  newTrialId,
  newVariantId,
} from './ids.ts';
import type { RoomHub } from './realtime/hub.ts';
import type { CreateLoopBody, CreatedLoopResponse, RecordTrialBody, TrialResponse } from './schemas.ts';
import type { Repository } from './store/repository.ts';

/**
 * Variant parameters are substituted into `{{name}}` placeholders in the prototype
 * source. That is the whole contract between a racing parameter set and the source
 * it produces: no template engine, no evaluation of caller-supplied code.
 */
export function renderVariantSource(
  source: PrototypeSource,
  params: Readonly<Record<string, string | number | boolean>>,
): PrototypeSource {
  const render = (text: string): string =>
    text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (placeholder: string, name: string) => {
      const value = params[name];
      return value === undefined ? placeholder : String(value);
    });
  return { html: render(source.html), css: render(source.css), js: render(source.js) };
}

function exitCode(status: CheckStatus): number | null {
  if (status === 'passed') return 0;
  if (status === 'failed') return 1;
  return null;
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
  private readonly evaluator: CheckEvaluator;

  constructor(
    repository: Repository,
    hub: RoomHub,
    authority: Authority,
    evaluator: CheckEvaluator = staticCheckEvaluator,
  ) {
    this.repository = repository;
    this.hub = hub;
    this.authority = authority;
    this.evaluator = evaluator;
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
      createdAt,
    });
    this.repository.transaction(() => {
      this.repository.insertCheckSuite(suite);
      this.repository.insertLoop(loop);
    });
    return { loop, suite };
  }

  recordTrial(
    session: Session,
    roomId: RoomId,
    loopId: LoopId,
    input: RecordTrialBody,
  ): TrialResponse {
    const loop = this.repository.loop(loopId);
    if (loop === null || loop.roomId !== roomId) {
      throw notFound(`loop ${loopId} is not in room ${roomId}`);
    }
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

    const startedAt = now();
    const rendered = renderVariantSource(baseRevision.payload.source, input.params);
    const startedAtMs = performance.now();
    const outcomes = this.evaluator.evaluate(rendered, suite.checks);
    const durationMs = Math.max(0, Math.round(performance.now() - startedAtMs));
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

    const variant = Variant.parse({
      id: newVariantId(),
      loopId: loop.id,
      branchId: branch.id,
      label: input.label,
      params: input.params,
      revisionId: baseRevision.revisionId,
      createdAt: startedAt,
    });
    const run = CheckRun.parse({
      id: newRunId(),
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
    const trial = Trial.parse({
      id: newTrialId(),
      loopId: loop.id,
      variantId: variant.id,
      runId: run.id,
      score,
      outcome,
      measuredAt: finishedAt,
    });

    const iterationsUsed = loop.iterationsUsed + 1;
    const nextStatus = iterationsUsed >= loop.iterationBudget ? 'converged' : 'running';
    const updatedLoop = this.repository.transaction(() => {
      this.repository.insertVariant(variant);
      this.repository.insertCheckRun(run);
      this.repository.insertTrial(trial, roomId);
      if (produced !== null) {
        this.repository.insertRevision(produced, roomId);
        this.repository.updateCardContent(loop.objectId, produced.payload, finishedAt);
        this.repository.updateBranchHead(branch.id, produced.revisionId);
      }
      return this.repository.updateLoopProgress(loop.id, iterationsUsed, nextStatus);
    });

    this.hub.publish(roomId, (seq) => ({ type: 'server.checkRunRecorded', seq, run }));
    this.hub.publish(roomId, (seq) => ({ type: 'server.trialRecorded', seq, trial }));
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
}
