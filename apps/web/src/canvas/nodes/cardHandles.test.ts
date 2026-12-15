import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ReactFlowProvider } from '@xyflow/react';
import { fixtureSnapshot } from '../../room/fixtures';
import { toEdges, toNodes, type CardNode } from '../projection';
import { BriefNode } from './BriefNode';
import { PrototypeNode } from './PrototypeNode';
import { TasksNode } from './TasksNode';

/**
 * React Flow places an edge by measuring the source and target handles inside each
 * node's DOM. A card node with no handles has no anchor to draw from, so the edge is
 * dropped (error008) and the board shows cards with no causal lines between them.
 * These tests render the real node components and assert the handles exist and are
 * the exact ids the projected edges name.
 */

const APP_ORIGIN = 'http://localhost:5173';

// `sandboxDocument` pins the frame's postMessage to the app origin, and this package
// runs its tests in node, where there is no window to read that origin from.
beforeAll(() => {
  vi.stubGlobal('window', { location: { origin: APP_ORIGIN } });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const NODE_COMPONENTS = {
  brief: BriefNode,
  prototype: PrototypeNode,
  tasks: TasksNode,
} as const;

function nodesFromFixture(): CardNode[] {
  const snapshot = fixtureSnapshot();
  return toNodes(snapshot.cards, [], new Set<string>(), [], snapshot.sponsors);
}

function renderNode(node: CardNode): string {
  const Component = NODE_COMPONENTS[node.data.card.type];
  // Handle reads React Flow's store context; the component reads only `data`,
  // `selected` and `isConnectable`, the rest of NodeProps is never invoked here.
  return renderToStaticMarkup(
    createElement(
      ReactFlowProvider,
      null,
      createElement(Component as typeof BriefNode, {
        data: node.data,
        selected: false,
        isConnectable: false,
      } as Parameters<typeof BriefNode>[0]),
    ),
  );
}

const HANDLE_TAG = /<div\b[^>]*class="[^"]*react-flow__handle[^"]*"[^>]*>/g;

function handlesOf(markup: string, type: 'source' | 'target'): string[] {
  return [...markup.matchAll(HANDLE_TAG)]
    .map((match) => match[0])
    .filter((tag) => {
      const cls = /class="([^"]*)"/.exec(tag)?.[1] ?? '';
      return cls.split(/\s+/).includes(type);
    });
}

function handleId(tag: string): string | null {
  return /data-handleid="([^"]*)"/.exec(tag)?.[1] ?? null;
}

describe('every card node carries the handles its causal edges attach to', () => {
  it('renders a source and a target handle on each card type', () => {
    const nodes = nodesFromFixture();
    expect(new Set(nodes.map((node) => node.data.card.type))).toEqual(
      new Set(['brief', 'prototype', 'tasks']),
    );
    for (const node of nodes) {
      const markup = renderNode(node);
      expect(
        handlesOf(markup, 'source'),
        `${node.data.card.type} must render a source handle for its outgoing edges`,
      ).toHaveLength(1);
      expect(
        handlesOf(markup, 'target'),
        `${node.data.card.type} must render a target handle for its incoming edges`,
      ).toHaveLength(1);
    }
  });

  it('attaches every projected edge to the handle ids the nodes render', () => {
    const snapshot = fixtureSnapshot();
    const flows = toEdges(snapshot.edges, snapshot.cards);
    expect(flows.length).toBeGreaterThan(0);
    const markupById = new Map(nodesFromFixture().map((node) => [node.id, renderNode(node)]));
    // React Flow writes the edge id onto the edge group's data-id, which is the
    // selector the board's acceptance checks look up.
    expect(flows.map((flow) => flow.id)).toEqual(snapshot.edges.map((edge) => String(edge.id)));
    for (const flow of flows) {
      const sourceMarkup = markupById.get(flow.source);
      const targetMarkup = markupById.get(flow.target);
      expect(sourceMarkup, `no rendered node for edge source ${flow.source}`).toBeDefined();
      expect(targetMarkup, `no rendered node for edge target ${flow.target}`).toBeDefined();
      const sourceId = handleId(handlesOf(sourceMarkup ?? '', 'source')[0] ?? '');
      const targetId = handleId(handlesOf(targetMarkup ?? '', 'target')[0] ?? '');
      expect(sourceId, `edge ${flow.id} has no source handle to attach to`).not.toBeNull();
      expect(targetId, `edge ${flow.id} has no target handle to attach to`).not.toBeNull();
      expect(sourceId).not.toBe(targetId);
      expect(flow.sourceHandle, 'the edge must name the source handle the node renders').toBe(sourceId);
      expect(flow.targetHandle, 'the edge must name the target handle the node renders').toBe(targetId);
    }
  });
});
