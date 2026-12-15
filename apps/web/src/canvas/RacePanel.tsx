import { useState } from 'react';
import type { Card, Revision } from '@kiln/protocol';
import {
  bestTrial,
  formatScore,
  scoreDelta,
  scoreSeries,
  sparklinePath,
  sparklinePoints,
  trialsByBranch,
  type RaceTrial,
} from './race';
import { depthOf, formatDelta, type VariantNodeView, type VariantTree } from './variantTree';
import { receiptsOf, runOf, screenshotTargetOf, type CheckReceipt, type LoopFrontier } from './frontier';
import { FrontierChart, frontierSummary } from './FrontierChart';
import { VariantEvidence } from './VariantEvidence';
import type { ShotRequest } from './shotState';
import { EmptyState } from '../ui/states';
import { cn } from '../lib/cn';

const SPARK_WIDTH = 120;
const SPARK_HEIGHT = 26;

function Sparkline({ series, label }: { series: readonly number[]; label: string }) {
  if (series.length === 0) {
    return (
      <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-ink-faint">no trial yet</span>
    );
  }
  const points = sparklinePoints(series, SPARK_WIDTH, SPARK_HEIGHT);
  const last = points[points.length - 1];
  return (
    <svg
      width={SPARK_WIDTH}
      height={SPARK_HEIGHT}
      viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
      role="img"
      aria-label={`${label}: ${series.map(formatScore).join(', ')}`}
      className="overflow-visible"
    >
      {/* 100% and 0% guides, so a flat run is readable as flat. */}
      <line x1={0} y1={2} x2={SPARK_WIDTH} y2={2} stroke="var(--color-rule)" strokeDasharray="2 3" />
      <line x1={0} y1={SPARK_HEIGHT - 2} x2={SPARK_WIDTH} y2={SPARK_HEIGHT - 2} stroke="var(--color-rule)" strokeDasharray="2 3" />
      <path d={sparklinePath(points)} fill="none" stroke="var(--color-accent)" strokeWidth={1.6} strokeLinecap="round" />
      {last === undefined ? null : <circle cx={last.x} cy={last.y} r={2.2} fill="var(--color-accent)" />}
    </svg>
  );
}

export interface RacePanelProps {
  /** The prototype card being raced. */
  card: Card;
  /** Trials the server recorded for this card's loop. */
  trials: readonly RaceTrial[];
  /**
   * The card's variant tree, projected from the snapshot's loop/variant/trial rows.
   * When present it is what the panel lists, so a reconnect shows the same tree as
   * the live events did; `trials` stays the fallback for a local hub with no loop.
   */
  tree?: VariantTree | null;
  /** Branch names, so rows read as variants rather than ids. */
  branchLabels: ReadonlyMap<string, string>;
  busy: boolean;
  error: string | null;
  onFork(): void;
  onSynthesize(winner: RaceTrial): void;
  onAccept(): void;
  /** Set once a merge row exists and the human can accept it. */
  pendingMerge: { id: string; winnerLabel: string } | null;
  targetRevision: Revision | null;
  /**
   * The loop's frontier, read from the authority when the panel opens. The chart
   * plots these points as sent; nothing here re-derives a score.
   */
  frontier?: LoopFrontier | null;
  frontierError?: string | null;
  /**
   * Loads a measured revision's screenshot through the authenticated route. Null
   * when this tab has no run to point at, which the panel reports honestly.
   */
  loadShot?: ((objectId: string, revisionId: string, viewport: 'desktop' | 'mobile') => Promise<Blob | null>) | null;
  /** Check id -> label, from the loop's pinned suite. */
  checkLabels?: ReadonlyMap<string, string>;
  /** Every run this tab has received, so a variant's receipts can be named. */
  runs?: readonly import('@kiln/protocol').CheckRun[];
}

const STATE_STYLE: Record<VariantNodeView['state'], string> = {
  kept: 'bg-ok-soft text-ok',
  discarded: 'bg-warn-soft text-warn',
  pending: 'bg-paper-deep text-ink-faint',
};

