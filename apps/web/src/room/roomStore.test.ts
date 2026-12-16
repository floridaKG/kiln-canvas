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

describe('RoomStore — DOM-anchored pin comments', () => {
  it('sends a normalized selector through the room intent and keeps it across a reload', async () => {
    const transport = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const store = newStore(transport);
    store.connect();
    await wait(10);

    store.pinComment(CARD_ID, 0.25, 0.5, 'Hero button is below the fold', '  #hero  ');
    await wait(10);

    const pinned = store
      .getSnapshot()
      .data.comments.find((entry) => entry.body === 'Hero button is below the fold');
    expect(pinned?.anchor.selector).toBe('#hero');
    expect(pinned?.anchor.x).toBe(0.25);
    expect(pinned?.anchor.y).toBe(0.5);

    transport.simulateDrop();
    await wait(10);
    const reloaded = store
      .getSnapshot()
      .data.comments.find((entry) => entry.body === 'Hero button is below the fold');
    expect(reloaded?.anchor.selector, 'a snapshot reload keeps the selector').toBe('#hero');
    store.close();
  });

  it('omits the selector for coordinate-only pins and overlong values', async () => {
    const transport = new FixtureRoomTransport({ snapshotLatencyMs: 1, deltaLatencyMs: 1 });
    const store = newStore(transport);
    store.connect();
    await wait(10);

    store.pinComment(CARD_ID, 0.4, 0.6, 'Coordinate only');
    store.pinComment(CARD_ID, 0.5, 0.5, 'Too long selector', 'a'.repeat(501));
    await wait(10);

    const coordinate = store
      .getSnapshot()
      .data.comments.find((entry) => entry.body === 'Coordinate only');
    expect(coordinate?.anchor).toEqual({
      x: 0.4,
      y: 0.6,
      objectId: ObjectId.parse(CARD_ID),
      revisionId: null,
    });
    expect('selector' in (coordinate?.anchor ?? {})).toBe(false);

    const overlong = store
      .getSnapshot()
      .data.comments.find((entry) => entry.body === 'Too long selector');
    expect('selector' in (overlong?.anchor ?? {})).toBe(false);

    store.pinComment('obj_brief01', 0.5, 0.5, 'Non-prototype pin', '#hero');
    await wait(10);
    const nonPrototype = store
      .getSnapshot()
      .data.comments.find((entry) => entry.body === 'Non-prototype pin');
    expect('selector' in (nonPrototype?.anchor ?? {})).toBe(false);
    store.close();
  });
});
