import { describe, expect, it } from 'vitest';
import { SharedRevisionPayload } from '@kiln/protocol';
import {
  prototypeNodeHeight,
  revisionHasCompilableSource,
  semanticZoomTier,
  staleCardIds,
  toNodes,
} from './projection';
import { fixtureSnapshot } from '../room/fixtures';

describe('semanticZoomTier', () => {
  it('shows titles at far zoom, detail when near', () => {
    expect(semanticZoomTier(0.3)).toBe('far');
    expect(semanticZoomTier(0.54)).toBe('far');
    expect(semanticZoomTier(0.55)).toBe('mid');
    expect(semanticZoomTier(0.94)).toBe('mid');
    expect(semanticZoomTier(0.95)).toBe('near');
    expect(semanticZoomTier(2)).toBe('near');
  });
});

describe('revisionHasCompilableSource', () => {
  const snapshot = fixtureSnapshot();
  const found = snapshot.revisions.find((revision) => revision.payload.type === 'prototype');
  if (found === undefined || found.payload.type !== 'prototype') {
    throw new Error('fixture has no prototype revision');
  }
  const prototypeRevision = found;
  const prototypePayload = found.payload;
  const withScript = (js: string) => ({
    ...prototypeRevision,
    payload: SharedRevisionPayload.parse({
      type: 'prototype',
      title: prototypePayload.title,
      source: { html: '<main id="app"></main>', css: '', js },
      viewport: prototypePayload.viewport,
      checkBar: prototypePayload.checkBar,
    }),
  });
  const scaffold = withScript('');

  it('refuses the empty pre-landing scaffold revision', () => {
    expect(revisionHasCompilableSource(scaffold)).toBe(false);
    expect(revisionHasCompilableSource(withScript('   \n'))).toBe(false);
  });

  it('accepts a revision that carries prototype script', () => {
    expect(revisionHasCompilableSource(prototypeRevision)).toBe(true);
  });

  it('refuses a revision of a card type with nothing to compile', () => {
    const brief = snapshot.revisions.find((revision) => revision.payload.type === 'brief');
    if (brief === undefined) throw new Error('fixture has no brief revision');
    expect(revisionHasCompilableSource(brief)).toBe(false);
  });
});

describe('a prototype whose head revision has not arrived yet', () => {
  const snapshot = fixtureSnapshot();
  const loader = async () => ({
    outcome: { ok: true as const, module: 'export default function Mock() {}', revisionId: 'rev_0003' },
    runtimeSource: '',
  });

  it('is pending while the canvas can compile but the card has no revision', () => {
    const nodes = toNodes(
      snapshot.cards,
      snapshot.comments,
      staleCardIds(snapshot.stale),
      [],
      [],
      new Map(),
      undefined,
      undefined,
      () => null,
    );
    const prototype = nodes.find((node) => node.type === 'prototype');
    expect(prototype?.data.revisionPending).toBe(true);
    expect(prototype?.data.compile).toBeNull();
    // A non-prototype card is never pending: it has nothing to compile.
    const brief = nodes.find((node) => node.type === 'brief');
    expect(brief?.data.revisionPending).toBe(false);
  });

  it('is not pending once its head revision gives the canvas a loader', () => {
    const nodes = toNodes(
      snapshot.cards,
      snapshot.comments,
      staleCardIds(snapshot.stale),
      [],
      [],
      new Map(),
      undefined,
      undefined,
      () => loader,
    );
    const prototype = nodes.find((node) => node.type === 'prototype');
    expect(prototype?.data.revisionPending).toBe(false);
    expect(prototype?.data.compile).not.toBeNull();
  });

  it('stays pending when the only head revision is the empty pre-landing scaffold', () => {
    const protoCard = snapshot.cards.find((card) => card.type === 'prototype');
    if (protoCard === undefined) throw new Error('fixture has no prototype card');
    const found = snapshot.revisions.find((revision) => revision.objectId === protoCard.id);
    if (found === undefined || found.payload.type !== 'prototype') {
      throw new Error('fixture prototype has no prototype revision');
    }
    const scaffold = {
      ...found,
      payload: SharedRevisionPayload.parse({
        type: 'prototype',
        title: found.payload.title,
        source: { html: '<main id="app"></main>', css: '', js: '' },
        viewport: found.payload.viewport,
        checkBar: found.payload.checkBar,
      }),
    };
    const compileFor = (card: { id: string }) => {
      const head = [scaffold]
        .filter((revision) => revision.objectId === card.id)
        .reduce<(typeof scaffold) | null>(
          (best, revision) => (best === null || revision.seq > best.seq ? revision : best),
          null,
        );
      if (head === null || !revisionHasCompilableSource(head)) return null;
      return loader;
    };
    const nodes = toNodes(
      snapshot.cards,
      snapshot.comments,
      staleCardIds(snapshot.stale),
      [],
      [],
      new Map(),
      undefined,
      undefined,
      compileFor,
    );
    const prototype = nodes.find((node) => node.id === protoCard.id);
    expect(prototype?.data.revisionPending).toBe(true);
    expect(prototype?.data.compile).toBeNull();
  });

  it('keeps the legacy preview available when the canvas has no compile route', () => {
    const nodes = toNodes(snapshot.cards, snapshot.comments, staleCardIds(snapshot.stale), []);
    const prototype = nodes.find((node) => node.type === 'prototype');
    expect(prototype?.data.compile).toBeNull();
    expect(prototype?.data.revisionPending).toBe(false);
  });
});

