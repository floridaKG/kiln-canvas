import { describe, expect, it } from 'vitest';
import {
  CardDelta,
  CheckRun,
  ObjectId,
  PinComment,
  RevisionId,
  RoomId,
  RoomSnapshot,
  SharedRevisionPayload,
  type BriefCard,
  type Card,
  type WsServerEvent,
} from '@kiln/protocol';
import { alexHuman, fixtureSnapshot } from '../room/fixtures';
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
