import { describe, expect, it } from 'vitest';
import {
  AutoresearchLoop,
  BranchId,
  CheckId,
  LoopId,
  ObjectId,
  Revision,
  RevisionId,
  RoomId,
  RunId,
  SharedRevisionPayload,
  SponsorId,
  SuiteId,
  Trial,
  TrialId,
  Variant,
  VariantId,
  type ActorIdentity,
} from '@kiln/protocol';
import {
  buildVariantTree,
  depthOf,
  formatDelta,
  headRevisionOf,
  treeWinner,
  type TreeSource,
  type VariantNodeView,
  type VariantTree,
} from './variantTree';

/**
 * Every row is parsed through `@kiln/protocol`, so a schema change breaks this
 * file instead of letting a fixture drift into a shape the server never sends.
 */
const BASE = Date.parse('2026-12-14T20:00:00.000Z');
const at = (offsetSeconds: number): string => new Date(BASE + offsetSeconds * 1000).toISOString();

const ROOM = RoomId.parse('room_kiln01');
const OBJ_PROTO = ObjectId.parse('obj_proto01');
const OBJ_OTHER = ObjectId.parse('obj_other01');
const SUITE = SuiteId.parse('sut_0001');
const AUTHOR: ActorIdentity = { kind: 'human', sponsorId: SponsorId.parse('spn_alex01') };

const PROTOTYPE_PAYLOAD = {
  type: 'prototype' as const,
  title: 'Signup — hero step',
  source: {
    html: '<main class="shell"><button data-testid="cta">Create my board</button></main>',
    css: '.shell { min-height: 100vh; }',
    js: '',
  },
  viewport: 'desktop' as const,
  checkBar: [
    {
      kind: 'console-error' as const,
      checkId: CheckId.parse('chk_err01'),
      label: 'No console errors',
      maxErrors: 0,
    },
  ],
};

function makeLoop(spec: {
  id: string;
  objectId?: ObjectId;
  direction?: 'maximize' | 'minimize';
  createdAt?: number;
}): AutoresearchLoop {
  return AutoresearchLoop.parse({
    id: LoopId.parse(spec.id),
    roomId: ROOM,
    objectId: spec.objectId ?? OBJ_PROTO,
    suiteId: SUITE,
    metricName: 'check bar score',
    direction: spec.direction ?? 'maximize',
    iterationBudget: 12,
    iterationsUsed: 4,
    status: 'running',
    bestScore: null,
    bestVariantId: null,
    createdAt: at(spec.createdAt ?? 0),
  });
}

function makeVariant(spec: {
  id: string;
  loopId?: string;
  parentVariantId?: string | null;
  revisionId?: string;
  createdAt?: number;
}): Variant {
  const body = spec.id.replace('var_', '');
  const parentVariantId =
    spec.parentVariantId === undefined || spec.parentVariantId === null
      ? null
      : VariantId.parse(spec.parentVariantId);
  return Variant.parse({
    id: VariantId.parse(spec.id),
    loopId: LoopId.parse(spec.loopId ?? 'lop_0001'),
    branchId: BranchId.parse(`brn_${body}`),
    label: `Variant ${body}`,
    params: { heroPadding: 24, align: 'center', stickyCta: true },
    revisionId: RevisionId.parse(spec.revisionId ?? `rev_${body}`),
    parentVariantId,
    direction: { label: 'Tighten the hero', rationale: 'Pin comment asked for a shorter first screen' },
    createdAt: at(spec.createdAt ?? 0),
  });
}

function makeTrial(spec: {
  id: string;
  variantId: string;
  score: number;
  scoreDelta?: number | null;
  outcome?: 'keep' | 'discard';
  producedRevisionId?: string;
  loopId?: string;
  measuredAt?: number;
}): Trial {
  const body = spec.id.replace('tri_', '');
  const variantBody = spec.variantId.replace('var_', '');
  return Trial.parse({
    id: TrialId.parse(spec.id),
    loopId: LoopId.parse(spec.loopId ?? 'lop_0001'),
    variantId: VariantId.parse(spec.variantId),
    runId: RunId.parse(`run_${body}`),
    score: spec.score,
    scoreDelta: spec.scoreDelta ?? null,
    outcome:
      spec.outcome === 'keep'
        ? {
            outcome: 'keep',
            producedRevisionId: RevisionId.parse(spec.producedRevisionId ?? `rev_${variantBody}`),
          }
        : { outcome: 'discard' },
    measuredAt: at(spec.measuredAt ?? 0),
  });
}

