import type { CheckRun, Trial } from '@kiln/protocol';

/**
 * The score frontier, exactly as `GET /rooms/:id/loops/:loopId/frontier` returns
 * it. Every number here is the server's: `score` is what the trial measured,
 * `frontierScore` is the running best the server computed in the loop's own
 * direction, and `trialSeq` is measurement order.
 *
 * The chart plots these values and never re-derives one. A client that recomputed
 * a score could disagree with the ledger, and the ledger is the evidence.
 */
export interface FrontierPoint {
  variantId: string;
  parentVariantId: string | null;
  label: string;
  trialSeq: number;
  trialId: string;
  score: number;
  scoreDelta: number | null;
  frontierScore: number;
  state: 'kept' | 'discarded' | 'pending';
}

export interface LoopFrontier {
  loopId: string;
  objectId: string;
  direction: 'maximize' | 'minimize';
  metricName: string;
  bestScore: number | null;
  bestVariantId: string | null;
  points: FrontierPoint[];
}

export interface FrontierPlotPoint extends FrontierPoint {
  /** x from the server's trialSeq. */
  x: number;
  /** y of this point's own measured score. */
  y: number;
  /** y of the server's running best at this point. */
  frontierY: number;
  /** The parent's label, for the hover line; null for a root variant. */
  parentLabel: string | null;
}

export interface FrontierPlot {
  width: number;
  height: number;
  points: FrontierPlotPoint[];
  /** The climbing line: the server's running best, point for point. */
  frontierPath: string;
  /** The best point, chosen by the loop's own direction. */
  best: FrontierPoint | null;
}

const PAD = 6;

/** Chart domain over the scores the server sent; nothing is invented. */
function domainOf(points: readonly FrontierPoint[]): { lo: number; hi: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const point of points) {
    // A running best can sit outside its own point's score, so both are in play.
    for (const value of [point.score, point.frontierScore]) {
      if (value < lo) lo = value;
      if (value > hi) hi = value;
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: 0, hi: 1 };
  if (lo === hi) return { lo: lo - 0.5, hi: hi + 0.5 };
  return { lo, hi };
}

/**
 * Projects the server's frontier into a chart box. The only arithmetic is the
 * linear scale from the server's own domain to pixels. Points are plotted in the
 * order the server sent them, no score is recomputed, and the best point is the
 * one the server named — a client-chosen "best" could contradict the ledger.
 */
export function plotFrontier(frontier: LoopFrontier, width: number, height: number): FrontierPlot {
  const points = frontier.points;
  if (points.length === 0) return { width, height, points: [], frontierPath: '', best: null };

  const { lo, hi } = domainOf(points);
  const span = hi - lo;
  const innerWidth = Math.max(1, width - PAD * 2);
  const innerHeight = Math.max(1, height - PAD * 2);
  const first = points[0]?.trialSeq ?? 1;
  const last = points[points.length - 1]?.trialSeq ?? first;
  const seqSpan = Math.max(1, last - first);
  const xOf = (seq: number): number =>
    points.length === 1 ? PAD + innerWidth / 2 : PAD + ((seq - first) / seqSpan) * innerWidth;
  // Screen y grows downward, so a higher score must sit higher.
  const yOf = (score: number): number => PAD + innerHeight - ((score - lo) / span) * innerHeight;

  const labels = new Map(points.map((point) => [point.variantId, point.label]));
  const plotted: FrontierPlotPoint[] = points.map((point) => ({
    ...point,
    x: xOf(point.trialSeq),
    y: yOf(point.score),
    frontierY: yOf(point.frontierScore),
    parentLabel:
      point.parentVariantId === null ? null : (labels.get(point.parentVariantId) ?? point.parentVariantId),
  }));

  const frontierPath = plotted
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.frontierY.toFixed(2)}`)
    .join(' ');

  // The server names its best variant; read that rather than choosing one here.
  const best =
    frontier.bestVariantId === null
      ? null
      : (points.find((point) => point.variantId === frontier.bestVariantId) ?? null);

  return { width, height, points: plotted, frontierPath, best };
}

/**
 * The kept revision a variant was measured at, so the panel asks for the shot of
 * the revision the run actually evaluated. A discarded trial produced no revision,
 * and asking for its screenshot would be a request the server answers 404 by design.
 */
export function screenshotTargetOf(
  trials: readonly Trial[],
  variantId: string,
): { revisionId: string; trialId: string } | null {
  let chosen: { revisionId: string; trialId: string; measuredAt: number } | null = null;
  for (const trial of trials) {
    if (trial.variantId !== variantId) continue;
    if (trial.outcome.outcome !== 'keep') continue;
    const measuredAt = Date.parse(trial.measuredAt);
    if (chosen === null || measuredAt > chosen.measuredAt) {
      chosen = { revisionId: trial.outcome.producedRevisionId, trialId: trial.id, measuredAt };
    }
  }
  return chosen === null ? null : { revisionId: chosen.revisionId, trialId: chosen.trialId };
}

/** The run a variant's latest trial measured, from the runs this tab received. */
export function runOf(
  trials: readonly Trial[],
  runs: readonly CheckRun[],
  variantId: string,
): CheckRun | null {
  const latest = trials
    .filter((trial) => trial.variantId === variantId)
    .reduce<Trial | null>(
      (chosen, trial) =>
        chosen === null || Date.parse(trial.measuredAt) > Date.parse(chosen.measuredAt) ? trial : chosen,
      null,
    );
  if (latest === null) return null;
  return runs.find((run) => run.id === latest.runId) ?? null;
}

export interface CheckReceipt {
  checkId: string;
  /** The check's human label, from the suite the run pinned. */
  label: string;
  status: 'passed' | 'failed' | 'skipped' | 'errored';
  /** The captured text. For a failed check this is the console error itself. */
  detail: string | null;
  durationMs: number;
}

/**
 * Named functional receipts for one run. The label comes from the suite the run
 * pinned; with no suite the check id stands in, because inventing a friendly name
 * for a check nobody defined would be worse than the id.
 */
export function receiptsOf(run: CheckRun | null, labels: ReadonlyMap<string, string>): CheckReceipt[] {
  if (run === null) return [];
  return run.results.map((result) => ({
    checkId: result.checkId,
    label: labels.get(result.checkId) ?? result.checkId,
    status: result.status,
    detail: result.detail ?? null,
    durationMs: result.durationMs,
  }));
}

/** Check ids to labels, from a suite's own pinned check bar. */
export function checkLabelsOf(
  suite: { checks: readonly { checkId: string; label: string }[] } | null,
): Map<string, string> {
  const labels = new Map<string, string>();
  if (suite === null) return labels;
  for (const check of suite.checks) labels.set(check.checkId, check.label);
  return labels;
}
