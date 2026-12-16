import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { PinComment, RoomId, ObjectId, RevisionId } from '@kiln/protocol';
import {
  clampPoint,
  commentSelector,
  MAX_PIN_SELECTOR_LENGTH,
  normalizePinSelector,
  pinPosition,
  selectorLabel,
  selectorSuffix,
  type SelectorPoints,
} from './pinSelector';
import { FrameSelectorClient } from './frameSelectors';
import { parsePrototypeMessage, type HostMessage } from './sandboxBridge';
import { PIN_SELECTOR_SCRIPT_SOURCE } from './sandboxDocument';
import { alexHuman } from '../room/fixtures';

const ROOM = RoomId.parse('room_kiln01');
const PROTO = ObjectId.parse('obj_proto77');
const REV = RevisionId.parse('rev_0003');

function comment(anchor: { x: number; y: number; selector?: string | null }): PinComment {
  return PinComment.parse({
    id: 'cmt_pin001',
    roomId: ROOM,
    anchor: {
      x: anchor.x,
      y: anchor.y,
      objectId: PROTO,
      revisionId: REV,
      ...(anchor.selector === undefined ? {} : { selector: anchor.selector }),
    },
    author: alexHuman,
    body: 'A note',
    parentCommentId: null,
    resolved: false,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  });
}

describe('selector formatting and fallback positioning', () => {
  it('trims a legal selector and drops empty or oversized values', () => {
    expect(normalizePinSelector('  #hero  ')).toBe('#hero');
    expect(normalizePinSelector('')).toBeNull();
    expect(normalizePinSelector('   ')).toBeNull();
    expect(normalizePinSelector(42)).toBeNull();
    expect(normalizePinSelector('a'.repeat(MAX_PIN_SELECTOR_LENGTH + 1))).toBeNull();
    expect(normalizePinSelector('a'.repeat(MAX_PIN_SELECTOR_LENGTH))).toHaveLength(
      MAX_PIN_SELECTOR_LENGTH,
    );
  });

  it('keeps coordinate-only pins selector-less', () => {
    const legacy = comment({ x: 0.4, y: 0.6 });
    expect(commentSelector(legacy)).toBeNull();
    expect(selectorSuffix(commentSelector(legacy))).toBe('');
    expect(pinPosition(legacy, { '#hero': { x: 0.1, y: 0.1 } })).toEqual({ x: 0.4, y: 0.6 });
  });

  it('anchors a selector pin to the resolved element centre when found', () => {
    const anchored = comment({ x: 0.9, y: 0.9, selector: '#hero' });
    const points: SelectorPoints = { '#hero': { x: 0.25, y: 0.5 } };
    expect(pinPosition(anchored, points)).toEqual({ x: 0.25, y: 0.5 });
    expect(selectorLabel('#hero')).toBe('#hero');
    expect(selectorSuffix('#hero')).toBe(' · element #hero');
  });

  it('falls back to x/y when the selector is unresolved, missing or null', () => {
    const anchored = comment({ x: 0.75, y: 0.2, selector: '[data-testid="cta"]' });
    expect(pinPosition(anchored, {})).toEqual({ x: 0.75, y: 0.2 });
    expect(pinPosition(anchored, { '[data-testid="cta"]': null })).toEqual({ x: 0.75, y: 0.2 });
    expect(pinPosition(anchored, { '#other': { x: 0.1, y: 0.1 } })).toEqual({ x: 0.75, y: 0.2 });
  });

  it('clamps resolved coordinates into the viewport', () => {
    expect(clampPoint(2, -1)).toEqual({ x: 1, y: 0 });
    expect(clampPoint(Number.NaN, 0.3)).toEqual({ x: 0.5, y: 0.3 });
  });
});

interface FakeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface FakeElement {
  nodeType: 1;
  tagName: string;
  id: string;
  attributes: Record<string, string>;
  parentElement: FakeElement | null;
  children: FakeElement[];
  rect: FakeRect;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): FakeRect;
}

function fakeElement(
  tag: string,
  options: { id?: string; attributes?: Record<string, string>; rect?: Partial<FakeRect> } = {},
): FakeElement {
  const rect = {
    left: 0,
    top: 0,
    width: 100,
    height: 40,
    ...options.rect,
  };
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: options.id ?? '',
    attributes: { ...(options.attributes ?? {}) },
    parentElement: null,
    children: [],
    rect,
    getAttribute(name: string) {
      if (name === 'id') return this.id.length > 0 ? this.id : null;
      return this.attributes[name] ?? null;
    },
    getBoundingClientRect() {
      return this.rect;
    },
  };
}

