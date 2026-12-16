import { describe, expect, it } from 'vitest';
import {
  AutoresearchLoop,
  BranchId,
  CardDelta,
  CheckRun,
  LoopId,
  ObjectId,
  PinComment,
  RevisionId,
  RoomId,
  RoomSnapshot,
  RunId,
  SharedRevisionPayload,
  SuiteId,
  Trial,
  TrialId,
  Variant,
  VariantId,
  type BriefCard,
  type Card,
  type WsServerEvent,
} from '@kiln/protocol';
import { alexHuman, fixtureSnapshot, ROOM_ID_VALUE } from '../room/fixtures';
import { applyServerEvent, EMPTY_ROOM_DATA, type RoomData } from '../room/reducer';

const baseSnapshot = (): RoomSnapshot => fixtureSnapshot();
const firstCard = (snapshot: RoomSnapshot): Card => {
  const card = snapshot.cards[0];
  if (card === undefined) throw new Error('fixture has no cards');
  return card;
};

function dataFromSnapshot(seq: number): RoomData {
  return applyServerEvent(EMPTY_ROOM_DATA, {
    type: 'server.snapshot',
    seq,
    snapshot: { ...baseSnapshot(), seq },
  });
}

describe('applyServerEvent — snapshot resync', () => {
  it('hydrates every collection from the authoritative snapshot', () => {
    const snapshot = baseSnapshot();
    const data = dataFromSnapshot(4);
    expect(data.seq).toBe(4);
    expect(data.cards).toHaveLength(snapshot.cards.length);
    expect(data.comments).toHaveLength(snapshot.comments.length);
    expect(data.edges).toHaveLength(snapshot.edges.length);
    expect(data.stale.length).toBeGreaterThan(0);
    expect(data.sponsors).toHaveLength(2);
  });

  it('ignores a snapshot older than the applied sequence', () => {
    const data = dataFromSnapshot(9);
    const stale = applyServerEvent(data, {
      type: 'server.snapshot',
      seq: 3,
      snapshot: { ...baseSnapshot(), seq: 3 },
    });
    expect(stale).toBe(data);
  });

  it('replaces positions from a newer snapshot after a reconnect', () => {
    const data = dataFromSnapshot(2);
    const card = firstCard(baseSnapshot());
    const moved: RoomSnapshot = {
      ...baseSnapshot(),
      seq: 7,
      cards: baseSnapshot().cards.map((candidate) =>
        candidate.id === card.id ? { ...candidate, x: 999, y: 555 } : candidate,
      ),
    };
    const next = applyServerEvent(data, { type: 'server.snapshot', seq: 7, snapshot: moved });
    const found = next.cards.find((candidate) => candidate.id === card.id);
    expect(found).toMatchObject({ x: 999, y: 555 });
  });
});

