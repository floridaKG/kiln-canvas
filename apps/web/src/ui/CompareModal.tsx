import { useRef, useState } from 'react';
import type { ActorIdentity, CompareResult, Sponsor, StaleBaseConflict } from '@kiln/protocol';
import {
  compareView,
  decisionControls,
  type CompareLine,
  type CompareSection,
  type CompareSide,
  type CompareView,
} from '../canvas/compare';
import { attributionOf } from '../canvas/attribution';
import type { AgentLabelMap } from '../canvas/attribution';
import type { PromotionGate, StaleSides } from '../canvas/promotion';
import { useDialogFocus } from '../lib/useDialogFocus';
import { EmptyState, LoadingState } from './states';
import { cn } from '../lib/cn';

export interface CompareModalProps {
  /** What the authority returned for this comparison, or null while it is read. */
  result: CompareResult | null;
  loading: boolean;
  error: string | null;
  /** Accept/Decline authority, from `promotionGate`. An agent never holds it. */
  gate: PromotionGate;
  sponsors: readonly Sponsor[];
  agentLabels: AgentLabelMap;
  busy: boolean;
  /** Set after a 409: the base moved, so the comparison was re-read. */
  stale: { conflict: StaleBaseConflict; sides: StaleSides } | null;
  onClose(): void;
  onDecide(kind: 'approve' | 'decline', rationale: string): void;
  onReload(): void;
}

function Line({ line }: { line: CompareLine }) {
  if (line.kind === 'added') {
    return (
      <li className="rounded bg-ok-soft px-2 py-1 text-[11px] leading-relaxed text-ok" data-line="added">
        <span className="font-mono text-[9px] uppercase tracking-[0.1em]">added</span> {line.label}
      </li>
    );
  }
  if (line.kind === 'removed') {
    return (
      <li className="rounded bg-danger-soft px-2 py-1 text-[11px] leading-relaxed text-danger" data-line="removed">
        <span className="font-mono text-[9px] uppercase tracking-[0.1em]">removed</span> {line.label}
      </li>
    );
  }
  return (
    <li className="rounded border border-rule-soft bg-white px-2 py-1" data-line={line.kind}>
      <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint">{line.label}</span>
      <div className="mt-0.5 grid grid-cols-2 gap-2">
        <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-danger-soft/60 p-1 font-mono text-[9.5px] leading-relaxed text-ink-soft">
          {line.before}
        </pre>
        <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-ok-soft/70 p-1 font-mono text-[9.5px] leading-relaxed text-ink-soft">
          {line.after}
        </pre>
      </div>
    </li>
  );
}

function Section({
  section,
  open,
  onToggle,
}: {
  section: CompareSection;
  open: boolean;
  onToggle(): void;
}) {
  return (
    <li
      className={cn('rounded-lg border px-2.5 py-2', section.changed ? 'border-rule bg-white' : 'border-rule-soft bg-[#fffdf8]')}
      data-section={section.id}
      data-changed={section.changed ? 'true' : 'false'}
      data-open={open ? 'true' : 'false'}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left transition-colors hover:text-ink active:opacity-80"
      >
        <span className="min-w-0 flex-1 text-[11.5px] font-semibold text-ink">{section.label}</span>
        <span
          className={cn(
            'rounded px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em]',
            section.changed ? 'bg-warn-soft text-warn' : 'bg-paper-deep text-ink-faint',
          )}
        >
          {section.changed ? 'changed' : 'unchanged'}
        </span>
        <span className="font-mono text-[9px] text-ink-faint">{open ? '−' : '+'}</span>
      </button>
      {open ? (
        section.lines.length === 0 ? (
          <p className="mt-1 text-[10.5px] text-ink-faint">
            {section.changed ? 'the server named this section but listed no lines' : 'identical on both sides'}
          </p>
        ) : (
          <ul className="mt-1.5 space-y-1">
            {section.lines.map((line, index) => (
              <Line key={`${line.kind}-${line.label}-${index}`} line={line} />
            ))}
          </ul>
        )
      ) : null}
    </li>
  );
}

