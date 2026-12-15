import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CausalEdge, ObjectId, RevisionId } from '@kiln/protocol';
import { fixtureSnapshot } from '../room/fixtures';
import { edgeSummary, EDGE_STROKE, staleEdgeIds, toEdges } from './projection';

/**
 * The canvas must draw the room's typed edges.
 *
 * The `drives` edge from a brief to the prototype is the product's central visual
 * claim: without it the board is a set of cards, not a causal blueprint. The canvas
 * shipped with `edges={[]}`, so a seeded room showed nothing.
 */
const ROOM = 'room_kiln01';
const BRIEF = 'obj_brief01';
const PROTO = 'obj_proto01';
const TASKS = 'obj_tasks01';

function edge(
  id: string,
  relation: 'drives' | 'revises' | 'verifies' | 'merges',
  from: string,
  to: string,
): CausalEdge {
  return CausalEdge.parse({
    id,
    roomId: ROOM,
    relation,
    from: { kind: 'object', objectId: from },
    to: { kind: 'object', objectId: to },
    createdAt: '2026-12-15T09:00:00.000Z',
  });
}

function cards(ids: readonly string[]) {
  const snapshot = fixtureSnapshot();
  return snapshot.cards.filter((card) => ids.includes(String(card.id)));
}

describe('the canvas projects the room\'s typed edges', () => {
  it('draws the seeded drives edge from the brief to the prototype', () => {
    // The fixture is the room the canvas boots with; its edges are the ones a judge
    // sees on a fresh board.
    const snapshot = fixtureSnapshot();
    const flows = toEdges(snapshot.edges, snapshot.cards);
    const drives = flows.find((flow) => flow.data?.relation === 'drives');
    expect(drives, 'the seeded room must draw its drives edge').toBeDefined();
    expect(drives?.source).toBe(String(snapshot.cards[0]!.id));
    expect(drives?.target).toBe(String(snapshot.cards[1]!.id));
    expect(flows).toHaveLength(snapshot.edges.length);
  });

  it('draws every relation the room can record, each as itself', () => {
    const source = cards([BRIEF, PROTO, TASKS]);
    const flows = toEdges(
      [
        edge('edg_drives', 'drives', BRIEF, PROTO),
        edge('edg_revises', 'revises', PROTO, BRIEF),
        edge('edg_verifies', 'verifies', PROTO, TASKS),
        edge('edg_merges', 'merges', PROTO, TASKS),
      ],
      source,
    );
    expect(flows.map((flow) => flow.data?.relation)).toEqual(['drives', 'revises', 'verifies', 'merges']);
    // A drives edge and a verifies edge must not look identical.
    expect(new Set(flows.map((flow) => flow.style?.stroke)).size).toBe(4);
    for (const flow of flows) {
      expect(flow.style?.stroke).toBe(EDGE_STROKE[flow.data!.relation]);
      expect(flow.type).toBe('causal');
    }
  });

  it('drops an edge whose endpoint is not on this board', () => {
    // A tab that has not received a card must not draw an arrow into empty space.
    const flows = toEdges([edge('edg_drives', 'drives', BRIEF, 'obj_missing01')], cards([BRIEF]));
    expect(flows).toEqual([]);
  });

  it('keeps a revision endpoint on its card, because a card is one node', () => {
    const pinned = CausalEdge.parse({
      id: 'edg_pinned',
      roomId: ROOM,
      relation: 'verifies',
      from: { kind: 'revision', objectId: PROTO, revisionId: RevisionId.parse('rev_proto01') },
      to: { kind: 'object', objectId: TASKS },
      createdAt: '2026-12-15T09:00:00.000Z',
    });
    const flows = toEdges([pinned], cards([PROTO, TASKS]));
    expect(flows).toHaveLength(1);
    expect(flows[0]?.source).toBe(PROTO);
    expect(flows[0]?.target).toBe(TASKS);
  });

  it('names the relation in words, so the line says what it claims', () => {
    const flows = toEdges([edge('edg_drives', 'drives', BRIEF, PROTO)], cards([BRIEF, PROTO]));
    expect(flows[0]?.data?.label).toBe('drives');
    expect(edgeSummary([edge('edg_drives', 'drives', BRIEF, PROTO)], PROTO)).toBe('from drives upstream');
    expect(edgeSummary([edge('edg_drives', 'drives', BRIEF, PROTO)], BRIEF)).toBeNull();
  });

  it('reports the edges a stale record names', () => {
    const stale = staleEdgeIds([
      {
        edgeId: 'edg_drives' as never,
        objectId: ObjectId.parse(PROTO),
        sourceObjectId: ObjectId.parse(BRIEF),
        staleSinceRevisionId: RevisionId.parse('rev_brief02'),
        detectedAt: '2026-12-15T09:00:00.000Z',
      },
    ]);
    expect([...stale]).toEqual(['edg_drives']);
  });
});

describe('the canvas shell hands the projected edges to React Flow', () => {
  it('does not pass an empty edge list', () => {
    const source = readFileSync(fileURLToPath(new URL('./CanvasShell.tsx', import.meta.url)), 'utf8');
    // The defect was literally `edges={[]}`: the projection existed and was unused.
    expect(source).not.toMatch(/edges=\{\[\]\}/);
    expect(source).toMatch(/toEdges\(snapshot\.data\.edges/);
    expect(source).toMatch(/edges=\{edges\}/);
    expect(source).toMatch(/edgeTypes=\{edgeTypes\}/);
  });
});
