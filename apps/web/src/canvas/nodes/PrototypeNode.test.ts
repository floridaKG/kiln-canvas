import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CheckId,
  ObjectId,
  PinComment,
  PrototypeCard,
  Revision,
  RevisionId,
  SharedRevisionPayload,
  type Card,
} from '@kiln/protocol';
import { PrototypeNode } from './PrototypeNode';
import { SemanticZoomContext } from '../context';
import {
  revisionHasCompilableSource,
  staleCardIds,
  toNodes,
  type CardNode,
  type SemanticZoomTier,
} from '../projection';
import type { CompileCacheEntry } from '../compileCache';
import { EMPTY_ROOM_DATA, applyServerEvent, type RoomData } from '../../room/reducer';
import { ROOM_ID_VALUE, alexHuman, alexSponsor, fixtureSnapshot } from '../../room/fixtures';

/**
 * The prototype stage has to be tall enough to click a control inside it. An agent
 * can place a card at 320x240, which left the stage 50px tall: the iframe became a
 * sliver and a real mouse click landed on the canvas pane instead of the mockup.
 * The stage keeps a usable minimum, and the node grows to hold it, so the frame is
 * neither too short nor clipped by the card that contains it.
 */

const APP_ORIGIN = 'http://localhost:5173';
/** What the card frame spends above and below the stage: header, state bar, footer, check bar, padding. */
const CHROME_HEIGHT = 190;