function SideHeader({
  side,
  actor,
  sponsors,
  agentLabels,
}: {
  side: CompareSide;
  actor: ActorIdentity;
  sponsors: readonly Sponsor[];
  agentLabels: AgentLabelMap;
}) {
  const attribution = attributionOf(actor, sponsors, agentLabels);
  return (
    <div
      className="rounded-lg border border-rule bg-paper px-2.5 py-1.5"
      data-side={side.kind}
      data-revision={side.revisionId}
      data-proposal={side.proposalId ?? undefined}
    >
      <div className="flex items-baseline gap-1.5">
        <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
          {side.kind === 'proposal' ? 'proposal' : 'revision'}
        </span>
        <span className="font-mono text-[10px] tabular-nums text-ink-faint">
          {side.seq === null ? 'not landed' : `v${side.seq}`}
        </span>
        {side.status === null ? null : (
          <span className="rounded bg-warn-soft px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em] text-warn">
            {side.status}
          </span>
        )}
      </div>
      <p className="mt-0.5 truncate text-[11.5px] font-semibold text-ink">{side.title}</p>
      <p className="font-mono text-[9px] text-ink-faint">
        {attribution.kind === 'agent' ? (attribution.agentLabel ?? 'agent') : attribution.displayName} ·{' '}
        {new Date(side.at).toLocaleString()}
      </p>
    </div>
  );
}

/**
 * Two revisions of one card, or one open proposal against its base, side by side.
 * Every line is read off the typed `RevisionDiff` the authority sent: this view
 * never re-derives a diff, and a proposal is never labelled accepted.
 */