/** One variant row: its own trials on a fixed 0..1 axis, and the delta it recorded. */
function VariantRow({ node, depth }: { node: VariantNodeView; depth: number }) {
  const series = node.trials.map((trial) => trial.score);
  return (
    <li
      className="flex items-center gap-2 rounded-md border border-rule-soft bg-white px-2 py-1"
      style={{ marginLeft: depth * 12 }}
      data-variant={node.variant.id}
      data-state={node.state}
    >
      <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-ink-soft" title={node.variant.label}>
        {depth > 0 ? '↳ ' : ''}
        {node.variant.label}
      </span>
      <Sparkline series={series} label={`${node.variant.label} score`} />
      <span className="font-mono text-[10px] tabular-nums text-ink">
        {node.bestScore === null ? '—' : formatScore(node.bestScore)}
      </span>
      <span className="font-mono text-[9.5px] tabular-nums text-ink-faint" title="delta of the latest trial">
        {formatDelta(node.latestDelta)}
      </span>
      <span
        className={cn(
          'rounded px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em]',
          STATE_STYLE[node.state],
        )}
      >
        {node.state}
      </span>
      {node.stale ? (
        <span
          className="rounded bg-danger-soft px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em] text-danger"
          title="the card head has moved past what this variant was measured on"
        >
          stale
        </span>
      ) : null}
    </li>
  );
}

