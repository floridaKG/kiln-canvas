import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EMPTY_ROOM_STATE, ObjectId, RoomState, type JsonValue } from '@kiln/protocol';
import {
  cardSlice,
  changedKeysFor,
  handlePrototypeRequest,
  isPrototypeFrameMessage,
  localKeyName,
  parsePrototypeRequest,
  postOutcomeToPrototypeFrame,
  postToPrototypeFrame,
  stateChangedFor,
  stateKeyFor,
  type SandboxBridgeHost,
  type SandboxScope,
} from './sandboxBridge';

const CARD = ObjectId.parse('obj_proto09');
const OTHER = ObjectId.parse('obj_proto10');
const ROOM = 'room_kiln01';
const scope: SandboxScope = { cardId: String(CARD), roomId: ROOM };

/** Source with comments removed, so an explanation of the old bug cannot trip a guard. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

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

  it('answers a write with its own requestId, so the frame stops waiting', async () => {
    // The defect: a write was handled and then answered with nothing, while the frame
    // resolves only typed replies keyed by requestId. The prototype showed the new
    // value and the room never saw it.
    const bridge = host();
    const outcome = await handlePrototypeRequest(bridge, {
      type: 'kiln.state.set',
      requestId: 'r_write',
      key: 'count',
      value: 5,
    });
    expect(bridge.writes).toEqual([{ key: 'count', value: 5 }]);
    if (outcome.kind !== 'reply') throw new Error('a write must be answered');
    expect(outcome.message.type).toBe('kiln.state.value');
    // Only a reply carries a requestId; `kiln.state.changed` is a broadcast and never
    // answers a request, so the narrow has to happen before reading it.
    if (outcome.message.type !== 'kiln.state.value') throw new Error('expected a value reply');
    expect(outcome.message.requestId).toBe('r_write');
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

/**
 * The compile answer. A frame asks `kiln.ready` and cannot mount without a module;
 * answering with the old 'ready' stub left every prototype showing a diagnostic.
 */
