import type { JsonValue, RoomState } from '@kiln/protocol';
import { clampPoint, MAX_PIN_SELECTOR_LENGTH, type SelectorPoints } from './pinSelector';

/**
 * The sandbox bridge: the only channel between a prototype running in a sandboxed
 * iframe and the app around it.
 *
 * A prototype is untrusted mockup code in a frame with an opaque origin, so it never
 * holds a room token and never talks to the authority itself. It posts intents here;
 * the app validates each one, performs the call with its own credentials, and posts
 * back only the values the prototype is allowed to see. That keeps a token out of the
 * frame and keeps a prototype from reading another card's keys.
 */

/** The card this frame belongs to. A frame may only read and write its own slice. */
export interface SandboxScope {
  readonly cardId: string;
  readonly roomId: string;
}

/** Which state of a mockup the human is looking at, read by the prototype. */
export const SANDBOX_STATES = ['default', 'empty', 'loading', 'error'] as const;
export type SandboxState = (typeof SANDBOX_STATES)[number];

export function isSandboxState(value: unknown): value is SandboxState {
  return typeof value === 'string' && (SANDBOX_STATES as readonly string[]).includes(value);
}

/**
 * The key a prototype names is card-local (`count`), never room-global. Namespacing
 * happens here, on the trusted side, so a prototype cannot address another card's
 * slice by guessing a prefixed name.
 */
const KEY_NAME = /^[A-Za-z0-9._:-]{1,64}$/;

/** A prototype's own key name, or null if it is not a legal name. */
export function localKeyName(value: unknown): string | null {
  return typeof value === 'string' && KEY_NAME.test(value) ? value : null;
}

/** The room key one card-local name resolves to. */
export function stateKeyFor(cardId: string, name: string): string {
  return `${cardId}/${name}`;
}

/**
 * One card's slice of the room state, keyed by the local name the prototype uses.
 * Reading through this is what keeps another card's keys out of a frame: only keys
 * carrying this card's prefix are visible, whatever else the room holds.
 */
export function cardSlice(state: RoomState, cardId: string): Readonly<Record<string, JsonValue>> {
  const prefix = `${cardId}/`;
  const slice: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(state.entries)) {
    if (!key.startsWith(prefix)) continue;
    slice[key.slice(prefix.length)] = entry.value;
  }
  return slice;
}

/**
 * Whether a window message came from the prototype frame this app hosts.
 *
 * The frame is `srcdoc` with `allow-scripts` but deliberately without
 * `allow-same-origin`, so it runs in an opaque origin and every message it sends
 * arrives with `event.origin === 'null'`. Comparing that to the app origin drops
 * every read and write, which is exactly how a control inside a prototype stopped
 * moving room state while the bridge's own tests still passed.
 *
 * For an opaque frame the origin cannot be the pin, so window identity is: the
 * message must come from this frame's own `contentWindow`, which only the page that
 * created the frame holds. A concrete origin is still accepted, because a
 * same-origin frame reports one; a foreign concrete origin is refused even from the
 * right window, since that combination cannot be produced by our own document.
 */
export function isPrototypeFrameMessage(
  event: { readonly source: unknown; readonly origin: string },
  frameWindow: Window | null,
  appOrigin: string,
): boolean {
  if (frameWindow === null) return false;
  if (event.source !== frameWindow) return false;
  return event.origin === appOrigin || event.origin === 'null';
}

/**
 * Posts one host message into a prototype frame.
 *
 * `targetOrigin` cannot be the app origin here: the browser matches it against the
 * *recipient's* origin, and an opaque-origin frame never matches a concrete value —
 * the post is refused, the message dropped, and a console warning logged on every
 * render. The recipient is pinned by window identity instead: this exact
 * `contentWindow`, whose content is the untrusted mockup that is already the
 * intended audience for these values. The frame's own listener independently checks
 * that the sender is the app.
 */
export function postToPrototypeFrame(frameWindow: Window | null, message: HostMessage): boolean {
  if (frameWindow === null) return false;
  frameWindow.postMessage(message, '*');
  return true;
}