export function RacePanel({
  card,
  trials,
  tree = null,
  branchLabels,
  busy,
  error,
  onFork,
  onSynthesize,
  onAccept,
  pendingMerge,
  targetRevision,
  frontier = null,
  frontierError = null,
  loadShot = null,
  checkLabels = new Map<string, string>(),
  runs = [],
}: RacePanelProps) {
  const [open, setOpen] = useState(false);
  // The snapshot-projected tree is the durable view; the local race state only has
  // trials this tab measured, so it is the fallback for a room with no loop row.
  const treeTrials = tree === null ? [] : tree.trials;
  const series = tree === null ? scoreSeries(trials) : treeTrials.map((trial) => trial.score);
  const winner = bestTrial(trials);
  const grouped = trialsByBranch(trials);
  const delta = scoreDelta(series);
  const treeNodes = tree === null ? [] : tree.nodes;

  // Which variant's evidence to show: the one the authority named best, falling
  // back to the first kept node. The choice is a lookup, never a re-scoring.
  const keptNode =
    tree === null
      ? null
      : (frontier?.bestVariantId === null || frontier?.bestVariantId === undefined
          ? (tree.nodes.find((node) => node.state === 'kept') ?? null)
          : (tree.nodes.find((node) => node.variant.id === frontier.bestVariantId) ?? null)) ??
        tree.nodes.find((node) => node.state === 'kept') ??
        null;
  // The shot is stored against the revision the run measured, so the run is the
  // source; a variant with no run in this tab has no shot to point at.
  const keptRun = keptNode === null ? null : runOf(keptNode.trials, runs, keptNode.variant.id);
  const shotRevisionId =
    keptRun?.revisionId ??
    (keptNode === null ? null : (screenshotTargetOf(keptNode.trials, keptNode.variant.id)?.revisionId ?? null));
  const keptReceipts: CheckReceipt[] = receiptsOf(keptRun, checkLabels);
  const shot: ShotRequest | null =
    loadShot === null || shotRevisionId === null
      ? null
      : { viewport: 'desktop', load: (viewport) => loadShot(card.id, shotRevisionId, viewport) };

  return (
    <section className="border-t border-rule bg-[#fbf8f1]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-paper active:bg-paper-deep"
        aria-expanded={open}
      >
        <span className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">Variants</span>
        <Sparkline series={series} label="Trial score" />
        <span className="font-mono text-[10px] tabular-nums text-ink-soft">
          {series.length === 0 ? '—' : `${series.length} trials`}
        </span>
        {series.length >= 2 ? (
          <span className={cn('font-mono text-[10px] tabular-nums', delta > 0 ? 'text-ok' : delta < 0 ? 'text-danger' : 'text-ink-faint')}>
            {delta > 0 ? '+' : ''}
            {Math.round(delta * 100)}pt
          </span>
        ) : null}
        <span className="ml-auto font-mono text-[9.5px] text-ink-faint">{open ? 'hide' : 'open'}</span>
      </button>

      {open ? (
        <div className="px-3 pb-2.5">
          {tree !== null && treeNodes.length > 0 ? (
            <ul className="mb-2 space-y-1" aria-label="Variant tree">
              {treeNodes.map((node) => (
                <VariantRow key={node.variant.id} node={node} depth={depthOf(tree, node)} />
              ))}
            </ul>
          ) : trials.length === 0 ? (
            <EmptyState
              className="mb-2"
              title="No trial has been measured for this card."
              body="Forking creates a sibling prototype and races parameter sets through the room's own check suite."
            />
          ) : (
            <ul className="mb-2 space-y-1">
              {[...grouped.entries()].map(([branchId, entries]) => {
                const best = bestTrial(entries);
                const branchSeries = scoreSeries(entries);
                return (
                  <li key={branchId} className="flex items-center gap-2 rounded-md border border-rule-soft bg-white px-2 py-1">
                    <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-ink-soft">
                      {branchLabels.get(branchId) ?? branchId}
                    </span>
                    <Sparkline series={branchSeries} label={`${branchLabels.get(branchId) ?? branchId} score`} />
                    <span className="font-mono text-[10px] tabular-nums text-ink">
                      {best === null ? '—' : formatScore(best.trial.score)}
                    </span>
                    <span
                      className={cn(
                        'rounded px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em]',
                        best?.trial.outcome.outcome === 'keep'
                          ? 'bg-ok-soft text-ok'
                          : 'bg-warn-soft text-warn',
                      )}
                    >
                      {best === null ? 'n/a' : best.trial.outcome.outcome === 'keep' ? 'keep' : 'discard'}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          {keptNode === null ? null : (
            <div className="mb-2">
              <VariantEvidence
                label={keptNode.variant.label}
                kept={keptNode.state === 'kept'}
                shot={shot}
                shotKey={shotRevisionId ?? ''}
                receipts={keptReceipts}
                receiptsNote={
                  keptRun === null
                    ? 'This tab has not received the run that measured this variant, so its receipts are not shown.'
                    : 'The run recorded no check results.'
                }
              />
            </div>
          )}

          {frontier === null ? (
            frontierError === null ? null : (
              <p className="mb-2 rounded-md bg-danger-soft px-2 py-1 text-[10.5px] leading-relaxed text-danger">
                {frontierError}
              </p>
            )
          ) : (
            <div className="mb-2 rounded-lg border border-rule-soft bg-white px-2.5 py-2">
              <div className="mb-1 flex items-baseline gap-2">
                <h4 className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
                  Score frontier
                </h4>
                <span className="ml-auto font-mono text-[9px] text-ink-faint">
                  {frontierSummary(frontier)}
                </span>
              </div>
              <FrontierChart frontier={frontier} />
            </div>
          )}

          {winner !== null && winner.trial.outcome.outcome === 'keep' ? (
            <p className="mb-2 text-[10.5px] leading-relaxed text-ink-faint">
              Best measured: <span className="font-semibold text-ink-soft">{winner.variant.label}</span> at{' '}
              {formatScore(winner.trial.score)} — the server kept revision{' '}
              <span className="font-mono">{winner.trial.outcome.producedRevisionId}</span>.
            </p>
          ) : null}

          {error !== null ? (
            <p className="mb-2 rounded-md bg-danger-soft px-2 py-1 text-[10.5px] leading-relaxed text-danger">{error}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onFork}
              disabled={busy}
              className="rounded-md border border-ink bg-ink px-2.5 py-1 text-[10.5px] font-semibold text-paper transition-colors hover:bg-slate-deep active:bg-ink disabled:opacity-40"
            >
              {busy ? 'Racing…' : trials.length === 0 ? 'Fork & race variants' : 'Race again'}
            </button>
            {winner !== null && winner.trial.outcome.outcome === 'keep' ? (
              <button
                type="button"
                onClick={() => onSynthesize(winner)}
                disabled={busy || targetRevision === null}
                className="rounded-md border border-accent bg-accent-soft px-2.5 py-1 text-[10.5px] font-semibold text-accent transition-colors hover:bg-accent/10 active:bg-accent-soft disabled:opacity-40"
              >
                Synthesize cherry-pick
              </button>
            ) : null}
            {pendingMerge === null ? null : (
              <button
                type="button"
                onClick={onAccept}
                disabled={busy}
                className="rounded-md border border-ok bg-ok-soft px-2.5 py-1 text-[10.5px] font-semibold text-ok transition-colors hover:bg-ok/10 active:bg-ok-soft disabled:opacity-40"
                title="Only a human can accept a cherry-pick"
              >
                Accept “{pendingMerge.winnerLabel}” into this card
              </button>
            )}
          </div>
          <p className="mt-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint">
            {card.type} · {trials.length} measured trial{trials.length === 1 ? '' : 's'} · scores from real check runs
          </p>
        </div>
      ) : null}
    </section>
  );
}