function append(parent: FakeElement, child: FakeElement): FakeElement {
  child.parentElement = parent;
  parent.children.push(child);
  return child;
}

function selectorRuntime(options: {
  queryMap?: Map<string, FakeElement | null>;
  pointElement?: FakeElement | null;
  invalidSelector?: string;
} = {}) {
  const root = fakeElement('div', { id: 'kiln-root' });
  const body = fakeElement('body');
  append(body, root);
  const documentElement = fakeElement('html');
  const document = {
    body,
    documentElement,
    getElementById(id: string) {
      return id === 'kiln-root' ? root : null;
    },
    querySelector(selector: string) {
      if (options.invalidSelector !== undefined && selector === options.invalidSelector) {
        throw new Error('invalid selector');
      }
      return options.queryMap?.get(selector) ?? null;
    },
    elementFromPoint(_x: number, _y: number) {
      return options.pointElement ?? null;
    },
  };
  const window = {
    innerWidth: 1000,
    innerHeight: 800,
    addEventListener: () => {},
  };
  const context = { window, document, setTimeout, Math, isFinite };
  vm.runInNewContext(PIN_SELECTOR_SCRIPT_SOURCE, context);
  const api = (window as unknown as { __kilnPinSelectors: {
    captureSelector(element: FakeElement | null): string | null;
    pointForElement(element: FakeElement | null): { x: number; y: number } | null;
    pointForSelector(selector: string): { x: number; y: number } | null;
    elementAt(x: number, y: number): FakeElement | null;
  } }).__kilnPinSelectors;
  return { api, root, body, documentElement, document, window };
}

describe('the frame selector script captures stable selectors', () => {
  it('prefers an id, then data-testid, then a short tag/nth-of-type path', () => {
    const { api, root, body } = selectorRuntime();
    const main = append(root, fakeElement('main'));
    const first = append(main, fakeElement('button'));
    const second = append(main, fakeElement('button'));
    const withId = append(root, fakeElement('section', { id: 'pricing' }));
    const withTestId = append(main, fakeElement('a', { attributes: { 'data-testid': 'cta-link' } }));
    const quoted = append(main, fakeElement('span', { attributes: { 'data-testid': 'say "hi"' } }));

    expect(api.captureSelector(withId)).toBe('#pricing');
    expect(api.captureSelector(withTestId)).toBe('[data-testid="cta-link"]');
    expect(api.captureSelector(quoted)).toBe('[data-testid="say \\"hi\\""]');
    expect(api.captureSelector(first)).toBe('#kiln-root > main > button:nth-of-type(1)');
    expect(api.captureSelector(second)).toBe('#kiln-root > main > button:nth-of-type(2)');
    expect(api.captureSelector(body)).toBeNull();
    expect(api.captureSelector(null)).toBeNull();
  });

  it('caps an overlong path at the 500-character wire limit', () => {
    const { api, root } = selectorRuntime();
    let node = root;
    for (let index = 0; index < 22; index += 1) {
      node = append(node, fakeElement('long-custom-element-name'));
    }
    const selector = api.captureSelector(node);
    expect(selector).not.toBeNull();
    expect(selector!.length).toBeLessThanOrEqual(MAX_PIN_SELECTOR_LENGTH);
    expect(selector).toBe('long-custom-element-name');
  });

  it('turns an element rect into a clamped viewport fraction', () => {
    const { api } = selectorRuntime();
    const element = fakeElement('button', { rect: { left: 100, top: 200, width: 200, height: 100 } });
    expect(api.pointForElement(element)).toEqual({ x: 0.2, y: 0.3125 });
    expect(api.pointForElement(fakeElement('div', { rect: { width: 0, height: 0 } }))).toBeNull();
    expect(api.pointForElement(null)).toBeNull();
  });

  it('resolves selectors and refuses an invalid selector without throwing', () => {
    const target = fakeElement('button', { rect: { left: 0, top: 0, width: 500, height: 400 } });
    const { api } = selectorRuntime({
      queryMap: new Map([['#hero', target], ['#missing', null]]),
      invalidSelector: '[',
    });
    expect(api.pointForSelector('#hero')).toEqual({ x: 0.25, y: 0.25 });
    expect(api.pointForSelector('#missing')).toBeNull();
    expect(api.pointForSelector('[')).toBeNull();
    expect(api.pointForSelector('')).toBeNull();
  });

  it('finds the element under a normalized click point', () => {
    const target = fakeElement('button');
    const seen: Array<[number, number]> = [];
    const { api, document } = selectorRuntime({ pointElement: target });
    document.elementFromPoint = (x: number, y: number) => {
      seen.push([x, y]);
      return target;
    };
    expect(api.elementAt(0.25, 0.5)).toBe(target);
    expect(seen).toEqual([[250, 400]]);
  });
});

