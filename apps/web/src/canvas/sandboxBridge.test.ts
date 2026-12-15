import { describe, expect, it } from 'vitest';
import { EMPTY_ROOM_STATE, ObjectId, RoomState, type JsonValue } from '@kiln/protocol';
import {
  cardSlice,
  changedKeysFor,
  handlePrototypeRequest,
  localKeyName,
  parsePrototypeRequest,
  stateChangedFor,
  stateKeyFor,
  type SandboxBridgeHost,
  type SandboxScope,
} from './sandboxBridge';

const CARD = ObjectId.parse('obj_proto09');
const OTHER = ObjectId.parse('obj_proto10');
const ROOM = 'room_kiln01';
const scope: SandboxScope = { cardId: String(CARD), roomId: ROOM };

/** A host that records writes and can be made read-only. */
function host(overrides: Partial<SandboxBridgeHost> = {}): SandboxBridgeHost & {
  writes: { key: string; value: JsonValue | null }[];
} {
  const writes: { key: string; value: JsonValue | null }[] = [];
  return {
    scope,
    writes,
    currentState: () => EMPTY_ROOM_STATE,
    canWrite: () => true,
    write: async (key, value) => {
      writes.push({ key, value });
    },
    ...overrides,
  };
}

/** A room state holding one entry, written by `cardId`. */
function stateWith(cardId: string, name: string, value: JsonValue, stateSeq = 1): RoomState {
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

describe('the bridge refuses a write with no session', () => {
  it('answers a set with a refusal instead of writing', async () => {
    const bridge = host({ canWrite: () => false });
    const outcome = await handlePrototypeRequest(bridge, {
      type: 'kiln.state.set',
      requestId: 'r1',
      key: 'count',
      value: 1,
    });
    // Nothing reached the room.
    expect(bridge.writes).toEqual([]);
    expect(outcome.kind).toBe('reply');
    if (outcome.kind !== 'reply') throw new Error('expected a reply');
    expect(outcome.message.type).toBe('kiln.state.refused');
    if (outcome.message.type !== 'kiln.state.refused') throw new Error('expected a refusal');
    expect(outcome.message.reason).toContain('read-only');
  });

  it('still answers a read, because a read-only tab can still see the state', async () => {
    const bridge = host({
      canWrite: () => false,
      currentState: () => stateWith(String(CARD), 'count', 4),
    });
    const outcome = await handlePrototypeRequest(bridge, {
      type: 'kiln.state.get',
      requestId: 'r2',
      key: 'count',
    });
    if (outcome.kind !== 'reply' || outcome.message.type !== 'kiln.state.value') {
      throw new Error('expected a value reply');
    }
    expect(outcome.message.found).toBe(true);
    expect(outcome.message.value).toBe(4);
  });

  it('reports a refused write from the room rather than showing an applied value', async () => {
    const bridge = host({
      write: async () => {
        throw new Error('the room refused this patch');
      },
    });
    const outcome = await handlePrototypeRequest(bridge, {
      type: 'kiln.state.set',
      requestId: 'r3',
      key: 'count',
      value: 2,
    });
    if (outcome.kind !== 'reply' || outcome.message.type !== 'kiln.state.refused') {
      throw new Error('expected a refusal');
    }
    expect(outcome.message.reason).toBe('the room refused this patch');
  });
});

describe('a stateChanged for another card does not touch this card', () => {
  it('ignores a key that belongs to a different card', () => {
    const changed = stateChangedFor(scope, stateWith(String(OTHER), 'count', 9), `${OTHER}/count`);
    expect(changed).toBeNull();
  });

  it('reports the local name for a key this card owns', () => {
    const changed = stateChangedFor(scope, stateWith(String(CARD), 'count', 3), `${CARD}/count`);
    if (changed === null || changed.type !== 'kiln.state.changed') throw new Error('expected a change');
    expect(changed.key).toBe('count');
    expect(changed.value).toBe(3);
    expect(changed.removed).toBe(false);
  });

  it('does not let one card read another card\'s slice', () => {
    const state = RoomState.parse({
      stateSeq: 2,
      entries: {
        [`${CARD}/count`]: {
          key: `${CARD}/count`,
          value: 1,
          updatedBy: { kind: 'human', sponsorId: 'spn_alex01' },
          updatedAt: '2026-12-15T09:00:00.000Z',
          stateSeq: 1,
        },
        [`${OTHER}/count`]: {
          key: `${OTHER}/count`,
          value: 99,
          updatedBy: { kind: 'human', sponsorId: 'spn_alex01' },
          updatedAt: '2026-12-15T09:00:01.000Z',
          stateSeq: 2,
        },
      },
    });
    // Same local name, different card: the slice must not leak the other value.
    expect(cardSlice(state, String(CARD))).toEqual({ count: 1 });
    expect(cardSlice(state, String(OTHER))).toEqual({ count: 99 });
  });

  it('lists only this card\'s changed keys after a snapshot', () => {
    const before = stateWith(String(CARD), 'count', 1);
    const after = RoomState.parse({
      stateSeq: 3,
      entries: {
        ...before.entries,
        [`${OTHER}/count`]: {
          key: `${OTHER}/count`,
          value: 7,
          updatedBy: { kind: 'human', sponsorId: 'spn_alex01' },
          updatedAt: '2026-12-15T09:00:02.000Z',
          stateSeq: 3,
        },
      },
    });
    expect(changedKeysFor(scope, after, before)).toEqual([]);
  });

  it('reports a removal this card owns, so a frame stops showing a dropped value', () => {
    const before = stateWith(String(CARD), 'count', 1);
    const after = RoomState.parse({ stateSeq: 2, entries: {} });
    expect(changedKeysFor(scope, after, before)).toEqual([`${CARD}/count`]);
    const changed = stateChangedFor(scope, after, `${CARD}/count`);
    if (changed === null || changed.type !== 'kiln.state.changed') throw new Error('expected a change');
    expect(changed.removed).toBe(true);
  });
});

describe('a prototype cannot address another card', () => {
  it('rejects a prefixed key, because a prototype names only a local name', () => {
    // If a frame could send `<otherCard>/count`, it would write into another card.
    expect(localKeyName(`${OTHER}/count`)).toBeNull();
    expect(parsePrototypeRequest({ type: 'kiln.state.set', requestId: 'r4', key: `${OTHER}/count`, value: 1 })).toBeNull();
  });

  it('namespaces a local name onto this card, never the caller\'s card', () => {
    expect(stateKeyFor(String(CARD), 'count')).toBe(`${CARD}/count`);
  });

  it('rejects a set with no value field, rather than treating it as a removal', () => {
    expect(parsePrototypeRequest({ type: 'kiln.state.set', requestId: 'r5', key: 'count' })).toBeNull();
    // An explicit null is the room's removal and must survive parsing.
    expect(parsePrototypeRequest({ type: 'kiln.state.set', requestId: 'r6', key: 'count', value: null })).not.toBeNull();
  });
});
