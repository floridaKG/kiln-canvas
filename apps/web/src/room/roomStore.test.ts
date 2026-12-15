import { describe, expect, it } from 'vitest';
import { ObjectId, RoomId, type Card } from '@kiln/protocol';
import { FixtureRoomTransport } from './fixtureTransport';
import { RoomStore } from './roomStore';

const ROOM_ID = RoomId.parse('room_kiln01');

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const CARD_ID = 'obj_proto01';

function cardById(cards: readonly Card[], id: string): Card {
  const card = cards.find((candidate) => candidate.id === ObjectId.parse(id));
  if (card === undefined) throw new Error(`card ${id} missing`);
  return card;
}

function newStore(transport: FixtureRoomTransport): RoomStore {
  return new RoomStore(transport, { roomId: ROOM_ID });
}

describe('RoomStore — optimistic moves', () => {
  it('renders a drag immediately and reconciles with the server confirmation', async () => {
    const transport = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const store = newStore(transport);
    store.connect();
    await wait(10);

    store.moveCard(CARD_ID, 640, 120);
    expect(cardById(store.cards(), CARD_ID)).toMatchObject({ x: 640, y: 120 });

    await wait(10);
    expect(cardById(store.getSnapshot().data.cards, CARD_ID)).toMatchObject({ x: 640, y: 120 });
    store.close();
  });

  it('does not let a stale pre-drop drag override the reconnect snapshot', async () => {
    const transport = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const store = newStore(transport);
    store.connect();
    await wait(10);

    store.moveCard(CARD_ID, 700, 700);
    transport.simulateDrop();
    await wait(10);

    // The reconnect snapshot is authoritative: the server never saw the drag.
    const authoritative = cardById(store.getSnapshot().data.cards, CARD_ID);
    expect(authoritative).not.toMatchObject({ x: 700, y: 700 });
    expect(cardById(store.cards(), CARD_ID)).toMatchObject({
      x: authoritative.type === 'prototype' ? authoritative.x : 0,
      y: authoritative.type === 'prototype' ? authoritative.y : 0,
    });
    store.close();
  });
});

describe('RoomStore — sequence guard', () => {
  it('drops a replayed older move after a newer one landed', async () => {
    const transport = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const store = newStore(transport);
    store.connect();
    await wait(10);

    store.moveCard(CARD_ID, 300, 200);
    await wait(10);
    const appliedSeq = store.getSnapshot().data.seq;
    expect(cardById(store.cards(), CARD_ID)).toMatchObject({ x: 300, y: 200 });

    transport.replay({
      type: 'server.cardDelta',
      seq: appliedSeq - 1,
      delta: { op: 'move', objectId: ObjectId.parse(CARD_ID), x: 1, y: 1, zIndex: 1 },
    });
    expect(cardById(store.cards(), CARD_ID)).toMatchObject({ x: 300, y: 200 });
    store.close();
  });

  it('exposes presence and session once the snapshot lands', async () => {
    const transport = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const store = newStore(transport);
    store.connect();
    await wait(10);

    const data = store.getSnapshot().data;
    expect(data.session?.sponsor.displayName).toBe('Alex Rivera');
    expect(data.presence.length).toBe(4);
    expect(store.getSnapshot().status).toBe('open');
    store.close();
  });
});
