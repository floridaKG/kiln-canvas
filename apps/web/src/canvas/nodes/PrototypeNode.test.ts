import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CheckId, ObjectId, PrototypeCard } from '@kiln/protocol';
import { PrototypeNode } from './PrototypeNode';
import { SemanticZoomContext } from '../context';
import { toNodes, type CardNode, type SemanticZoomTier } from '../projection';
import { ROOM_ID_VALUE, alexHuman, alexSponsor } from '../../room/fixtures';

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

  it('leaves a card that is already tall enough at its own height', () => {
    const node = nodeFor(prototypeCard(580, 540));
    expect(node.style?.height).toBe(540);
    expect(iframeHeight(renderNode(node))).toBe(540 - CHROME_HEIGHT);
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