// `sandboxDocument` pins the frame's postMessage to the app origin, and this package
// runs its tests in node, where there is no window to read that origin from.
beforeAll(() => {
  vi.stubGlobal('window', { location: { origin: APP_ORIGIN } });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function prototypeCard(width: number, height: number): PrototypeCard {
  return PrototypeCard.parse({
    id: ObjectId.parse('obj_proto77'),
    roomId: ROOM_ID_VALUE,
    type: 'prototype',
    title: 'Hero panel',
    source: { html: '<main><button data-testid="cta">Go</button></main>', css: '', js: '' },
    viewport: 'desktop',
    checkBar: [
      {
        kind: 'console-error',
        checkId: CheckId.parse('chk_err01'),
        label: 'No console errors',
        maxErrors: 0,
      },
    ],
    x: 0,
    y: 0,
    width,
    height,
    zIndex: 1,
    ownerSponsorId: alexHuman.sponsorId,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
    lastCheckRunId: null,
  });
}

/** The node the canvas would really build for this card, so the test sees both layers. */
function nodeFor(card: PrototypeCard): CardNode {
  const [node] = toNodes([card], [], new Set<string>(), [], [alexSponsor]);
  if (node === undefined) throw new Error('toNodes produced no node');
  return node;
}

function renderNode(node: CardNode, tier: SemanticZoomTier = 'near'): string {
  // The component reads only `data` and `selected`; NodeProps also carries React
  // Flow callbacks this static render never invokes. The handles it renders need a
  // flow provider, as they always have one inside the canvas.
  const tree = createElement(
    ReactFlowProvider,
    null,
    createElement(PrototypeNode, {
      data: node.data,
      selected: false,
    } as Parameters<typeof PrototypeNode>[0]),
  );
  if (tier === 'near') return renderToStaticMarkup(tree);
  return renderToStaticMarkup(
    createElement(
      SemanticZoomContext.Provider,
      { value: { tier, zoom: tier === 'far' ? 0.4 : 0.7 } },
      tree,
    ),
  );
}

/** The height the iframe is given, in CSS pixels, read from the rendered markup. */
function iframeHeight(markup: string): number {
  const tag = /<iframe\b[^>]*>/.exec(markup)?.[0];
  if (tag === undefined) throw new Error('the prototype markup has no iframe');
  const px = /height:\s*([0-9.]+)px/.exec(tag);
  if (px?.[1] === undefined) throw new Error(`the iframe carries no pixel height: ${tag}`);
  return Number(px[1]);
}

describe('the prototype stage keeps a clickable height', () => {
  it('gives an agent-placed 320x240 card a stage of at least 240px', () => {
    const markup = renderNode(nodeFor(prototypeCard(320, 240)));
    expect(iframeHeight(markup)).toBeGreaterThanOrEqual(240);
  });

  it('grows the node so the stage is not clipped by the card it sits in', () => {
    const card = prototypeCard(320, 240);
    const node = nodeFor(card);
    const stage = iframeHeight(renderNode(node));
    const height = Number(node.style?.height);
    // The card frame is the node's own box, so a node shorter than the stage plus
    // the chrome around it would clip the stage and its controls.
    expect(height).toBeGreaterThanOrEqual(stage + CHROME_HEIGHT);
    expect(height).toBeGreaterThan(card.height);
  });

  it('gives a 580x540 card the desktop stage floor and grows the node to hold it', () => {
    const node = nodeFor(prototypeCard(580, 540));
    expect(node.style?.height).toBe(610);
    expect(iframeHeight(renderNode(node))).toBe(420);
  });

  it('leaves a card that is already tall enough at its own height', () => {
    const node = nodeFor(prototypeCard(580, 620));
    expect(node.style?.height).toBe(620);
    expect(iframeHeight(renderNode(node))).toBe(620 - CHROME_HEIGHT);
  });

  it('keeps the fixed stage at far zoom', () => {
    const markup = renderNode(nodeFor(prototypeCard(320, 240)), 'far');
    expect(iframeHeight(markup)).toBe(240);
  });
});

/** Source with comments removed, so an explanation of the defect cannot trip a guard. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('a prototype waits for its first revision instead of mounting the legacy frame', () => {
  const card = prototypeCard(580, 540);
  const loader = async (): Promise<CompileCacheEntry> => ({
    outcome: { ok: true, module: 'export default function Mock() {}', revisionId: 'rev_0003' },
    runtimeSource: '',
  });

  it('renders a pending state and no sandbox while the head revision is unknown', () => {
    const [pending] = toNodes(
      [card],
      [],
      new Set<string>(),
      [],
      [alexSponsor],
      new Map(),
      undefined,
      undefined,
      () => null,
    );
    if (pending === undefined) throw new Error('toNodes produced no node');
    expect(pending.data.revisionPending).toBe(true);
    const markup = renderNode(pending);
    expect(markup).toContain('data-revision-pending="true"');
    expect(markup).not.toContain('<iframe');
    expect(markup).not.toContain('srcDoc');
    expect(markup).not.toContain('sandbox=');
  });

  it('mounts the sandbox once the head revision gives it a compile loader', () => {
    const [ready] = toNodes(
      [card],
      [],
      new Set<string>(),
      [],
      [alexSponsor],
      new Map(),
      undefined,
      undefined,
      () => loader,
    );
    if (ready === undefined) throw new Error('toNodes produced no node');
    expect(ready.data.revisionPending).toBe(false);
    const markup = renderNode(ready);
    expect(markup).toContain('<iframe');
    expect(markup).not.toContain('data-revision-pending');
  });
});

describe('the two-event card creation sequence never mounts the legacy sandbox', () => {
  const NEW_CARD = ObjectId.parse('obj_newjsx01');
  const NEW_REV = RevisionId.parse('rev_newjsx01');
  const source = {
    html: '<div id="root"></div>',
    css: 'body { margin: 0; }',
    js: [
      'export default function Mock() {',
      '  return (<main><section id="hero"><h2>Hero</h2></section></main>);',
      '}',
      '',
    ].join('\n'),
  };
  const checkBar = [
    {
      kind: 'console-error' as const,
      checkId: CheckId.parse('chk_err02'),
      label: 'No console errors',
      maxErrors: 0,
    },
  ];
  const scaffoldSource = { html: '<main id="app"></main>', css: '', js: '' };
  const created = PrototypeCard.parse({
    id: NEW_CARD,
    roomId: ROOM_ID_VALUE,
    type: 'prototype',
    title: 'Prototype beside obj_brief01',
    source: scaffoldSource,
    viewport: 'desktop',
    checkBar,
    x: 700,
    y: 120,
    width: 580,
    height: 540,
    zIndex: 4,
    ownerSponsorId: alexHuman.sponsorId,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
    lastCheckRunId: null,
  });
  const scaffoldRevision = Revision.parse({
    revisionId: NEW_REV,
    objectId: NEW_CARD,
    parentRevisionId: null,
    seq: 1,
    author: alexHuman,
    payload: SharedRevisionPayload.parse({
      type: 'prototype',
      title: 'Prototype beside obj_brief01',
      source: scaffoldSource,
      viewport: 'desktop',
      checkBar,
    }),
    createdAt: '2026-12-15T00:00:00.000Z',
  });
  const landedRevisionId = RevisionId.parse('rev_newjsx02');
  const revision = Revision.parse({
    revisionId: landedRevisionId,
    objectId: NEW_CARD,
    parentRevisionId: NEW_REV,
    seq: 2,
    author: alexHuman,
    payload: SharedRevisionPayload.parse({
      type: 'prototype',
      title: 'Just created',
      source,
      viewport: 'desktop',
      checkBar,
    }),
    createdAt: '2026-12-15T00:00:01.000Z',
  });

  /** The loader App builds: a card compiles only once its head revision has script. */
  function compileFor(data: RoomData): (card: Card) => (() => Promise<CompileCacheEntry>) | null {
    return (card) => {
      const revisions = data.revisions.filter((entry) => entry.objectId === card.id);
      const head = revisions.reduce<Revision | null>(
        (best, entry) => (best === null || entry.seq > best.seq ? entry : best),
        null,
      );
      if (head === null || !revisionHasCompilableSource(head)) return null;
      return async () => ({
        outcome: { ok: true, module: 'export default function Mock() {}', revisionId: head.revisionId },
        runtimeSource: '',
      });
    };
  }

  function project(data: RoomData): CardNode {
    const nodes = toNodes(
      data.cards,
      data.comments,
      staleCardIds(data.stale),
      data.checkRuns,
      data.sponsors,
      data.agentLabels,
      undefined,
      data.state,
      compileFor(data),
    );
    const node = nodes.find((candidate) => candidate.id === NEW_CARD);
    if (node === undefined) throw new Error('the created card is not in the projection');
    return node;
  }

  it('holds the frame pending on cardDelta and mounts it only after revisionLanded', () => {
    const snapshot = fixtureSnapshot();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Event 1: the card row arrives before its revision.
      const afterCard = applyServerEvent(EMPTY_ROOM_DATA, {
        type: 'server.snapshot',
        seq: snapshot.seq,
        snapshot,
      });
      const withCard = applyServerEvent(afterCard, {
        type: 'server.cardDelta',
        seq: snapshot.seq + 1,
        delta: { op: 'upsert', card: created },
      });
      expect(withCard.cards.some((card) => card.id === NEW_CARD)).toBe(true);
      expect(withCard.revisions.some((entry) => entry.objectId === NEW_CARD)).toBe(false);

      const pendingNode = project(withCard);
      expect(pendingNode.data.revisionPending).toBe(true);
      const pendingMarkup = renderNode(pendingNode);
      expect(pendingMarkup).toContain('data-revision-pending="true"');
      expect(pendingMarkup).not.toContain('<iframe');
      expect(pendingMarkup).not.toContain('sandbox=');
      expect(errorSpy).not.toHaveBeenCalled();

      // Event 2: the scaffold revision lands before the real source does. Its script
      // is empty, so compiling it would be a 400; the card must stay pending.
      const withScaffold = applyServerEvent(withCard, {
        type: 'server.revisionLanded',
        seq: snapshot.seq + 2,
        revision: scaffoldRevision,
      });
      const scaffoldNode = project(withScaffold);
      expect(scaffoldNode.data.revisionPending).toBe(true);
      expect(scaffoldNode.data.compile).toBeNull();
      const scaffoldMarkup = renderNode(scaffoldNode);
      expect(scaffoldMarkup).toContain('data-revision-pending="true"');
      expect(scaffoldMarkup).not.toContain('<iframe');
      expect(errorSpy).not.toHaveBeenCalled();

      // Event 3: landRevision delivers real source; the frame can now compile.
      const withRevision = applyServerEvent(withScaffold, {
        type: 'server.revisionLanded',
        seq: snapshot.seq + 3,
        revision,
      });
      const readyNode = project(withRevision);
      expect(readyNode.data.revisionPending).toBe(false);
      expect(readyNode.data.compile).not.toBeNull();
      const readyMarkup = renderNode(readyNode);
      expect(readyMarkup).toContain('<iframe');
      expect(readyMarkup).not.toContain('data-revision-pending');
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('a frame mounted after a write receives the slice the room already holds', () => {
  it('posts the bridge outcome through the helper that carries the ready followups', () => {
    // A source guard, like the channel guard in sandboxBridge.test.ts: the node must
    // post an outcome with its followups, not just the reply, or a frame that mounts
    // after a write stays at the initial value until the next write.
    const node = code(readFileSync(fileURLToPath(new URL('./PrototypeNode.tsx', import.meta.url)), 'utf8'));
    expect(node).toMatch(/postOutcomeToPrototypeFrame\(/);
    expect(node).not.toMatch(/postToPrototypeFrame\([^)]*outcome\.message/);
  });
});

describe('DOM-anchored pins show their selector and fall back to coordinates', () => {
  const card = prototypeCard(580, 540);
  const coordinate = PinComment.parse({
    id: 'cmt_coord01',
    roomId: ROOM_ID_VALUE,
    anchor: { x: 0.2, y: 0.3, objectId: card.id, revisionId: null },
    author: alexHuman,
    body: 'Coordinate-only note',
    parentCommentId: null,
    resolved: false,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  });
  const anchored = PinComment.parse({
    id: 'cmt_anchor01',
    roomId: ROOM_ID_VALUE,
    anchor: { x: 0.7, y: 0.8, objectId: card.id, revisionId: null, selector: '#hero' },
    author: alexHuman,
    body: 'Anchored note',
    parentCommentId: null,
    resolved: false,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  });

  function renderWithComments(): string {
    const [node] = toNodes([card], [coordinate, anchored], new Set<string>(), [], [alexSponsor]);
    if (node === undefined) throw new Error('toNodes produced no node');
    return renderNode(node);
  }

  it('shows the selector badge in the pin thread and marker metadata', () => {
    const markup = renderWithComments();
    expect(markup).toContain('data-pin-thread="true"');
    expect(markup).toContain('data-pin-selector="#hero"');
    expect(markup).toContain('>#hero</code>');
    expect(markup).toContain('element #hero');
    expect(markup).toContain('Anchored note');
    expect(markup).toContain('Coordinate-only note');
  });

  it('keeps coordinate-only pins free of selector markup and uses x/y fallback percentages', () => {
    const markup = renderWithComments();
    // One marker attribute and one thread badge for the single anchored pin.
    expect(markup.match(/data-pin-selector=/g)).toHaveLength(2);
    expect(markup).toContain('left:20%');
    expect(markup).toContain('top:30%');
    // No resolved points in a static render, so the anchored pin falls back to its anchor.
    expect(markup).toContain('left:70%');
    expect(markup).toContain('top:80%');
  });
});