describe('applyServerEvent — delta ordering', () => {
  it('applies a newer move delta', () => {
    const data = dataFromSnapshot(5);
    const card = firstCard(baseSnapshot());
    const next = applyServerEvent(data, {
      type: 'server.cardDelta',
      seq: 6,
      delta: { op: 'move', objectId: card.id, x: 42, y: 24, zIndex: 3 },
    });
    const moved = next.cards.find((candidate) => candidate.id === card.id);
    expect(moved).toMatchObject({ x: 42, y: 24, zIndex: 3 });
    expect(next.seq).toBe(6);
  });

  it('drops an out-of-order move delta so a card never moves backwards', () => {
    const data = dataFromSnapshot(5);
    const card = firstCard(baseSnapshot());
    const applied = applyServerEvent(data, {
      type: 'server.cardDelta',
      seq: 8,
      delta: { op: 'move', objectId: card.id, x: 300, y: 300, zIndex: 3 },
    });
    const replayed = applyServerEvent(applied, {
      type: 'server.cardDelta',
      seq: 6,
      delta: { op: 'move', objectId: card.id, x: 1, y: 1, zIndex: 3 },
    });
    const found = replayed.cards.find((candidate) => candidate.id === card.id);
    expect(found).toMatchObject({ x: 300, y: 300 });
    expect(replayed.seq).toBe(8);
  });

  it('drops a duplicate sequence', () => {
    const data = dataFromSnapshot(5);
    const card = firstCard(baseSnapshot());
    const once = applyServerEvent(data, {
      type: 'server.cardDelta',
      seq: 6,
      delta: { op: 'move', objectId: card.id, x: 50, y: 60, zIndex: 3 },
    });
    const twice = applyServerEvent(once, {
      type: 'server.cardDelta',
      seq: 6,
      delta: { op: 'move', objectId: card.id, x: 900, y: 900, zIndex: 3 },
    });
    expect(twice).toBe(once);
  });

  it('applies upsert, stale and remove deltas', () => {
    const data = dataFromSnapshot(1);
    const brief = data.cards.find((card) => card.type === 'brief');
    if (brief === undefined) throw new Error('fixture has no brief');
    const renamed: BriefCard = { ...brief, title: 'Renamed brief' };
    const upserted = applyServerEvent(data, {
      type: 'server.cardDelta',
      seq: 2,
      delta: { op: 'upsert', card: renamed },
    });
    expect(upserted.cards.find((card) => card.id === brief.id)?.title).toBe('Renamed brief');

    const existingEdge = upserted.stale[0];
    if (existingEdge === undefined) throw new Error('fixture has no stale record');
    const staleDelta: CardDelta = {
      op: 'stale',
      record: {
        edgeId: existingEdge.edgeId,
        objectId: brief.id,
        sourceObjectId: brief.id,
        staleSinceRevisionId: RevisionId.parse('rev_0009'),
        detectedAt: '2026-12-14T21:00:00.000Z',
      },
    };
    const staled = applyServerEvent(upserted, { type: 'server.cardDelta', seq: 3, delta: staleDelta });
    expect(staled.stale.some((record) => record.edgeId === existingEdge.edgeId)).toBe(true);

    const removed = applyServerEvent(staled, {
      type: 'server.cardDelta',
      seq: 4,
      delta: { op: 'remove', objectId: brief.id },
    });
    expect(removed.cards.some((card) => card.id === brief.id)).toBe(false);
  });
});

describe('applyServerEvent — comments, presence, errors', () => {
  it('adds a pinned comment and keeps it unique by id', () => {
    const data = dataFromSnapshot(1);
    const comment = PinComment.parse({
      id: 'cmt_new1',
      roomId: RoomId.parse('room_kiln01'),
      anchor: { x: 0.5, y: 0.5, objectId: null, revisionId: null },
      author: alexHuman,
      body: 'A new note',
      parentCommentId: null,
      resolved: false,
      createdAt: '2026-12-14T21:00:00.000Z',
      updatedAt: '2026-12-14T21:00:00.000Z',
    });
    const event: WsServerEvent = { type: 'server.commentPinned', seq: 2, comment };
    const once = applyServerEvent(data, event);
    const twice = applyServerEvent(once, { type: 'server.commentPinned', seq: 2, comment });
    expect(once.comments.filter((entry) => entry.id === comment.id)).toHaveLength(1);
    expect(twice).toBe(once);
  });

  it('joins and leaves presence by actor identity', () => {
    const data = dataFromSnapshot(1);
    const entry = { actor: alexHuman, displayName: 'Alex Rivera' };
    const joined = applyServerEvent(data, { type: 'server.presence', seq: 2, change: 'join', entry });
    expect(joined.presence).toHaveLength(1);
    const left = applyServerEvent(joined, { type: 'server.presence', seq: 3, change: 'leave', entry });
    expect(left.presence).toHaveLength(0);
  });

  it('records an error envelope without advancing the sequence', () => {
    const data = dataFromSnapshot(3);
    const errored = applyServerEvent(data, {
      type: 'server.error',
      seq: 3,
      error: { type: 'error', status: 409, code: 'conflict', message: 'Stale base', retryable: true },
    });
    expect(errored.error?.code).toBe('conflict');
    expect(errored.seq).toBe(3);
  });

  it('accepts a session event and a landed revision', () => {
    const data = dataFromSnapshot(1);
    const snapshot = baseSnapshot();
    const revision = snapshot.revisions[0];
    if (revision === undefined) throw new Error('fixture has no revisions');
    const landed = applyServerEvent(data, { type: 'server.revisionLanded', seq: 2, revision });
    expect(landed.seq).toBe(2);
  });
});

