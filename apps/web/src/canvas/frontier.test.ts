import { describe, expect, it } from 'vitest';
import { CheckRun, Trial } from '@kiln/protocol';
import {
  checkLabelsOf,
  plotFrontier,
  receiptsOf,
  runOf,
  screenshotTargetOf,
  type LoopFrontier,
} from './frontier';

function point(over: Partial<LoopFrontier['points'][number]> = {}): LoopFrontier['points'][number] {
  return {
    variantId: 'var_aaaa1',
    parentVariantId: null,
    label: 'root',
    trialSeq: 1,
    trialId: 'tri_aaaa1',
    score: 0.5,
    scoreDelta: null,
    frontierScore: 0.5,
    state: 'kept',
    ...over,
  };
}

function frontier(over: Partial<LoopFrontier> = {}): LoopFrontier {
  return {
    loopId: 'lop_aaaa1',
    objectId: 'obj_aaaa1',
    direction: 'maximize',
    metricName: 'checks-passing',
    bestScore: 0.9,
    bestVariantId: 'var_bbbb2',
    points: [],
    ...over,
  };
}

describe('the chart plots the server’s frontier', () => {
  it('uses the server’s running best, not a recomputed one', () => {
    // The server says the running best is 0.4 at the second point even though its
    // own score is 0.2: a client recomputing max() would draw 0.5 and disagree.
    const plotted = plotFrontier(
      frontier({
        points: [
          point({ variantId: 'var_aaaa1', trialSeq: 1, score: 0.5, frontierScore: 0.5 }),
          point({
            variantId: 'var_bbbb2',
            trialSeq: 2,
            score: 0.2,
            frontierScore: 0.4,
            state: 'discarded',
          }),
        ],
      }),
      100,
      100,
    );
    expect(plotted.points.map((entry) => entry.frontierScore)).toEqual([0.5, 0.4]);
    // 0.4 must sit above 0.2 on screen (smaller y), proving the line is the server's.
    expect(plotted.points[1]!.frontierY).toBeLessThan(plotted.points[1]!.y);
  });

  it('keeps the order the server sent and derives x from trialSeq', () => {
    const plotted = plotFrontier(
      frontier({
        points: [
          point({ variantId: 'var_aaaa1', trialSeq: 1, score: 0.1 }),
          point({ variantId: 'var_bbbb2', trialSeq: 3, score: 0.2 }),
          point({ variantId: 'var_cccc3', trialSeq: 2, score: 0.3 }),
        ],
      }),
      200,
      100,
    );
    // Plot order is the server's array order; x comes from the server's trialSeq.
    expect(plotted.points.map((entry) => entry.variantId)).toEqual(['var_aaaa1', 'var_bbbb2', 'var_cccc3']);
    expect(plotted.points[0]!.x).toBeLessThan(plotted.points[2]!.x);
    expect(plotted.points[2]!.x).toBeLessThan(plotted.points[1]!.x);
  });

  it('a discarded regression renders below its parent', () => {
    const plotted = plotFrontier(
      frontier({
        bestVariantId: 'var_aaaa1',
        points: [
          point({ variantId: 'var_aaaa1', trialSeq: 1, score: 0.8, frontierScore: 0.8, label: 'parent' }),
          point({
            variantId: 'var_bbbb2',
            parentVariantId: 'var_aaaa1',
            trialSeq: 2,
            score: 0.3,
            scoreDelta: -0.5,
            frontierScore: 0.8,
            state: 'discarded',
            label: 'regression',
          }),
        ],
      }),
      200,
      100,
    );
    const parent = plotted.points[0]!;
    const child = plotted.points[1]!;
    // Smaller y is higher on screen, so a regression must have the larger y.
    expect(child.y).toBeGreaterThan(parent.y);
    expect(child.state).toBe('discarded');
    expect(child.parentLabel).toBe('parent');
    expect(child.scoreDelta).toBe(-0.5);
  });

  it('names the best from the server rather than picking one', () => {
    const plotted = plotFrontier(
      frontier({
        bestVariantId: 'var_aaaa1',
        points: [
          point({ variantId: 'var_aaaa1', trialSeq: 1, score: 0.2 }),
          point({ variantId: 'var_bbbb2', trialSeq: 2, score: 0.9 }),
        ],
      }),
      200,
      100,
    );
    // A client choosing max() would name var_b2; the server named var_a1.
    expect(plotted.best?.variantId).toBe('var_aaaa1');
  });

  it('resolves the parent link to a label, and null for a root', () => {
    const plotted = plotFrontier(
      frontier({
        points: [
          point({ variantId: 'var_aaaa1', trialSeq: 1, label: 'root' }),
          point({ variantId: 'var_bbbb2', parentVariantId: 'var_aaaa1', trialSeq: 2, label: 'child' }),
        ],
      }),
      200,
      100,
    );
    expect(plotted.points[0]!.parentLabel).toBeNull();
    expect(plotted.points[1]!.parentLabel).toBe('root');
  });

  it('draws nothing for an empty frontier', () => {
    const plotted = plotFrontier(frontier({ points: [] }), 200, 100);
    expect(plotted.points).toEqual([]);
    expect(plotted.frontierPath).toBe('');
    expect(plotted.best).toBeNull();
  });
});

