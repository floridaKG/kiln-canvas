import { describe, expect, it } from 'vitest';
import { ObjectId, RoomId, type Card } from '@kiln/protocol';
import { FixtureRoomTransport } from './fixtureTransport';
import { RoomStore } from './roomStore';

const ROOM_ID = RoomId.parse('room_kiln01');
const PROTO = 'obj_proto01';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cardById(cards: readonly Card[], id: string): Card {
  const card = cards.find((candidate) => candidate.id === ObjectId.parse(id));
  if (card === undefined) throw new Error(`card ${id} missing`);
  return card;
}

/**
 * The room authority lives behind one transport; two stores connected to it model
 * two browsers in one room. (The real two-tab path is `LocalHubTransport`, whose
 * BroadcastChannel cannot be exercised in node — that proof runs in the browser.)
 */

describe('two clients, one room', () => {
  it('propagates a move from client A to client B', async () => {
    const server = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const a = new RoomStore(server, { roomId: ROOM_ID });
    const b = new RoomStore(server, { roomId: ROOM_ID });
    a.connect();
    b.connect();
    await wait(10);

    a.moveCard(PROTO, 720, 140);
    await wait(10);

    expect(cardById(b.getSnapshot().data.cards, PROTO)).toMatchObject({ x: 720, y: 140 });
    expect(cardById(a.getSnapshot().data.cards, PROTO)).toMatchObject({ x: 720, y: 140 });
    a.close();
    b.close();
  });

  it('recovers the authoritative position after a client reconnect', async () => {
    const server = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const a = new RoomStore(server, { roomId: ROOM_ID });
    a.connect();
    await wait(10);

    a.moveCard(PROTO, 300, 260);
    await wait(10);
    expect(cardById(a.getSnapshot().data.cards, PROTO)).toMatchObject({ x: 300, y: 260 });

    server.simulateDrop();
    await wait(10);

    // A fresh snapshot lands on reconnect, so the client is back on the same state.
    expect(cardById(a.getSnapshot().data.cards, PROTO)).toMatchObject({ x: 300, y: 260 });
    expect(a.getSnapshot().status).toBe('open');
    a.close();
  });

  it('drops a stale delta that arrives after the newer state', async () => {
    const server = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const a = new RoomStore(server, { roomId: ROOM_ID });
    a.connect();
    await wait(10);

    a.moveCard(PROTO, 500, 500);
    await wait(10);
    const current = a.getSnapshot().data.seq;

    server.replay({
      type: 'server.cardDelta',
      seq: current - 1,
      delta: { op: 'move', objectId: ObjectId.parse(PROTO), x: 0, y: 0, zIndex: 2 },
    });

    expect(cardById(a.getSnapshot().data.cards, PROTO)).toMatchObject({ x: 500, y: 500 });
    a.close();
  });
});