describe('applyServerEvent — protocol payloads survive a round trip', () => {
  it('keeps revision payloads branded and parseable after applying a snapshot', () => {
    const data = dataFromSnapshot(1);
    const revision = data.revisions[0];
    if (revision === undefined) throw new Error('fixture has no revisions');
    const reparsed = SharedRevisionPayload.parse(revision.payload);
    expect(reparsed.type).toBe('brief');
  });

  it('keeps the check run attached to the right object', () => {
    const run = CheckRun.parse({
      id: 'run_0001',
      suiteId: 'sut_0001',
      roomId: 'room_kiln01',
      objectId: 'obj_proto01',
      revisionId: 'rev_0003',
      status: 'passed',
      results: [],
      startedAt: '2026-12-14T20:00:00.000Z',
      finishedAt: null,
    });
    const data = applyServerEvent(dataFromSnapshot(1), {
      type: 'server.checkRunRecorded',
      seq: 2,
      run,
    });
    expect(data.checkRuns.find((candidate) => candidate.id === run.id)?.objectId).toBe(
      ObjectId.parse('obj_proto01'),
    );
  });
});

const LOOP_MAIN = LoopId.parse('lop_0001');
const LOOP_SIDE = LoopId.parse('lop_0002');
const VAR_ROOT = VariantId.parse('var_0001');
const VAR_CHILD = VariantId.parse('var_0002');
const VAR_LATE = VariantId.parse('var_0003');
const TRIAL_KEPT = TrialId.parse('tri_0001');
const TRIAL_DISCARDED = TrialId.parse('tri_0002');
const TRIAL_DERIVED = TrialId.parse('tri_0003');
const OBJ_PROTO = ObjectId.parse('obj_proto01');
const SUITE = SuiteId.parse('sut_0001');
const BRANCH_ONE = BranchId.parse('brn_0001');
const BRANCH_TWO = BranchId.parse('brn_0002');
const RUN_ONE = RunId.parse('run_0001');
const REV_PROTO_PARENT = RevisionId.parse('rev_0002');
const REV_PROTO_CHILD = RevisionId.parse('rev_0003');
const LOOP_CREATED_AT = '2026-12-14T20:00:00.000Z';
const TRIAL_MEASURED_AT = '2026-12-14T20:10:00.000Z';

function loopFixture(id: LoopId, overrides: Partial<AutoresearchLoop> = {}): AutoresearchLoop {
  return AutoresearchLoop.parse({
    id,
    roomId: ROOM_ID_VALUE,
    objectId: OBJ_PROTO,
    suiteId: SUITE,
    metricName: 'check-pass-rate',
    direction: 'maximize',
    iterationBudget: 12,
    iterationsUsed: 0,
    status: 'open',
    bestScore: null,
    bestVariantId: null,
    createdAt: LOOP_CREATED_AT,
    ...overrides,
  });
}

function variantFixture(
  id: VariantId,
  parentVariantId: VariantId | null,
  overrides: Partial<Variant> = {},
): Variant {
  return Variant.parse({
    id,
    loopId: LOOP_MAIN,
    branchId: parentVariantId === null ? BRANCH_ONE : BRANCH_TWO,
    label: `variant ${id}`,
    params: { headlineSize: 32, ctaCopy: 'Create my board' },
    revisionId: parentVariantId === null ? REV_PROTO_PARENT : REV_PROTO_CHILD,
    parentVariantId,
    direction: { label: 'bold headline', rationale: 'lifts the CTA above the fold' },
    createdAt: LOOP_CREATED_AT,
    ...overrides,
  });
}

function trialFixture(
  id: TrialId,
  variantId: VariantId,
  overrides: Partial<Trial> = {},
): Trial {
  return Trial.parse({
    id,
    loopId: LOOP_MAIN,
    variantId,
    runId: RUN_ONE,
    score: 0.5,
    scoreDelta: null,
    outcome: { outcome: 'discard' },
    measuredAt: TRIAL_MEASURED_AT,
    ...overrides,
  });
}