function makeRevision(spec: {
  id: string;
  seq: number;
  objectId?: ObjectId;
  parentRevisionId?: string | null;
  createdAt?: number;
}): Revision {
  return Revision.parse({
    revisionId: RevisionId.parse(spec.id),
    objectId: spec.objectId ?? OBJ_PROTO,
    parentRevisionId:
      spec.parentRevisionId === undefined || spec.parentRevisionId === null
        ? null
        : RevisionId.parse(spec.parentRevisionId),
    seq: spec.seq,
    author: AUTHOR,
    payload: SharedRevisionPayload.parse(PROTOTYPE_PAYLOAD),
    createdAt: at(spec.createdAt ?? 0),
  });
}

function treeOf(source: TreeSource, objectId: ObjectId = OBJ_PROTO): VariantTree {
  const tree = buildVariantTree(source, objectId);
  if (tree === null) throw new Error(`expected a variant tree for ${objectId}`);
  return tree;
}

function nodeOf(tree: VariantTree, variantId: string): VariantNodeView {
  const node = tree.nodes.find((entry) => entry.variant.id === variantId);
  if (node === undefined) throw new Error(`no node for ${variantId}`);
  return node;
}

/** Root -> child -> grandchild, with four trials spread across the three. */
function nestedSnapshot(): TreeSource {
  return {
    loops: [makeLoop({ id: 'lop_0001' })],
    variants: [
      makeVariant({ id: 'var_0001', createdAt: 0 }),
      makeVariant({ id: 'var_0002', parentVariantId: 'var_0001', createdAt: 10 }),
      makeVariant({ id: 'var_0003', parentVariantId: 'var_0002', createdAt: 20 }),
    ],
    trials: [
      makeTrial({
        id: 'tri_0002',
        variantId: 'var_0001',
        score: 0.62,
        scoreDelta: 0.12,
        outcome: 'keep',
        measuredAt: 5,
      }),
      makeTrial({
        id: 'tri_0001',
        variantId: 'var_0001',
        score: 0.5,
        scoreDelta: null,
        outcome: 'discard',
        measuredAt: 0,
      }),
      makeTrial({
        id: 'tri_0004',
        variantId: 'var_0003',
        score: 0.66,
        scoreDelta: -0.04,
        outcome: 'discard',
        measuredAt: 20,
      }),
      makeTrial({
        id: 'tri_0003',
        variantId: 'var_0002',
        score: 0.7,
        scoreDelta: 0.08,
        outcome: 'keep',
        measuredAt: 10,
      }),
    ],
    revisions: [makeRevision({ id: 'rev_0001', seq: 1 })],
  };
}

