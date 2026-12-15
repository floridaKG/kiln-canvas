import { describe, expect, it } from 'vitest';
import { EMPTY_ROOM_STATE, ObjectId, RoomState } from '@kiln/protocol';
import { applyServerEvent, EMPTY_ROOM_DATA, type RoomData } from '../room/reducer';
import { changedKeysFor, initialStateMessagesFor, stateChangedFor, type SandboxScope } from './sandboxBridge';

const CARD = String(ObjectId.parse('obj_proto09'));
const OTHER = String(ObjectId.parse('obj_proto10'));
const scope: SandboxScope = { cardId: CARD, roomId: 'room_kiln01' };

function stateWith(cardId: string, name: string, value: number, stateSeq: number): RoomState {
  return RoomState.parse({
    stateSeq,
    entries: {
      [`${cardId}/${name}`]: {
        key: `${cardId}/${name}`,
        value,
        updatedBy: { kind: 'human', sponsorId: 'spn_alex01' },
        updatedAt: '2026-12-15T09:00:00.000Z',
        stateSeq,
      },
    },
  });
}

/** A snapshot event carrying one room state, as the authority publishes it. */
function snapshot(state: RoomState, seq = 5) {
  return {
    type: 'server.snapshot' as const,
    seq,
    snapshot: {
      room: null as never,
      sponsors: [],
      cards: [],
      revisions: [],
      proposals: [],
      comments: [],
      edges: [],
      stale: [],
      decisions: [],
      loops: [],
      variants: [],
      trials: [],
      state,
    },
  };
}

describe('a write from another browser converges this one without a reload', () => {
  it('carries the snapshot\'s state into the room data, with its counter', () => {
    const next = applyServerEvent(EMPTY_ROOM_DATA, snapshot(stateWith(CARD, 'count', 3, 7)) as never);
    expect(next.state.stateSeq).toBe(7);
    expect(next.state.entries[`${CARD}/count`]?.value).toBe(3);
  });

  it('replaces state wholesale, so a key the room dropped disappears here too', () => {
    const before: RoomData = {
      ...EMPTY_ROOM_DATA,
      state: stateWith(CARD, 'count', 3, 7),
    };
    const next = applyServerEvent(before, snapshot(EMPTY_ROOM_STATE, 8) as never);
    expect(next.state.entries).toEqual({});
  });

  it('hands the frame a change for its own key, and the value the room holds', () => {
    const state = stateWith(CARD, 'count', 4, 9);
    const message = stateChangedFor(scope, state, `${CARD}/count`);
    if (message === null || message.type !== 'kiln.state.changed') throw new Error('expected a change');
    expect(message.key).toBe('count');
    expect(message.value).toBe(4);
    expect(message.removed).toBe(false);
  });

  it('fails if a write to another card is delivered to this frame', () => {
    // The snapshot holds both cards' keys; only this card's key may reach its frame.
    const state = RoomState.parse({
      stateSeq: 10,
      entries: {
        [`${CARD}/count`]: {
          key: `${CARD}/count`,
          value: 1,
          updatedBy: { kind: 'human', sponsorId: 'spn_alex01' },
          updatedAt: '2026-12-15T09:00:00.000Z',
          stateSeq: 9,
        },
        [`${OTHER}/count`]: {
          key: `${OTHER}/count`,
          value: 99,
          updatedBy: { kind: 'human', sponsorId: 'spn_maya02' },
          updatedAt: '2026-12-15T09:00:01.000Z',
          stateSeq: 10,
        },
      },
    });
    // The other card's write is not this frame's business.
    expect(stateChangedFor(scope, state, `${OTHER}/count`)).toBeNull();
    // And after the snapshot, only this card's unchanged key is considered.
    const before = stateWith(CARD, 'count', 1, 9);
    expect(changedKeysFor(scope, state, before)).toEqual([]);
  });
});

describe('a frame mounted after a write converges on the existing state', () => {
  it('pushes every key in this card\'s slice with the value the room already holds', () => {
    const state = RoomState.parse({
      stateSeq: 10,
      entries: {
        [`${CARD}/count`]: {
          key: `${CARD}/count`,
          value: 4,
          updatedBy: { kind: 'human', sponsorId: 'spn_alex01' },
          updatedAt: '2026-12-15T09:00:00.000Z',
          stateSeq: 9,
        },
        [`${CARD}/label`]: {
          key: `${CARD}/label`,
          value: 'live',
          updatedBy: { kind: 'human', sponsorId: 'spn_alex01' },
          updatedAt: '2026-12-15T09:00:00.000Z',
          stateSeq: 9,
        },
        [`${OTHER}/count`]: {
          key: `${OTHER}/count`,
          value: 99,
          updatedBy: { kind: 'human', sponsorId: 'spn_maya02' },
          updatedAt: '2026-12-15T09:00:01.000Z',
          stateSeq: 10,
        },
      },
    });
    expect(initialStateMessagesFor(scope, state)).toEqual([
      { type: 'kiln.state.changed', key: 'count', value: 4, removed: false },
      { type: 'kiln.state.changed', key: 'label', value: 'live', removed: false },
    ]);
  });

  it('pushes nothing for a card the room holds no keys for', () => {
    expect(initialStateMessagesFor(scope, EMPTY_ROOM_STATE)).toEqual([]);
    expect(initialStateMessagesFor(scope, stateWith(OTHER, 'count', 9, 1))).toEqual([]);
  });
});