/** The loop surface a snapshot carries: two loops, a root and a child variant, three trials. */
function loopRows(): { loops: AutoresearchLoop[]; variants: Variant[]; trials: Trial[] } {
  return {
    loops: [
      loopFixture(LOOP_MAIN, { iterationsUsed: 3, status: 'running', bestScore: 0.82, bestVariantId: VAR_ROOT }),
      loopFixture(LOOP_SIDE),
    ],
    variants: [
      variantFixture(VAR_ROOT, null),
      variantFixture(VAR_CHILD, VAR_ROOT),
    ],
    trials: [
      trialFixture(TRIAL_KEPT, VAR_ROOT, {
        score: 0.82,
        scoreDelta: 0.32,
        outcome: { outcome: 'keep', producedRevisionId: REV_PROTO_PARENT },
      }),
      trialFixture(TRIAL_DISCARDED, VAR_ROOT, { score: 0.41, scoreDelta: -0.09 }),
      trialFixture(TRIAL_DERIVED, VAR_CHILD, {
        score: 0.9,
        scoreDelta: 0.08,
        outcome: { outcome: 'keep', producedRevisionId: REV_PROTO_CHILD },
      }),
    ],
  };
}

function snapshotWithLoops(seq: number, rows: ReturnType<typeof loopRows>): RoomSnapshot {
  return RoomSnapshot.parse({ ...baseSnapshot(), seq, ...rows });
}

function dataWithLoops(seq: number, rows: ReturnType<typeof loopRows> = loopRows()): RoomData {
  return applyServerEvent(EMPTY_ROOM_DATA, {
    type: 'server.snapshot',
    seq,
    snapshot: snapshotWithLoops(seq, rows),
  });
}

describe('applyServerEvent — autoresearch loop surface', () => {
  it('hydrates every loop, variant and trial with its scores and outcome intact', () => {
    const data = dataWithLoops(12);

    expect(data.loops).toHaveLength(2);
    expect(data.variants).toHaveLength(2);
    expect(data.trials).toHaveLength(3);

    const kept = data.trials.find((trial) => trial.id === TRIAL_KEPT);
    expect(kept?.score).toBe(0.82);
    expect(kept?.scoreDelta).toBe(0.32);
    expect(kept?.outcome).toEqual({ outcome: 'keep', producedRevisionId: REV_PROTO_PARENT });

    const discarded = data.trials.find((trial) => trial.id === TRIAL_DISCARDED);
    expect(discarded?.scoreDelta).toBe(-0.09);
    expect(discarded?.outcome).toEqual({ outcome: 'discard' });

    const child = data.variants.find((variant) => variant.id === VAR_CHILD);
    expect(child?.parentVariantId).toBe(VAR_ROOT);
    expect(child?.revisionId).toBe(REV_PROTO_CHILD);

    const main = data.loops.find((loop) => loop.id === LOOP_MAIN);
    expect(main?.bestScore).toBe(0.82);
    expect(main?.bestVariantId).toBe(VAR_ROOT);
    expect(main?.iterationsUsed).toBe(3);
  });

  it('appends a created variant, updates it on replay and ignores a stale sequence', () => {
    const data = dataWithLoops(12);
    const created = variantFixture(VAR_LATE, VAR_CHILD);

    const appended = applyServerEvent(data, { type: 'server.variantCreated', seq: 13, variant: created });
    expect(appended.variants).toHaveLength(3);
    expect(appended.seq).toBe(13);
    expect(appended.variants.filter((variant) => variant.id === VAR_LATE)).toHaveLength(1);

    const renamed = { ...created, label: 'variant renamed' };
    const updated = applyServerEvent(appended, { type: 'server.variantCreated', seq: 14, variant: renamed });
    expect(updated.variants).toHaveLength(3);
    expect(updated.variants.find((variant) => variant.id === VAR_LATE)?.label).toBe('variant renamed');

    const stale = applyServerEvent(updated, { type: 'server.variantCreated', seq: 14, variant: created });
    expect(stale).toBe(updated);
  });

  it('updates only the named loop and leaves the other loops and the variant tree untouched', () => {
    const data = dataWithLoops(12);
    const updated = applyServerEvent(data, {
      type: 'server.loopUpdated',
      seq: 13,
      loopId: LOOP_MAIN,
      bestScore: 0.95,
      bestVariantId: VAR_CHILD,
      scoreDelta: 0.05,
      iterationsUsed: 4,
      status: 'converged',
    });

    const main = updated.loops.find((loop) => loop.id === LOOP_MAIN);
    expect(main).toMatchObject({
      bestScore: 0.95,
      bestVariantId: VAR_CHILD,
      iterationsUsed: 4,
      status: 'converged',
    });

    const side = updated.loops.find((loop) => loop.id === LOOP_SIDE);
    expect(side).toEqual(data.loops.find((loop) => loop.id === LOOP_SIDE));
    expect(side?.bestScore).toBeNull();
    expect(updated.variants).toBe(data.variants);
    expect(updated.trials).toBe(data.trials);

    const stale = applyServerEvent(updated, {
      type: 'server.loopUpdated',
      seq: 13,
      loopId: LOOP_MAIN,
      bestScore: 0.01,
      bestVariantId: null,
      scoreDelta: null,
      iterationsUsed: 1,
      status: 'abandoned',
    });
    expect(stale).toBe(updated);
  });

  it('appends a recorded trial once, de-dupes by id and ignores a stale sequence', () => {
    const data = dataWithLoops(12);
    const recorded = trialFixture(TrialId.parse('tri_0004'), VAR_CHILD, {
      score: 0.93,
      scoreDelta: 0.03,
      outcome: { outcome: 'keep', producedRevisionId: REV_PROTO_CHILD },
    });

    const appended = applyServerEvent(data, { type: 'server.trialRecorded', seq: 13, trial: recorded });
    expect(appended.trials).toHaveLength(4);
    expect(appended.trials.filter((trial) => trial.id === recorded.id)).toHaveLength(1);

    const replayed = applyServerEvent(appended, {
      type: 'server.trialRecorded',
      seq: 14,
      trial: { ...recorded, score: 0.94 },
    });
    expect(replayed.trials).toHaveLength(4);
    expect(replayed.trials.find((trial) => trial.id === recorded.id)?.score).toBe(0.94);

    const stale = applyServerEvent(replayed, { type: 'server.trialRecorded', seq: 14, trial: recorded });
    expect(stale).toBe(replayed);
  });

  it('replaces the whole loop surface on a reconnect instead of merging it', () => {
    const data = dataWithLoops(12);
    expect(data.variants).toHaveLength(2);

    const remaining = loopRows();
    const next = applyServerEvent(data, {
      type: 'server.snapshot',
      seq: 20,
      snapshot: snapshotWithLoops(20, {
        loops: remaining.loops,
        variants: [variantFixture(VAR_ROOT, null)],
        trials: remaining.trials.filter((trial) => trial.variantId === VAR_ROOT),
      }),
    });

    expect(next.seq).toBe(20);
    expect(next.variants).toHaveLength(1);
    expect(next.variants.some((variant) => variant.id === VAR_CHILD)).toBe(false);
    expect(next.trials.some((trial) => trial.id === TRIAL_DERIVED)).toBe(false);
    expect(next.trials).toHaveLength(2);
  });
});