describe('buildVariantTree', () => {
  it('keeps all three nodes and all four trials of a hydrated snapshot', () => {
    const source = nestedSnapshot();
    const tree = treeOf(source);

    expect(tree.nodes).toHaveLength(3);
    expect(tree.trials).toHaveLength(4);
    expect(tree.roots).toHaveLength(1);
    expect(tree.roots[0]?.variant.id).toBe('var_0001');
    expect(nodeOf(tree, 'var_0001').children.map((child) => child.variant.id)).toEqual(['var_0002']);
    expect(nodeOf(tree, 'var_0002').children.map((child) => child.variant.id)).toEqual(['var_0003']);
    expect(tree.trials.map((trial) => trial.id)).toEqual(['tri_0001', 'tri_0002', 'tri_0003', 'tri_0004']);
    // The snapshot arrays are the caller's; building a tree must not reorder them.
    expect(source.trials.map((trial) => trial.id)).toEqual(['tri_0002', 'tri_0001', 'tri_0004', 'tri_0003']);
  });

  it('keeps a trial-less sibling instead of dropping it', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [
        makeVariant({ id: 'var_0001', revisionId: 'rev_0001', createdAt: 0 }),
        makeVariant({ id: 'var_0002', parentVariantId: 'var_0001', revisionId: 'rev_0002', createdAt: 10 }),
      ],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.5, outcome: 'keep', measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0001', score: 0.55, outcome: 'keep', measuredAt: 10 }),
      ],
      revisions: [],
    });

    expect(tree.nodes.map((node) => node.variant.id)).toEqual(['var_0001', 'var_0002']);
    expect(nodeOf(tree, 'var_0001').trials).toHaveLength(2);
    expect(nodeOf(tree, 'var_0002').trials).toHaveLength(0);
    expect(nodeOf(tree, 'var_0002').state).toBe('pending');
    expect(tree.headRevisionId).toBeNull();
  });

  it('returns null for an object with no loop', () => {
    expect(buildVariantTree(nestedSnapshot(), OBJ_OTHER)).toBeNull();
    expect(buildVariantTree({ loops: [], variants: [], trials: [], revisions: [] }, OBJ_PROTO)).toBeNull();
  });

  it('builds only the newest loop on the object', () => {
    const tree = treeOf({
      loops: [
        makeLoop({ id: 'lop_0002', createdAt: 100 }),
        makeLoop({ id: 'lop_0001', createdAt: 0 }),
      ],
      variants: [
        makeVariant({ id: 'var_0001', loopId: 'lop_0001', createdAt: 0 }),
        makeVariant({ id: 'var_0002', loopId: 'lop_0002', createdAt: 100 }),
      ],
      trials: [
        makeTrial({ id: 'tri_0001', loopId: 'lop_0001', variantId: 'var_0001', score: 0.9, measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', loopId: 'lop_0002', variantId: 'var_0002', score: 0.4, measuredAt: 100 }),
      ],
      revisions: [],
    });

    expect(tree.loop.id).toBe('lop_0002');
    expect(tree.nodes.map((node) => node.variant.id)).toEqual(['var_0002']);
    expect(tree.trials.map((trial) => trial.id)).toEqual(['tri_0002']);
  });

  it('reads the head from the highest revision sequence of that object', () => {
    const revisions = [
      makeRevision({ id: 'rev_0001', seq: 1 }),
      makeRevision({ id: 'rev_0003', seq: 2, parentRevisionId: 'rev_0001' }),
      makeRevision({ id: 'rev_0009', seq: 7, objectId: OBJ_OTHER }),
    ];

    expect(headRevisionOf(revisions, OBJ_PROTO)?.revisionId).toBe('rev_0003');
    expect(headRevisionOf(revisions, ObjectId.parse('obj_missing1'))).toBeNull();

    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001', revisionId: 'rev_0001' })],
      trials: [],
      revisions,
    });
    expect(tree.headRevisionId).toBe('rev_0003');
  });
});

describe('variant state', () => {
  it('marks a variant with a keep trial as kept and names the landed revision', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001', revisionId: 'rev_0001' })],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.5, outcome: 'discard', measuredAt: 0 }),
        makeTrial({
          id: 'tri_0002',
          variantId: 'var_0001',
          score: 0.6,
          outcome: 'keep',
          producedRevisionId: 'rev_0007',
          measuredAt: 10,
        }),
      ],
      revisions: [],
    });

    const node = nodeOf(tree, 'var_0001');
    expect(node.state).toBe('kept');
    expect(node.keptRevisionId).toBe('rev_0007');
  });

  it('marks a variant with only discards as discarded and names no revision', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001' })],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.5, outcome: 'discard', measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0001', score: 0.4, outcome: 'discard', measuredAt: 10 }),
      ],
      revisions: [],
    });

    const node = nodeOf(tree, 'var_0001');
    expect(node.state).toBe('discarded');
    expect(node.keptRevisionId).toBeNull();
    expect(node.bestScore).toBe(0.5);
  });

  it('marks a variant with no trials as pending with no score or delta', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001' })],
      trials: [],
      revisions: [],
    });

    const node = nodeOf(tree, 'var_0001');
    expect(node.state).toBe('pending');
    expect(node.bestScore).toBeNull();
    expect(node.latestDelta).toBeNull();
    expect(node.trials).toEqual([]);
  });
});