describe('FrameSelectorClient correlates host requests with frame replies', () => {
  function clientHarness(postResult = true, timeoutMs = 1200) {
    const sent: HostMessage[] = [];
    const client = new FrameSelectorClient((message) => {
      sent.push(message);
      return postResult;
    }, timeoutMs);
    return { client, sent };
  }

  it('posts a selector.at request and decodes the captured reply', async () => {
    const { client, sent } = clientHarness();
    const promise = client.captureAt(0.25, 0.5);
    expect(sent).toHaveLength(1);
    const request = sent[0];
    if (request?.type !== 'kiln.selector.at') throw new Error('expected a selector.at request');
    expect(request.x).toBe(0.25);
    expect(request.y).toBe(0.5);
    const reply = parsePrototypeMessage({
      type: 'kiln.selector.captured',
      requestId: request.requestId,
      selector: '#hero',
      x: 0.2,
      y: 0.3,
    });
    if (reply === null) throw new Error('expected a parsed reply');
    expect(client.handleReply(reply)).toBe(true);
    await expect(promise).resolves.toEqual({ selector: '#hero', x: 0.2, y: 0.3 });
    client.dispose();
  });

  it('posts a selector.resolve request with unique selectors and decodes rects', async () => {
    const { client, sent } = clientHarness();
    const promise = client.resolve(['#hero', '#hero', '', '#cta']);
    expect(sent).toHaveLength(1);
    const request = sent[0];
    if (request?.type !== 'kiln.selector.resolve') throw new Error('expected a resolve request');
    expect(request.selectors).toEqual(['#hero', '#cta']);
    const reply = parsePrototypeMessage({
      type: 'kiln.selector.rects',
      requestId: request.requestId,
      rects: { '#hero': { x: 0.2, y: 0.4 }, '#cta': null },
    });
    if (reply === null) throw new Error('expected a parsed reply');
    expect(client.handleReply(reply)).toBe(true);
    await expect(promise).resolves.toEqual({ '#hero': { x: 0.2, y: 0.4 }, '#cta': null });
    client.dispose();
  });

  it('falls back to coordinates when the frame never answers or cannot be posted to', async () => {
    const timedOut = clientHarness(true, 5);
    await expect(timedOut.client.captureAt(0.4, 0.6)).resolves.toEqual({
      selector: null,
      x: null,
      y: null,
    });
    timedOut.client.dispose();

    const unreachable = clientHarness(false);
    await expect(unreachable.client.captureAt(0.4, 0.6)).resolves.toEqual({
      selector: null,
      x: null,
      y: null,
    });
    await expect(unreachable.client.resolve(['#hero'])).resolves.toEqual({});
    unreachable.client.dispose();
  });

  it('resolves a pending request with its fallback when disposed', async () => {
    const { client } = clientHarness();
    const pending = client.captureAt(0.5, 0.5);
    client.dispose();
    await expect(pending).resolves.toEqual({ selector: null, x: null, y: null });
  });

  it('rejects malformed selector replies and clamps rects at the boundary', () => {
    expect(
      parsePrototypeMessage({
        type: 'kiln.selector.captured',
        requestId: 'sel_1',
        selector: 'a'.repeat(MAX_PIN_SELECTOR_LENGTH + 1),
        x: Number.NaN,
        y: 0.5,
      }),
    ).toEqual({
      type: 'kiln.selector.captured',
      requestId: 'sel_1',
      selector: null,
      x: null,
      y: 0.5,
    });
    expect(
      parsePrototypeMessage({
        type: 'kiln.selector.rects',
        requestId: 'sel_2',
        rects: { '#hero': { x: 4, y: -2 }, '#bad': 'nope' },
      }),
    ).toEqual({
      type: 'kiln.selector.rects',
      requestId: 'sel_2',
      rects: { '#hero': { x: 1, y: 0 }, '#bad': null },
    });
    expect(parsePrototypeMessage({ type: 'kiln.dom.changed' })).toEqual({
      type: 'kiln.dom.changed',
    });
    expect(parsePrototypeMessage({ type: 'kiln.selector.captured', requestId: '' })).toBeNull();
  });
});