/** Messages a prototype sends to the app. */
export type PrototypeRequest =
  | { readonly type: 'kiln.state.get'; readonly requestId: string; readonly key: string }
  | {
      readonly type: 'kiln.state.set';
      readonly requestId: string;
      readonly key: string;
      readonly value: JsonValue;
    }
  | { readonly type: 'kiln.ready'; readonly requestId: string };

/** Messages the app sends into the frame. */
export type HostMessage =
  | {
      readonly type: 'kiln.selector.at';
      readonly requestId: string;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: 'kiln.selector.resolve';
      readonly requestId: string;
      readonly selectors: readonly string[];
    }
  | {
      readonly type: 'kiln.state.value';
      readonly requestId: string;
      readonly key: string;
      readonly value: JsonValue | undefined;
      readonly found: boolean;
    }
  | {
      readonly type: 'kiln.state.refused';
      readonly requestId: string;
      readonly reason: string;
    }
  | {
      readonly type: 'kiln.state.changed';
      readonly key: string;
      readonly value: JsonValue | undefined;
      readonly removed: boolean;
    }
  | { readonly type: 'kiln.mode'; readonly state: SandboxState; readonly viewport: string }
  | {
      readonly type: 'kiln.compiled';
      readonly requestId: string;
      readonly module: string;
      /** The runtime chunk's source, because an opaque frame cannot fetch it. */
      readonly runtimeSource: string;
    }
  | { readonly type: 'kiln.diagnostic'; readonly requestId: string; readonly lines: readonly string[] };

/** A reply from the frame to a host selector request. */
export type FrameSelectorReply =
  | {
      readonly type: 'kiln.selector.captured';
      readonly requestId: string;
      readonly selector: string | null;
      readonly x: number | null;
      readonly y: number | null;
    }
  | {
      readonly type: 'kiln.selector.rects';
      readonly requestId: string;
      readonly rects: SelectorPoints;
    };

/** A frame event with no reply: its DOM changed, so selector positions may have moved. */
export type PrototypeEvent = { readonly type: 'kiln.dom.changed' };

/** Everything a frame may post to the host, validated at the boundary. */
export type PrototypeMessage = PrototypeRequest | FrameSelectorReply | PrototypeEvent;

/**
 * What the bridge needs from the app. Each is injected so the bridge holds no token,
 * no store, and no fetch: the caller decides what a write means and how it travels.
 */
export interface SandboxBridgeHost {
  readonly scope: SandboxScope;
  /** The current state, read at call time so a late request sees the latest value. */
  currentState(): RoomState;
  /**
   * Writes one card-local key. Rejects when the app cannot write: no session, a
   * closed socket, or the room refusing the patch. The rejection message is shown to
   * the prototype, so it must be safe to display.
   */
  write(key: string, value: JsonValue | null): Promise<void>;
  /** Whether this tab may write at all; a read-only tab still reads. */
  canWrite(): boolean;
  /**
   * Answers `kiln.ready` with the prototype's compiled module and the runtime it may
   * import. Absent when the canvas cannot compile, in which case the frame is told
   * so rather than left waiting.
   */
  compiled?(): Promise<CompiledReply>;
}

/** What the frame needs to mount: its module, the runtime blob, and any failure. */
export type CompiledReply =
  | {
      readonly ok: true;
      readonly module: string;
      /** The app's runtime chunk, already fetched by the parent (the frame cannot). */
      readonly runtimeSource: string;
    }
  | { readonly ok: false; readonly message: string; readonly lines: readonly string[] };