describe('direction-aware scores', () => {
  it('takes the lowest score when the loop minimizes', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001', direction: 'minimize' })],
      variants: [makeVariant({ id: 'var_0001' })],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.9, scoreDelta: 0, measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0001', score: 0.4, scoreDelta: -0.5, measuredAt: 10 }),
        makeTrial({ id: 'tri_0003', variantId: 'var_0001', score: 0.7, scoreDelta: 0.3, measuredAt: 20 }),
      ],
      revisions: [],
    });

    expect(nodeOf(tree, 'var_0001').bestScore).toBe(0.4);
  });

  it('takes the highest score when the loop maximizes', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001', direction: 'maximize' })],
      variants: [makeVariant({ id: 'var_0001' })],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.4, measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0001', score: 0.9, measuredAt: 10 }),
        makeTrial({ id: 'tri_0003', variantId: 'var_0001', score: 0.7, measuredAt: 20 }),
      ],
      revisions: [],
    });

    expect(nodeOf(tree, 'var_0001').bestScore).toBe(0.9);
  });

  it('reports the latest trial delta verbatim, so a regression stays negative', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001', direction: 'maximize' })],
      variants: [makeVariant({ id: 'var_0001', loopId: 'lop_0001' })],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.8, scoreDelta: 0.2, measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0001', score: 0.7, scoreDelta: -0.04, measuredAt: 10 }),
      ],
      revisions: [],
    });

    const node = nodeOf(tree, 'var_0001');
    expect(node.latestDelta).toBe(-0.04);
    expect(node.bestScore).toBe(0.8);
  });

  it('orders each node trials oldest first even when rows arrive shuffled', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001' })],
      trials: [
        makeTrial({ id: 'tri_0003', variantId: 'var_0001', score: 0.7, measuredAt: 20 }),
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.5, measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0001', score: 0.6, measuredAt: 10 }),
      ],
      revisions: [],
    });

    expect(nodeOf(tree, 'var_0001').trials.map((trial) => trial.id)).toEqual([
      'tri_0001',
      'tri_0002',
      'tri_0003',
    ]);
    expect(nodeOf(tree, 'var_0001').latestDelta).toBeNull();
  });
});

describe('staleness', () => {
  it('is fresh while the head is the variant own revision', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001', revisionId: 'rev_0001' })],
      trials: [makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.5, outcome: 'discard', measuredAt: 0 })],
      revisions: [makeRevision({ id: 'rev_0001', seq: 1 })],
    });

    expect(tree.headRevisionId).toBe('rev_0001');
    expect(nodeOf(tree, 'var_0001').stale).toBe(false);
  });

  it('goes stale when the head moves to a foreign revision', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001', revisionId: 'rev_0001' })],
      trials: [makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.5, outcome: 'discard', measuredAt: 0 })],
      revisions: [
        makeRevision({ id: 'rev_0001', seq: 1 }),
        makeRevision({ id: 'rev_0002', seq: 2, parentRevisionId: 'rev_0001' }),
      ],
    });

    expect(nodeOf(tree, 'var_0001').stale).toBe(true);
  });

  it('stays fresh when the head is the revision this variant keep landed', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001', revisionId: 'rev_0001' })],
      trials: [
        makeTrial({
          id: 'tri_0001',
          variantId: 'var_0001',
          score: 0.5,
          outcome: 'keep',
          producedRevisionId: 'rev_0002',
          measuredAt: 0,
        }),
      ],
      revisions: [
        makeRevision({ id: 'rev_0001', seq: 1 }),
        makeRevision({ id: 'rev_0002', seq: 2, parentRevisionId: 'rev_0001' }),
      ],
    });

    const node = nodeOf(tree, 'var_0001');
    expect(node.keptRevisionId).toBe('rev_0002');
    expect(tree.headRevisionId).toBe('rev_0002');
    expect(node.stale).toBe(false);
  });
});