describe('applyServerEvent — DOM-anchored pin comments survive snapshots', () => {
  it('hydrates and keeps anchor.selector from a server snapshot', () => {
    const snapshot = fixtureSnapshot();
    const proto = snapshot.cards.find((card) => card.type === 'prototype');
    if (proto === undefined) throw new Error('fixture has no prototype');
    const comment = PinComment.parse({
      id: 'cmt_anchor01',
      roomId: ROOM_ID_VALUE,
      anchor: {
        x: 0.3,
        y: 0.4,
        objectId: proto.id,
        revisionId: null,
        selector: '#hero',
      },
      author: alexHuman,
      body: 'Anchored note',
      parentCommentId: null,
      resolved: false,
      createdAt: '2026-12-15T09:00:00.000Z',
      updatedAt: '2026-12-15T09:00:00.000Z',
    });
    const data = applyServerEvent(EMPTY_ROOM_DATA, {
      type: 'server.snapshot',
      seq: 3,
      snapshot: { ...snapshot, seq: 3, comments: [...snapshot.comments, comment] },
    });
    const found = data.comments.find((entry) => entry.id === comment.id);
    expect(found?.anchor.selector).toBe('#hero');
    // Coordinate-only fixture pins remain valid with no selector field.
    const legacy = data.comments.find((entry) => entry.id === 'cmt_0001');
    expect(legacy).toBeDefined();
    expect('selector' in (legacy?.anchor ?? {})).toBe(false);
  });
});