describe('toNodes', () => {
  it('projects every protocol card to a node with its own type and geometry', () => {
    const snapshot = fixtureSnapshot();
    const nodes = toNodes(snapshot.cards, snapshot.comments, staleCardIds(snapshot.stale), []);
    expect(nodes).toHaveLength(3);
    expect(new Set(nodes.map((node) => node.type))).toEqual(new Set(['brief', 'prototype', 'tasks']));
    for (const node of nodes) {
      const card = node.data.card;
      // A prototype may grow beyond its placed height so its preview stage is not
      // clipped; every other card keeps the exact geometry the room stored.
      const height = card.type === 'prototype' ? prototypeNodeHeight(card) : card.height;
      expect(node.style).toMatchObject({ width: card.width, height });
      expect(node.position).toEqual({ x: card.x, y: card.y });
    }
  });

  it('attaches comments to the card their anchor names', () => {
    const snapshot = fixtureSnapshot();
    const nodes = toNodes(snapshot.cards, snapshot.comments, staleCardIds(snapshot.stale), []);
    const prototype = nodes.find((node) => node.type === 'prototype');
    expect(prototype?.data.comments).toHaveLength(2);
    const brief = nodes.find((node) => node.type === 'brief');
    expect(brief?.data.comments).toHaveLength(0);
  });

  it('marks only the cards named by a staleness record', () => {
    const snapshot = fixtureSnapshot();
    const stale = staleCardIds(snapshot.stale);
    const nodes = toNodes(snapshot.cards, snapshot.comments, stale, []);
    expect(nodes.filter((node) => node.data.stale)).toHaveLength(1);
  });

  it('carries the latest check results onto the prototype', () => {
    const snapshot = fixtureSnapshot();
    const run = {
      id: 'run_0001' as never,
      suiteId: 'sut_0001' as never,
      roomId: snapshot.roomId,
      objectId: snapshot.cards[1]?.id ?? snapshot.cards[0]?.id ?? ('obj_x' as never),
      revisionId: 'rev_0003' as never,
      status: 'passed' as const,
      results: [],
      startedAt: '2026-12-14T20:00:00.000Z',
      finishedAt: null,
    };
    const nodes = toNodes(snapshot.cards, snapshot.comments, staleCardIds(snapshot.stale), [run]);
    const prototype = nodes.find((node) => node.type === 'prototype');
    expect(prototype?.data.checkStatus).toBe('passed');
  });
});