/** The result of handling one inbound message, for the caller to post. */
export type BridgeOutcome = {
  readonly kind: 'reply';
  readonly message: HostMessage;
  /**
   * Messages that must follow the reply, in order. A frame that mounts after a
   * write has no way to learn values the room already holds, so the existing slice
   * rides behind the `kiln.ready` answer: the reply is what the frame resolves its
   * own listener on, and anything posted before it has nowhere to land.
   */
  readonly followUps?: readonly HostMessage[];
};

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseSelectorRects(value: unknown): SelectorPoints {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const rects: Record<string, { readonly x: number; readonly y: number } | null> = {};
  const entries = Object.entries(value as Record<string, unknown>).slice(0, 200);
  for (const [selector, raw] of entries) {
    if (selector.length === 0 || selector.length > MAX_PIN_SELECTOR_LENGTH) continue;
    if (raw === null) {
      rects[selector] = null;
      continue;
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      rects[selector] = null;
      continue;
    }
    const point = raw as Record<string, unknown>;
    const x = finiteOrNull(point['x']);
    const y = finiteOrNull(point['y']);
    rects[selector] = x === null || y === null ? null : clampPoint(x, y);
  }
  return rects;
}

/**
 * Reads a message from a frame, or null if it is not one. Everything is validated
 * here rather than trusted: the frame is untrusted code.
 */
export function parsePrototypeMessage(data: unknown): PrototypeMessage | null {
  if (typeof data !== 'object' || data === null) return null;
  const record = data as Record<string, unknown>;
  const type = record['type'];
  if (type === 'kiln.dom.changed') return { type };
  const requestId = record['requestId'];
  if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 128) return null;

  if (type === 'kiln.selector.captured') {
    const rawSelector = record['selector'];
    const selector =
      typeof rawSelector === 'string' &&
      rawSelector.length > 0 &&
      rawSelector.length <= MAX_PIN_SELECTOR_LENGTH
        ? rawSelector
        : null;
    return {
      type,
      requestId,
      selector,
      x: finiteOrNull(record['x']),
      y: finiteOrNull(record['y']),
    };
  }
  if (type === 'kiln.selector.rects') {
    return { type, requestId, rects: parseSelectorRects(record['rects']) };
  }

  if (type === 'kiln.ready') return { type, requestId };

  const key = localKeyName(record['key']);
  if (key === null) return null;
  if (type === 'kiln.state.get') return { type, requestId, key };
  if (type === 'kiln.state.set') {
    // `value` is required: an explicit removal is `null`, which the room reads as
    // "remove this key". A missing field is a malformed message, not a removal.
    if (!('value' in record)) return null;
    return { type, requestId, key, value: record['value'] as JsonValue };
  }
  return null;
}

/**
 * Reads a message from a frame as a state request, or null if it is another kind
 * of message (a selector reply or a DOM-change event).
 */
export function parsePrototypeRequest(data: unknown): PrototypeRequest | null {
  const message = parsePrototypeMessage(data);
  if (message === null) return null;
  if (
    message.type === 'kiln.dom.changed' ||
    message.type === 'kiln.selector.captured' ||
    message.type === 'kiln.selector.rects'
  ) {
    return null;
  }
  return message;
}

/**
 * Answers one request. Reads are synchronous against the current state; a write is
 * handed to the host and only reported as applied once the host resolves, so the
 * frame never shows a value the room refused.
 */
