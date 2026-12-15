import { useState } from 'react';
import { formatScore } from './race';
import { plotFrontier, type FrontierPlot, type LoopFrontier } from './frontier';
import { cn } from '../lib/cn';

const WIDTH = 420;
const HEIGHT = 132;

const MARK_STYLE: Record<'kept' | 'discarded' | 'pending', string> = {
  kept: 'fill-ok',
  discarded: 'fill-warn',
  pending: 'fill-ink-faint',
};

/**
 * The score frontier: score against trial order, plotted straight from the
 * authority's frontier endpoint.
 *
 * The climbing line is the server's own `frontierScore` at each point, and the
 * markers are the server's `state`. Nothing here recomputes a score or re-derives
 * the best: a chart that disagreed with the ledger would be worse than no chart.
 */
export function FrontierChart({ frontier }: { frontier: LoopFrontier }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const plot: FrontierPlot = plotFrontier(frontier, WIDTH, HEIGHT);

  if (plot.points.length === 0) {
    return (
      <p className="text-[10.5px] leading-relaxed text-ink-faint">
        No measured trial yet, so there is no frontier to plot.
      </p>
    );
  }

  const active = plot.points.find((point) => point.variantId === hovered) ?? null;

  return (
    <figure className="m-0" aria-label="Score frontier">
      <svg
        // The panel that hosts this is narrow, so the drawing scales to its box
        // rather than overflowing it: the viewBox carries the coordinates.
        width="100%"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`${frontier.metricName} frontier over ${plot.points.length} trials, ${frontier.direction}`}
        className="block h-auto overflow-visible"
      >
        {/* The running best, as the server computed it point by point. */}
        <path
          data-frontier-path
          d={plot.frontierPath}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth={1.8}
          strokeLinejoin="round"
        />
        {plot.points.map((point) => {
          const isActive = point.variantId === hovered;
          return (
            <g
              key={point.variantId}
              data-frontier-point={point.variantId}
              data-state={point.state}
              data-score={point.score}
              onMouseEnter={() => setHovered(point.variantId)}
              onMouseLeave={() => setHovered(null)}
              className="cursor-default"
            >
              {/* The point's own measured score; the line above is the running best. */}
              <circle
                cx={point.x}
                cy={point.y}
                r={isActive ? 4 : 2.6}
                className={MARK_STYLE[point.state]}
                stroke={isActive ? 'var(--color-ink)' : 'none'}
                strokeWidth={1}
              />
              <title>
                {`${point.label} · trial ${point.trialSeq} · ${formatScore(point.score)} · ${point.state}`}
              </title>
            </g>
          );
        })}
      </svg>

      <figcaption className="mt-1 space-y-0.5">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-ink-faint">
            {frontier.metricName} · {frontier.direction}
          </span>
          <span className="ml-auto font-mono text-[9.5px] tabular-nums text-ink-soft">
            {plot.best === null ? '—' : `best ${formatScore(plot.best.score)}`}
          </span>
        </div>
        {active === null ? (
          <p className="text-[10px] text-ink-faint">
            Hover a point for its parent link. Line = the room’s running best; dots = each trial’s score.
          </p>
        ) : (
          <p
            data-frontier-hover={active.variantId}
            className="text-[10.5px] leading-relaxed text-ink-soft"
          >
            <span className="font-semibold text-ink">{active.label}</span>
            {` · trial ${active.trialSeq} · ${formatScore(active.score)}`}
            {active.scoreDelta === null
              ? ''
              : ` · ${active.scoreDelta >= 0 ? '+' : ''}${formatScore(active.scoreDelta)} vs parent`}
            {` · ${active.state}`}
            {' · '}
            {active.parentVariantId === null ? (
              <span className="text-ink-faint">root (no parent)</span>
            ) : (
              <span>
                child of{' '}
                <span data-frontier-parent={active.parentVariantId} className="font-semibold text-ink">
                  {active.parentLabel ?? active.parentVariantId}
                </span>
              </span>
            )}
          </p>
        )}
        <div className="flex items-center gap-2.5 pt-0.5">
          {(
            [
              ['kept', 'kept'],
              ['discarded', 'discarded'],
              ['pending', 'pending'],
            ] as const
          ).map(([state, text]) => (
            <span key={state} className="flex items-center gap-1 font-mono text-[9px] text-ink-faint">
              <svg width={7} height={7} aria-hidden="true">
                <circle cx={3.5} cy={3.5} r={3} className={MARK_STYLE[state]} />
              </svg>
              {text}
            </span>
          ))}
          <span className="ml-auto font-mono text-[9px] text-ink-faint">{plot.points.length} points</span>
        </div>
      </figcaption>
    </figure>
  );
}

/** The frontier's own summary line, for a panel header. */
export function frontierSummary(frontier: LoopFrontier | null): string {
  if (frontier === null) return 'no frontier read';
  const kept = frontier.points.filter((point) => point.state === 'kept').length;
  const discarded = frontier.points.filter((point) => point.state === 'discarded').length;
  return `${kept} kept · ${discarded} discarded`;
}

/** Legend swatch class for a state, exported so a header can reuse it. */
export function stateSwatch(state: 'kept' | 'discarded' | 'pending'): string {
  return cn(MARK_STYLE[state]);
}