describe('kiln.ready is answered with a module, or with the diagnostic', () => {
  it('sends the compiled module and the runtime source the parent fetched', async () => {
    const bridge = host({
      compiled: async () => ({ ok: true, module: 'export default function App() { return null }', runtimeSource: 'runtime-bytes' }),
    });
    const outcome = await handlePrototypeRequest(bridge, { type: 'kiln.ready', requestId: 'r_ready' });
    if (outcome.kind !== 'reply') throw new Error('ready must be answered');
    expect(outcome.message.type).toBe('kiln.compiled');
    if (outcome.message.type !== 'kiln.compiled') throw new Error('expected a compiled reply');
    expect(outcome.message.requestId).toBe('r_ready');
    expect(outcome.message.module).toContain('export default');
    expect(outcome.message.runtimeSource).toBe('runtime-bytes');
  });

  it('renders a compile failure as its diagnostic, never as a blank frame', async () => {
    const bridge = host({
      compiled: async () => ({ ok: false, message: 'this prototype does not compile', lines: ['line 2: unexpected token'] }),
    });
    const outcome = await handlePrototypeRequest(bridge, { type: 'kiln.ready', requestId: 'r_bad' });
    if (outcome.kind !== 'reply') throw new Error('ready must be answered');
    expect(outcome.message.type).toBe('kiln.diagnostic');
    if (outcome.message.type !== 'kiln.diagnostic') throw new Error('expected a diagnostic');
    expect(outcome.message.lines[0]).toContain('does not compile');
    expect(outcome.message.lines).toContain('line 2: unexpected token');
  });

  it('says the canvas cannot compile rather than leaving the frame waiting', async () => {
    const outcome = await handlePrototypeRequest(host(), { type: 'kiln.ready', requestId: 'r_none' });
    if (outcome.kind !== 'reply' || outcome.message.type !== 'kiln.diagnostic') {
      throw new Error('expected a diagnostic');
    }
    expect(outcome.message.lines.join(' ')).toContain('no compile route');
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

/**
 * The channel guard, which is where a control inside a prototype actually stopped
 * moving room state: the frame is `srcdoc` without `allow-same-origin`, so its
 * messages arrive with `origin: 'null'` and an equality check against the app origin
 * dropped every read and write. These tests drive the guard itself, because calling
 * `handlePrototypeRequest` directly is exactly what hid the defect.
 */
describe('the frame guard pins the window, not the opaque origin', () => {
  const APP_ORIGIN = 'http://127.0.0.1:5191';
  const ourFrame = { postMessage: () => {} } as unknown as Window;
  const anotherWindow = { postMessage: () => {} } as unknown as Window;

  it('accepts an opaque-origin message from this frame', () => {
    // The case that broke: the frame cannot present a real origin.
    expect(isPrototypeFrameMessage({ source: ourFrame, origin: 'null' }, ourFrame, APP_ORIGIN)).toBe(true);
  });

  it('accepts a same-origin message from this frame', () => {
    expect(isPrototypeFrameMessage({ source: ourFrame, origin: APP_ORIGIN }, ourFrame, APP_ORIGIN)).toBe(true);
  });

  it('ignores the same message from another window', () => {
    // A control in another tab, or a nested frame, must not drive this card.
    expect(isPrototypeFrameMessage({ source: anotherWindow, origin: 'null' }, ourFrame, APP_ORIGIN)).toBe(false);
    expect(isPrototypeFrameMessage({ source: anotherWindow, origin: APP_ORIGIN }, ourFrame, APP_ORIGIN)).toBe(false);
  });

  it('ignores a foreign concrete origin even from the right window', () => {
    expect(isPrototypeFrameMessage({ source: ourFrame, origin: 'https://evil.test' }, ourFrame, APP_ORIGIN)).toBe(false);
  });

  it('ignores everything before the frame exists', () => {
    expect(isPrototypeFrameMessage({ source: ourFrame, origin: 'null' }, null, APP_ORIGIN)).toBe(false);
  });

  it('posts into the frame with a wildcard, because a concrete origin is refused', () => {
    // Proven in Chromium: a concrete targetOrigin to an opaque frame throws and the
    // message is dropped. The recipient is pinned by window identity instead.
    const posted: unknown[] = [];
    const frameWindow = { postMessage: (message: unknown, target: string) => posted.push({ message, target }) } as unknown as Window;
    expect(postToPrototypeFrame(frameWindow, { type: 'kiln.mode', state: 'default', viewport: 'desktop' })).toBe(true);
    expect(posted).toEqual([{ message: { type: 'kiln.mode', state: 'default', viewport: 'desktop' }, target: '*' }]);
  });

  it('posts nothing when the frame has gone', () => {
    expect(postToPrototypeFrame(null, { type: 'kiln.mode', state: 'default', viewport: 'desktop' })).toBe(false);
  });

  it('is what the node actually uses, so the guard cannot drift back', () => {
    // Source guard: the node must not compare event.origin to the app origin again.
    const node = code(readFileSync(fileURLToPath(new URL('./nodes/PrototypeNode.tsx', import.meta.url)), 'utf8'));
    expect(node).toContain('isPrototypeFrameMessage(');
    expect(node).not.toMatch(/event\.origin\s*!==\s*window\.location\.origin/);
    // And every post into the frame goes through the one helper.
    expect(node).not.toMatch(/contentWindow\??\.postMessage\(/);
    expect(node).toMatch(/postToPrototypeFrame\(/);
  });
});

/**
 * Defect H2: a frame mounted after a write never received the card's existing state,
 * so an observer's mockup stayed at count: 0 until somebody wrote again.
 */
describe('a frame mounted after a write receives the card\'s existing slice', () => {
  const frameWindow = (): { window: Window; posted: unknown[] } => {
    const posted: unknown[] = [];
    return {
      posted,
      window: { postMessage: (message: unknown) => posted.push(message) } as unknown as Window,
    };
  };

  it('answers kiln.ready and then pushes every existing key of this card', async () => {
    const bridge = host({
      currentState: () => stateWith(String(CARD), 'count', 4),
      compiled: async () => ({ ok: true, module: 'export default function App() { return null }', runtimeSource: 'runtime-bytes' }),
    });
    const outcome = await handlePrototypeRequest(bridge, { type: 'kiln.ready', requestId: 'r_ready' });
    const frame = frameWindow();
    expect(postOutcomeToPrototypeFrame(frame.window, outcome)).toBe(true);
    // The reply comes first: the frame resolves its kiln.ready wait on that message
    // and only then installs the listener the slice has to reach.
    expect(frame.posted).toEqual([
      { type: 'kiln.compiled', requestId: 'r_ready', module: expect.any(String), runtimeSource: 'runtime-bytes' },
      { type: 'kiln.state.changed', key: 'count', value: 4, removed: false },
    ]);
  });

  it('pushes the existing slice when the compile is refused too, because a legacy frame renders anyway', async () => {
    const bridge = host({
      currentState: () => stateWith(String(CARD), 'bumps', 1),
      compiled: async () => ({ ok: false, message: 'does not compile', lines: ['line 1'] }),
    });
    const outcome = await handlePrototypeRequest(bridge, { type: 'kiln.ready', requestId: 'r_bad' });
    const frame = frameWindow();
    postOutcomeToPrototypeFrame(frame.window, outcome);
    expect(frame.posted[0]).toMatchObject({ type: 'kiln.diagnostic', requestId: 'r_bad' });
    expect(frame.posted[1]).toEqual({ type: 'kiln.state.changed', key: 'bumps', value: 1, removed: false });
  });

  it('leaves another card\'s keys out of the initial push', async () => {
    const state = RoomState.parse({
      stateSeq: 3,
      entries: {
        ...stateWith(String(CARD), 'count', 2).entries,
        ...stateWith(String(OTHER), 'count', 99).entries,
      },
    });
    const bridge = host({
      currentState: () => state,
      compiled: async () => ({ ok: true, module: 'export default function App() { return null }', runtimeSource: 'runtime-bytes' }),
    });
    const outcome = await handlePrototypeRequest(bridge, { type: 'kiln.ready', requestId: 'r_mix' });
    const frame = frameWindow();
    postOutcomeToPrototypeFrame(frame.window, outcome);
    expect(frame.posted.slice(1)).toEqual([{ type: 'kiln.state.changed', key: 'count', value: 2, removed: false }]);
  });

  it('pushes nothing extra for a read or a write, so a control does not get a duplicate', async () => {
    const bridge = host({ currentState: () => stateWith(String(CARD), 'count', 2) });
    const outcome = await handlePrototypeRequest(bridge, {
      type: 'kiln.state.get',
      requestId: 'r_get',
      key: 'count',
    });
    const frame = frameWindow();
    postOutcomeToPrototypeFrame(frame.window, outcome);
    expect(frame.posted).toHaveLength(1);
    expect(frame.posted[0]).toMatchObject({ type: 'kiln.state.value', key: 'count', value: 2, found: true });
  });

  it('posts nothing when the frame has gone', async () => {
    const bridge = host({ currentState: () => stateWith(String(CARD), 'count', 2) });
    const outcome = await handlePrototypeRequest(bridge, { type: 'kiln.ready', requestId: 'r_gone' });
    expect(postOutcomeToPrototypeFrame(null, outcome)).toBe(false);
  });
});
