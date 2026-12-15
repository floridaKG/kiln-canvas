import { describe, expect, it } from 'vitest';
import {
  BranchId,
  CheckRun,
  LoopId,
  ObjectId,
  RevisionId,
  RoomId,
  RunId,
  SuiteId,
  TrialId,
  VariantId,
} from '@kiln/protocol';
import {
  bestTrial,
  formatScore,
  keptRevisionIds,
  revisionFor,
  scoreDelta,
  scoreSeries,
  sparklinePath,
  sparklinePoints,
  trialsByBranch,
  winnerOf,
  type RaceTrial,
} from './race';

const base = Date.parse('2026-02-01T10:00:00.000Z');

function trialAt(score: number, offsetSeconds: number, branchId: string, keep = true): RaceTrial {
  const measuredAt = new Date(base + offsetSeconds * 1000).toISOString();
  return {
    trial: {
      id: TrialId.parse(`tri_${String(offsetSeconds).padStart(5, '0')}`),
      loopId: LoopId.parse('lop_00001'),
      variantId: VariantId.parse(`var_${String(offsetSeconds).padStart(5, '0')}`),
      runId: RunId.parse(`run_${String(offsetSeconds).padStart(5, '0')}`),
      score,
      scoreDelta: null,
      outcome: keep
        ? { outcome: 'keep', producedRevisionId: RevisionId.parse(`rev_${String(offsetSeconds).padStart(5, '0')}`) }
        : { outcome: 'discard' },
      measuredAt,
    },
    variant: {
      id: VariantId.parse(`var_${String(offsetSeconds).padStart(5, '0')}`),
      loopId: LoopId.parse('lop_00001'),
      branchId: BranchId.parse(branchId),
      label: `variant ${offsetSeconds}`,
      params: { cardWidth: 360 + offsetSeconds },
      revisionId: RevisionId.parse('rev_00000'),
      parentVariantId: null,
      direction: { label: `direction ${offsetSeconds}`, rationale: null },
      createdAt: measuredAt,
    },
    run: CheckRun.parse({
      id: RunId.parse(`run_${String(offsetSeconds).padStart(5, '0')}`),
      suiteId: SuiteId.parse('sut_00001'),
      roomId: RoomId.parse('room_00001'),
      objectId: ObjectId.parse('obj_00001'),
      revisionId: RevisionId.parse('rev_00000'),
      status: 'passed',
      results: [],
      startedAt: measuredAt,
      finishedAt: measuredAt,
    }),
  };
}

describe('scoreSeries', () => {
  it('orders scores by measurement time, not insertion order', () => {
    const trials = [trialAt(0.5, 30, 'brn_00001'), trialAt(1, 0, 'brn_00001'), trialAt(0.75, 15, 'brn_00001')];
    expect(scoreSeries(trials)).toEqual([1, 0.75, 0.5]);
  });

  it('is empty when nothing has been measured', () => {
    expect(scoreSeries([])).toEqual([]);
  });
});

describe('bestTrial', () => {
  it('picks the highest score and breaks ties by recency', () => {
    const older = trialAt(0.8, 0, 'brn_00001');
    const newer = trialAt(0.8, 10, 'brn_00002');
    const worse = trialAt(0.4, 20, 'brn_00002');
    expect(bestTrial([older, newer, worse])).toBe(newer);
  });

  it('returns null with no trials, so the UI can say "no trial yet"', () => {
    expect(bestTrial([])).toBeNull();
  });
});

describe('winnerOf', () => {
  it('prefers a kept trial over a higher-scoring discarded one', () => {
    const discarded = trialAt(1, 0, 'brn_00001', false);
    const kept = trialAt(0.5, 10, 'brn_00001', true);
    expect(winnerOf([discarded, kept])).toBe(kept);
  });

  it('falls back to the best trial when nothing was kept', () => {
    const discarded = trialAt(0.5, 0, 'brn_00001', false);
    expect(winnerOf([discarded])).toBe(discarded);
  });
});

describe('keptRevisionIds', () => {
  it('collects only revisions the server actually landed', () => {
    const ids = keptRevisionIds([trialAt(0.5, 1, 'brn_00001', true), trialAt(0.5, 2, 'brn_00001', false)]);
    expect([...ids]).toEqual(['rev_00001']);
  });
});

describe('revisionFor', () => {
  it('returns null for a discarded trial even if it scored well', () => {
    expect(revisionFor(trialAt(1, 0, 'brn_00001', false), [])).toBeNull();
  });

  it('finds the produced revision', () => {
    const winner = trialAt(1, 5, 'brn_00001');
    const revision = { revisionId: RevisionId.parse('rev_00005') } as never;
    expect(revisionFor(winner, [revision])).toBe(revision);
  });
});

describe('scoreDelta', () => {
  it('reports the change from first to last measurement', () => {
    expect(scoreDelta([0.5, 0.75, 1])).toBeCloseTo(0.5);
    expect(scoreDelta([0.8])).toBe(0);
  });
});

describe('sparklinePoints', () => {
  it('uses a fixed 0..1 axis, so a flat 50% run sits mid-height', () => {
    const points = sparklinePoints([0.5, 0.5], 100, 20, 0);
    expect(points.map((point) => point.y)).toEqual([10, 10]);
    expect(points.map((point) => point.x)).toEqual([0, 100]);
  });

  it('puts a perfect score at the top and zero at the bottom', () => {
    const [top, bottom] = sparklinePoints([1, 0], 100, 20, 0);
    expect(top?.y).toBe(0);
    expect(bottom?.y).toBe(20);
  });

  it('centres a single point without dividing by zero', () => {
    const [only] = sparklinePoints([1], 100, 20, 0);
    expect(only).toEqual({ x: 0, y: 0, score: 1 });
  });

  it('clamps out-of-range scores instead of drawing outside the box', () => {
    const [above, below] = sparklinePoints([2, -1], 100, 20, 0);
    expect(above?.y).toBe(0);
    expect(below?.y).toBe(20);
  });
});

describe('sparklinePath', () => {
  it('builds a moveto then lineto path', () => {
    const path = sparklinePath(sparklinePoints([0, 1], 10, 10, 0));
    expect(path.startsWith('M')).toBe(true);
    expect(path).toContain('L');
  });

  it('is empty for an empty series', () => {
    expect(sparklinePath([])).toBe('');
  });
});

describe('trialsByBranch', () => {
  it('groups by branch, oldest first inside each branch', () => {
    const grouped = trialsByBranch([
      trialAt(0.5, 20, 'brn_00002'),
      trialAt(0.25, 0, 'brn_00001'),
      trialAt(1, 10, 'brn_00001'),
    ]);
    expect([...grouped.keys()]).toEqual(['brn_00001', 'brn_00002']);
    expect(grouped.get('brn_00001')?.map((entry) => entry.trial.score)).toEqual([0.25, 1]);
  });
});

describe('formatScore', () => {
  it('renders a real ratio as a whole percentage', () => {
    expect(formatScore(0.75)).toBe('75%');
    expect(formatScore(1)).toBe('100%');
  });
});