export function CompareModal({
  result,
  loading,
  error,
  gate,
  sponsors,
  agentLabels,
  busy,
  stale,
  onClose,
  onDecide,
  onReload,
}: CompareModalProps) {
  const [rationale, setRationale] = useState('');
  // Keyed by the comparison the modal is showing: a section's open state belongs to
  // that diff, so a refetch after a 409 opens on the sections that now changed
  // instead of keeping what the previous comparison had collapsed.
  const [openOverrides, setOpenOverrides] = useState<{
    readonly key: string;
    readonly bySection: Readonly<Record<string, boolean>>;
  }>({ key: '', bySection: {} });
  const view: CompareView | null = result === null ? null : compareView(result);
  const controls = decisionControls(gate);
  const isProposal = result !== null && 'proposal' in result;
  const viewKey =
    view === null ? '' : `${view.left.revisionId}:${view.right.revisionId}:${view.proposalId ?? ''}`;
  const overrides = openOverrides.key === viewKey ? openOverrides.bySection : {};
  // The server's entries decide the default: a changed section opens, an unchanged
  // one collapses, and a click overrides either for this comparison only.
  const isOpen = (section: CompareSection) => overrides[section.id] ?? section.changed;
  const toggle = (section: CompareSection) => {
    setOpenOverrides((state) => {
      const bySection = state.key === viewKey ? state.bySection : {};
      return { key: viewKey, bySection: { ...bySection, [section.id]: !isOpen(section) } };
    });
  };
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef, onClose);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel max-w-[860px]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="compare-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-rule-soft px-6 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">Compare</p>
            <h2 id="compare-title" className="mt-1 font-display text-[20px] font-semibold leading-tight">
              {view === null ? 'Reading the comparison…' : (view.right.title || view.left.title)}
            </h2>
            <p className="mt-1 text-[11px] text-ink-faint">
              {view === null
                ? 'The authority computes the diff; this view only renders it.'
                : `${view.changedCount} of ${view.sections.length} sections changed · ${view.type}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid size-8 place-items-center rounded-full border border-rule text-ink-faint transition-colors hover:border-ink-faint hover:text-ink"
          >
            ✕
          </button>
        </header>

        <div className="max-h-[58vh] overflow-y-auto px-6 py-4">
          {stale === null ? null : (
            <div
              className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-[11px] leading-relaxed text-warn"
              role="status"
              data-stale="true"
            >
              <p className="font-semibold">The card moved while you were deciding.</p>
              <p className="mt-0.5">{stale.conflict.message}</p>
              <p className="mt-1 font-mono text-[9.5px]">
                reviewed {stale.sides.baseRevisionId} · current {stale.sides.currentRevisionId}
              </p>
              <p className="mt-1">
                The comparison below is the one that is current now. Nothing was approved and nothing was
                retried.
              </p>
            </div>
          )}

          {controls.kind === 'reason' ? (
            <p
              className="mb-3 rounded-lg bg-paper-deep px-3 py-2 text-[11px] leading-relaxed text-ink-soft"
              data-decision-reason={controls.reason}
            >
              {controls.message}
            </p>
          ) : null}

          {error === null ? null : (
            <p className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-[11px] leading-relaxed text-danger">
              {error}
            </p>
          )}

          {loading ? (
            <LoadingState label="Reading the comparison from the room" rows={3} />
          ) : view === null ? (
            <EmptyState
              title="No comparison to show."
              body="Pick two revisions of one card, or open a proposal, and the room's typed diff appears here."
            />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <SideHeader
                  side={view.left}
                  actor={view.left.author}
                  sponsors={sponsors}
                  agentLabels={agentLabels}
                />
                <SideHeader
                  side={view.right}
                  actor={view.right.author}
                  sponsors={sponsors}
                  agentLabels={agentLabels}
                />
              </div>

              <ol className="mt-3 space-y-1.5">
                {view.sections.map((entry) => (
                  <Section
                    key={entry.id}
                    section={entry}
                    open={isOpen(entry)}
                    onToggle={() => toggle(entry)}
                  />
                ))}
              </ol>

              {view.sections.every((entry) => !entry.changed) ? (
                <p className="mt-2 text-[11px] text-ink-faint">
                  The server found no field-level change between these two sides.
                </p>
              ) : null}
            </>
          )}
        </div>

        <footer className="border-t border-rule-soft bg-[#fbf8f1] px-6 py-3">
          {controls.kind === 'actions' ? (
            <div className="space-y-2">
              <label className="block">
                <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
                  Rationale (recorded with the decision)
                </span>
                <input
                  value={rationale}
                  onChange={(event) => setRationale(event.target.value)}
                  placeholder="Why this is accepted or declined"
                  className="mt-1 w-full rounded-md border border-rule bg-white px-2.5 py-1.5 text-[11.5px] text-ink outline-none focus:border-ink"
                  data-compare-rationale="true"
                />
              </label>
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-[10px] text-ink-faint">
                  {isProposal ? 'deciding a proposal never lands a revision' : 'approved by a human, recorded as a decision'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onDecide('decline', rationale)}
                    disabled={busy || view === null || rationale.trim().length === 0}
                    className="rounded-lg border border-rule bg-white px-3.5 py-1.5 text-[11.5px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
                  >
                    Decline
                  </button>
                  <button
                    type="button"
                    onClick={() => onDecide('approve', rationale)}
                    disabled={busy || view === null || rationale.trim().length === 0}
                    className="rounded-lg bg-ink px-4 py-1.5 text-[11.5px] font-semibold text-paper hover:bg-slate-deep disabled:opacity-40"
                  >
                    {busy ? 'Recording…' : 'Accept'}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] leading-relaxed text-ink-soft" data-decision-blocked="true">
                No Accept or Decline is offered here: {controls.message}
              </span>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-rule bg-white px-3.5 py-1.5 text-[11.5px] font-semibold text-ink-soft hover:border-ink-faint"
              >
                Done
              </button>
            </div>
          )}
          {stale === null ? null : (
            <button
              type="button"
              onClick={onReload}
              className="mt-2 rounded-md border border-warn px-2 py-0.5 text-[10.5px] font-semibold text-warn transition-colors hover:bg-warn-soft active:bg-warn-soft"
            >
              Re-read the comparison
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