describe('ordering and depth', () => {
  it('lists parents before children even when rows arrive out of order', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [
        makeVariant({ id: 'var_0003', parentVariantId: 'var_0002', createdAt: 20 }),
        makeVariant({ id: 'var_0002', parentVariantId: 'var_0001', createdAt: 10 }),
        makeVariant({ id: 'var_0001', createdAt: 0 }),
      ],
      trials: [],
      revisions: [],
    });

    expect(tree.nodes.map((node) => node.variant.id)).toEqual(['var_0001', 'var_0002', 'var_0003']);
  });

  it('reports depth 0/1/2 for root, child and grandchild', () => {
    const tree = treeOf(nestedSnapshot());

    expect(depthOf(tree, nodeOf(tree, 'var_0001'))).toBe(0);
    expect(depthOf(tree, nodeOf(tree, 'var_0002'))).toBe(1);
    expect(depthOf(tree, nodeOf(tree, 'var_0003'))).toBe(2);
  });
});

describe('treeWinner', () => {
  it('picks the best kept trial in the loop direction', () => {
    const maximize = treeOf({
      loops: [makeLoop({ id: 'lop_0001', direction: 'maximize' })],
      variants: [makeVariant({ id: 'var_0001' })],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.7, outcome: 'keep', measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0001', score: 0.9, outcome: 'keep', measuredAt: 10 }),
      ],
      revisions: [],
    });
    expect(treeWinner(maximize)?.trial.id).toBe('tri_0002');

    const minimize = treeOf({
      loops: [makeLoop({ id: 'lop_0001', direction: 'minimize' })],
      variants: [makeVariant({ id: 'var_0001' })],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.7, outcome: 'keep', measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0001', score: 0.2, outcome: 'keep', measuredAt: 10 }),
      ],
      revisions: [],
    });
    expect(treeWinner(minimize)?.trial.id).toBe('tri_0002');
  });

  it('never returns a discard, however high it scored', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001', direction: 'maximize' })],
      variants: [
        makeVariant({ id: 'var_0001', createdAt: 0 }),
        makeVariant({ id: 'var_0002', parentVariantId: 'var_0001', createdAt: 10 }),
      ],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 1, outcome: 'discard', measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0002', score: 0.5, outcome: 'keep', measuredAt: 10 }),
      ],
      revisions: [],
    });

    expect(treeWinner(tree)?.variant.id).toBe('var_0002');
    expect(treeWinner(tree)?.trial.id).toBe('tri_0002');
  });

  it('breaks an exact tie with the later measurement', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001', direction: 'maximize' })],
      variants: [
        makeVariant({ id: 'var_0001', createdAt: 0 }),
        makeVariant({ id: 'var_0002', createdAt: 10 }),
      ],
      trials: [
        makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.8, outcome: 'keep', measuredAt: 0 }),
        makeTrial({ id: 'tri_0002', variantId: 'var_0002', score: 0.8, outcome: 'keep', measuredAt: 20 }),
      ],
      revisions: [],
    });

    expect(treeWinner(tree)?.trial.id).toBe('tri_0002');
  });

  it('returns null when nothing was kept', () => {
    const tree = treeOf({
      loops: [makeLoop({ id: 'lop_0001' })],
      variants: [makeVariant({ id: 'var_0001' })],
      trials: [makeTrial({ id: 'tri_0001', variantId: 'var_0001', score: 0.5, outcome: 'discard', measuredAt: 0 })],
      revisions: [],
    });

    expect(treeWinner(tree)).toBeNull();
  });

  it('returns null without a tree', () => {
    expect(treeWinner(null)).toBeNull();
  });
});

describe('formatDelta', () => {
  it('renders a missing delta as an em dash', () => {
    expect(formatDelta(null)).toBe('—');
    expect(formatDelta(null)).toBe('\u2014');
  });

  it('renders zero as plus-or-minus zero points', () => {
    expect(formatDelta(0)).toBe('±0pt');
  });

  it('renders a gain as whole points', () => {
    expect(formatDelta(0.12)).toBe('+12pt');
  });

  it('renders a loss with a real minus sign, not a hyphen', () => {
    expect(formatDelta(-0.04)).toBe('−4pt');
    expect(formatDelta(-0.04)).toBe('\u22124pt');
    expect(formatDelta(-0.04)).not.toContain('-');
  });
});