function trial(over: Record<string, unknown> = {}): Trial {
  // Parsed through the protocol schema, so the fixtures are real rows rather than
  // objects cast into shape.
  return Trial.parse({
    id: 'tri_aaaa1',
    loopId: 'lop_aaaa1',
    variantId: 'var_aaaa1',
    runId: 'run_aaaa1',
    score: 0.5,
    scoreDelta: null,
    outcome: { outcome: 'discard' },
    measuredAt: '2026-12-15T10:00:00.000Z',
    ...over,
  });
}

function run(over: Record<string, unknown> = {}): CheckRun {
  return CheckRun.parse({
    id: 'run_aaaa1',
    suiteId: 'sut_aaaa1',
    roomId: 'room_aaaa1',
    objectId: 'obj_aaaa1',
    revisionId: 'rev_aaaa1',
    status: 'failed',
    results: [
      {
        checkId: 'chk_console',
        status: 'failed',
        exitCode: null,
        detail: '2 console/page error(s) in the browser, max 0: TypeError: boom | ReferenceError: nope',
        durationMs: 12,
      },
      { checkId: 'chk_overflow', status: 'passed', exitCode: null, detail: '0px horizontal overflow', durationMs: 4 },
    ],
    startedAt: '2026-12-15T10:00:00.000Z',
    finishedAt: '2026-12-15T10:00:01.000Z',
    ...over,
  });
}

describe('a failed check keeps its captured console error', () => {
  it('carries the captured text through to the receipt', () => {
    const receipts = receiptsOf(run(), checkLabelsOf(null));
    const console = receipts.find((receipt) => receipt.checkId === 'chk_console');
    expect(console?.status).toBe('failed');
    expect(console?.detail).toContain('TypeError: boom');
    expect(console?.detail).toContain('ReferenceError: nope');
  });

  it('names each check from the suite it pinned', () => {
    const labels = checkLabelsOf({
      checks: [
        { checkId: 'chk_console', label: 'No console errors' },
        { checkId: 'chk_overflow', label: 'No 390px overflow' },
      ],
    });
    const receipts = receiptsOf(run(), labels);
    expect(receipts.map((receipt) => receipt.label)).toEqual(['No console errors', 'No 390px overflow']);
  });

  it('falls back to the check id when no suite names it', () => {
    const receipts = receiptsOf(run(), checkLabelsOf(null));
    expect(receipts[0]?.label).toBe('chk_console');
  });

  it('yields no receipts for a variant with no run', () => {
    expect(receiptsOf(null, new Map())).toEqual([]);
  });
});

describe('the screenshot target is the revision the run measured', () => {
  it('picks the kept trial’s produced revision', () => {
    const target = screenshotTargetOf(
      [
        trial({ id: 'tri_aaaa1', outcome: { outcome: 'discard' } }),
        trial({
          id: 'tri_aaaa2',
          outcome: { outcome: 'keep', producedRevisionId: 'rev_kept1' },
          measuredAt: '2026-12-15T11:00:00.000Z',
        }),
      ],
      'var_aaaa1',
    );
    expect(target).toEqual({ revisionId: 'rev_kept1', trialId: 'tri_aaaa2' });
  });

  it('is null when the variant kept nothing, so no 404 is requested', () => {
    expect(screenshotTargetOf([trial()], 'var_aaaa1')).toBeNull();
  });

  it('finds the run of the latest trial', () => {
    const runs = [run({ id: 'run_oldd1' }), run({ id: 'run_new1' })];
    const found = runOf(
      [
        trial({ id: 'tri_oldd1', runId: 'run_oldd1', measuredAt: '2026-12-15T09:00:00.000Z' }),
        trial({ id: 'tri_new1', runId: 'run_new1', measuredAt: '2026-12-15T12:00:00.000Z' }),
      ],
      runs,
      'var_aaaa1',
    );
    expect(found?.id).toBe('run_new1');
  });
});