export async function handlePrototypeRequest(
  host: SandboxBridgeHost,
  request: PrototypeRequest,
): Promise<BridgeOutcome> {
  if (request.type === 'kiln.ready') {
    // The frame is asking what to render. Answering with the compiled module and the
    // runtime source is what lets a control inside a prototype exist at all; a
    // canvas that cannot compile says so instead of leaving the frame waiting.
    // The existing slice follows the answer: a frame mounted after a write only
    // hears about keys that change later, so without this it stays at its initial
    // value until somebody writes again.
    const ready = (message: HostMessage): BridgeOutcome => ({
      kind: 'reply',
      message,
      followUps: initialStateMessagesFor(host.scope, host.currentState()),
    });
    if (host.compiled === undefined) {
      return ready({
        type: 'kiln.diagnostic',
        requestId: request.requestId,
        lines: ['this prototype cannot be compiled here', '', 'the canvas has no compile route for this room'],
      });
    }
    const compiled = await host.compiled();
    if (!compiled.ok) {
      return ready({
        type: 'kiln.diagnostic',
        requestId: request.requestId,
        lines: [compiled.message, '', ...compiled.lines],
      });
    }
    return ready({
      type: 'kiln.compiled',
      requestId: request.requestId,
      module: compiled.module,
      runtimeSource: compiled.runtimeSource,
    });
  }

  if (request.type === 'kiln.state.get') {
    const slice = cardSlice(host.currentState(), host.scope.cardId);
    const found = request.key in slice;
    return {
      kind: 'reply',
      message: {
        type: 'kiln.state.value',
        requestId: request.requestId,
        key: request.key,
        value: found ? slice[request.key] : undefined,
        found,
      },
    };
  }

  // A write. The refusal comes first and is explicit: a prototype that cannot write
  // is told why, rather than having its click silently do nothing.
  if (!host.canWrite()) {
    return {
      kind: 'reply',
      message: {
        type: 'kiln.state.refused',
        requestId: request.requestId,
        reason: 'this tab is read-only: no session, so it cannot write room state',
      },
    };
  }
  try {
    await host.write(request.key, request.value);
    // The frame is waiting on this requestId. Answering a write with nothing left the
    // prototype's `setValue` promise pending forever and, because the frame's own
    // listener only resolves typed replies, a write looked applied while the room
    // never saw it.
    return {
      kind: 'reply',
      message: {
        type: 'kiln.state.value',
        requestId: request.requestId,
        key: request.key,
        value: request.value,
        found: true,
      },
    };
  } catch (error) {
    return {
      kind: 'reply',
      message: {
        type: 'kiln.state.refused',
        requestId: request.requestId,
        reason: error instanceof Error ? error.message : 'the room refused this write',
      },
    };
  }
}

/**
 * The `stateChanged` fan-out: every frame of one card hears about a key it can see,
 * and a frame of another card hears nothing. Returns the message to post, or null.
 */
export function stateChangedFor(
  scope: SandboxScope,
  state: RoomState,
  changedKey: string,
): HostMessage | null {
  const prefix = `${scope.cardId}/`;
  if (!changedKey.startsWith(prefix)) return null;
  const local = changedKey.slice(prefix.length);
  const entry = state.entries[changedKey];
  return {
    type: 'kiln.state.changed',
    key: local,
    value: entry?.value,
    removed: entry === undefined,
  };
}

/**
 * The slice a frame needs to mount against the room's existing state.
 *
 * `changedKeysFor` only reports keys that moved, so a frame that mounts after a
 * write hears nothing and shows its initial value until the next write. Every key
 * this card already owns is pushed as a `kiln.state.changed`, exactly the message
 * the frame's bridge and a legacy document's own listener already understand, and
 * only this card's keys: another card's slice never leaves the app.
 */
export function initialStateMessagesFor(scope: SandboxScope, state: RoomState): HostMessage[] {
  const slice = cardSlice(state, scope.cardId);
  return Object.entries(slice).map(([key, value]) => ({
    type: 'kiln.state.changed',
    key,
    value,
    removed: false,
  }));
}

/**
 * Posts one outcome into the frame: the reply, then anything that has to follow it.
 * The frame resolves a request on the reply and only then runs the prototype's own
 * script, so a follow-up posted before the reply would reach nobody.
 */
export function postOutcomeToPrototypeFrame(
  frameWindow: Window | null,
  outcome: BridgeOutcome,
): boolean {
  if (!postToPrototypeFrame(frameWindow, outcome.message)) return false;
  for (const followUp of outcome.followUps ?? []) postToPrototypeFrame(frameWindow, followUp);
  return true;
}

/**
 * The keys one card owns, for the app to reconcile after a snapshot: a key the room
 * no longer holds is a removal, and a frame must hear about it rather than keep
 * showing a value the room dropped.
 */
export function changedKeysFor(scope: SandboxScope, state: RoomState, previous: RoomState): string[] {
  const prefix = `${scope.cardId}/`;
  const keys = new Set([...Object.keys(state.entries), ...Object.keys(previous.entries)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const before = previous.entries[key];
    const after = state.entries[key];
    if (before === undefined && after === undefined) continue;
    if (before === undefined || after === undefined || before.stateSeq !== after.stateSeq) {
      changed.push(key);
    }
  }
  return changed;
}
