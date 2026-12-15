import type { Branch, CheckRun, Revision, Trial, Variant } from '@kiln/protocol';

export interface RaceTrial {
  trial: Trial;
  variant: Variant;
  run: CheckRun;
}

export interface RaceBranch {
  branch: Branch;
  label: string;
  /** True for the branch the prototype card was forked from. */
  isFork: boolean;
}

export interface RaceState {
  loopId: string | null;
  branches: RaceBranch[];
  trials: RaceTrial[];
  error: string | null;
  busy: boolean;
}

export const EMPTY_RACE: RaceState = {
  loopId: null,
  branches: [],
  trials: [],
  error: null,
  busy: false,
};

/** Trial scores in measurement order — the sparkline series, never invented. */
export function scoreSeries(trials: readonly RaceTrial[]): number[] {
  return [...trials]
    .sort((a, b) => Date.parse(a.trial.measuredAt) - Date.parse(b.trial.measuredAt))
    .map((entry) => entry.trial.score);
}

export function bestTrial(trials: readonly RaceTrial[]): RaceTrial | null {
  return trials.reduce<RaceTrial | null>((best, entry) => {
    if (best === null) return entry;
    if (entry.trial.score > best.trial.score) return entry;
    if (entry.trial.score === best.trial.score && Date.parse(entry.trial.measuredAt) > Date.parse(best.trial.measuredAt)) {
      return entry;
    }
    return best;
  }, null);
}

export function keptRevisionIds(trials: readonly RaceTrial[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of trials) {
    if (entry.trial.outcome.outcome === 'keep') ids.add(entry.trial.outcome.producedRevisionId);
  }
  return ids;
}

export function scoreDelta(series: readonly number[]): number {
  if (series.length < 2) return 0;
  const first = series[0] ?? 0;
  const last = series[series.length - 1] ?? 0;
  return last - first;
}

/** Format a 0..1 score as a whole percentage; trials score passed/total checks. */
export function formatScore(score: number): string {
  return `${Math.round(score * 100)}%`;
}

export interface SparkPoint {
  x: number;
  y: number;
  score: number;
}

/**
 * Maps the score series into an SVG polyline in a `width` x `height` box. Scores
 * are 0..1 by contract, so the y-axis is fixed rather than auto-scaled: a flat
 * 50% run must not look like a perfect run.
 */
export function sparklinePoints(series: readonly number[], width: number, height: number, padding = 2): SparkPoint[] {
  if (series.length === 0) return [];
  const innerWidth = Math.max(1, width - padding * 2);
  const innerHeight = Math.max(1, height - padding * 2);
  const step = series.length === 1 ? 0 : innerWidth / (series.length - 1);
  return series.map((score, index) => ({
    x: padding + step * index,
    y: padding + innerHeight * (1 - Math.min(1, Math.max(0, score))),
    score,
  }));
}

export function sparklinePath(points: readonly SparkPoint[]): string {
  if (points.length === 0) return '';
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ');
}

/** Trials per branch, newest last, for the tree rows. */
export function trialsByBranch(trials: readonly RaceTrial[]): Map<string, RaceTrial[]> {
  const grouped = new Map<string, RaceTrial[]>();
  for (const entry of [...trials].sort((a, b) => Date.parse(a.trial.measuredAt) - Date.parse(b.trial.measuredAt))) {
    const key = entry.variant.branchId;
    const existing = grouped.get(key) ?? [];
    existing.push(entry);
    grouped.set(key, existing);
  }
  return grouped;
}

/** The revision a cherry-pick would take from a branch: its best kept trial. */
export function winnerOf(trials: readonly RaceTrial[]): RaceTrial | null {
  const kept = trials.filter((entry) => entry.trial.outcome.outcome === 'keep');
  return bestTrial(kept.length > 0 ? kept : trials);
}

export function revisionFor(winner: RaceTrial | null, revisions: readonly Revision[]): Revision | null {
  if (winner === null) return null;
  if (winner.trial.outcome.outcome !== 'keep') return null;
  const produced = winner.trial.outcome.producedRevisionId;
  return revisions.find((revision) => revision.revisionId === produced) ?? null;
}
