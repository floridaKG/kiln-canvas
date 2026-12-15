import { useState } from 'react';
import type { AttentionReport, Card, CausalEdge, Revision, Sponsor } from '@kiln/protocol';
import { attributionOf, type AgentLabelMap } from '../canvas/attribution';
import {
  attentionRows,
  attentionSummary,
  visibleAttention,
  type AttentionAction,
  type AttentionRow,
} from '../canvas/attention';
import { useMountEffect } from '../lib/useMountEffect';
import { EmptyState, LoadingState } from './states';
import { cn } from '../lib/cn';

export interface AttentionInboxProps {
  /**
   * Reads the inbox from the authority. It takes no sponsor: the server scopes the
   * answer to the token's sponsor, so this component cannot ask for someone else's.
   */
  load(): Promise<AttentionReport>;
  /** The sponsor this tab is acting as, for the client-side scope check. */
  sponsorId: string | null;
  cards: readonly Card[];
  revisions: readonly Revision[];
  edges: readonly CausalEdge[];
  sponsors: readonly Sponsor[];
  agentLabels: AgentLabelMap;
  onAct(row: AttentionRow, action: AttentionAction): void;
}

const KIND_LABEL: Record<AttentionRow['kind'], string> = {
  'stale-card': 'stale card',
  'review-awaiting-verdict': 'review',
  'stale-proposal': 'stale proposal',
  'proposal-awaiting-human-decision': 'proposal',
};

/**
 * "Needs my attention": the sponsor's own inbox, every entry naming the object it
 * is about, the exact revision it is pinned to, and why it arrived. An entry whose
 * pin has been superseded is labelled as history — never as a live request.
 *
 * The read lives here rather than in the page because it is only meaningful once
 * the socket has said who this tab is: mounting with the session is what makes the
 * first read happen at the right moment.
 */
export function AttentionInbox({
  load,
  sponsorId,
  cards,
  revisions,
  edges,
  sponsors,
  agentLabels,
  onAct,
}: AttentionInboxProps) {
  const [state, setState] = useState<{
    report: AttentionReport | null;
    loading: boolean;
    error: string | null;
    busy: boolean;
  }>({ report: null, loading: true, error: null, busy: false });

  const refresh = () => {
    setState((current) => ({ ...current, loading: true, error: null }));
    void load()
      .then((report) => setState((current) => ({ ...current, report, loading: false })))
      .catch((error: unknown) =>
        setState((current) => ({
          ...current,
          loading: false,
          error: error instanceof Error ? error.message : 'could not read your attention list',
        })),
      );
  };

  // One read per mount. The page keys this component on the room's revision count,
  // so a revision landing remounts it and re-reads: a new revision is exactly what
  // turns a live pin into a superseded one.
  useMountEffect(() => {
    refresh();
  });

  const entries = visibleAttention(state.report, sponsorId);
  const rows = attentionRows(entries, cards, revisions, edges);
  const live = rows.filter((row) => !row.superseded && !row.unconfirmed);
  const settled = rows.filter((row) => row.superseded || row.unconfirmed);

  const act = (row: AttentionRow, action: AttentionAction) => {
    setState((current) => ({ ...current, busy: true }));
    onAct(row, action);
    setState((current) => ({ ...current, busy: false }));
  };

  return (
    <section
      className="pointer-events-auto rounded-xl border border-rule bg-[#fffdf8]/95 p-3.5 shadow-[0_10px_30px_rgb(27_35_48_/_0.08)] backdrop-blur"
      data-attention-inbox="true"
      aria-label="Needs my attention"
      aria-busy={state.loading}
    >
      <header className="flex items-baseline justify-between">
        <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-faint">
          Needs my attention
        </p>
        <button
          type="button"
          onClick={refresh}
          disabled={state.loading}
          title="Re-read the inbox from the authority"
          aria-label={state.loading ? 'Refreshing your attention list' : 'Refresh your attention list'}
          className="rounded px-1 font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint hover:text-ink disabled:opacity-40"
        >
          {state.loading ? '…' : 'refresh'}
        </button>
      </header>

      <p className="mt-0.5 text-[11px] text-ink-soft" data-attention-summary="true" aria-live="polite">
        {state.error !== null
          ? state.error
          : state.report === null && state.loading
            ? 'Reading your attention list…'
            : attentionSummary(rows)}
      </p>

      {state.report === null && state.loading && state.error === null ? (
        <LoadingState className="mt-2" label="Reading the inbox" rows={2} />
      ) : null}

      {rows.length === 0 && state.error === null && !state.loading ? (
        <EmptyState
          className="mt-2"
          title="Nothing is waiting on you."
          body="A brief edit marks its downstream cards stale, and that appears here for whoever owns them."
        />
      ) : null}

      {live.length > 0 ? (
        <ul className="mt-1.5 space-y-1" data-attention-live="true">
          {live.map((row) => (
            <li key={row.key}>
              <Entry
                row={row}
                sponsors={sponsors}
                agentLabels={agentLabels}
                busy={state.busy}
                onAct={act}
              />
            </li>
          ))}
        </ul>
      ) : null}

      {settled.length > 0 ? (
        <div className="mt-2 border-t border-rule-soft pt-1.5">
          <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
            Superseded · read only
          </p>
          <ul className="mt-1 space-y-1" data-attention-settled="true">
            {settled.map((row) => (
              <li key={row.key}>
                <Entry
                  row={row}
                  sponsors={sponsors}
                  agentLabels={agentLabels}
                  busy={state.busy}
                  onAct={act}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function Entry({
  row,
  sponsors,
  agentLabels,
  busy,
  onAct,
}: {
  row: AttentionRow;
  sponsors: readonly Sponsor[];
  agentLabels: AgentLabelMap;
  busy: boolean;
  onAct(row: AttentionRow, action: AttentionAction): void;
}) {
  const requestedBy =
    row.entry.kind === 'review-awaiting-verdict'
      ? attributionOf(row.entry.requestedBy, sponsors, agentLabels)
      : row.entry.kind === 'proposal-awaiting-human-decision'
        ? attributionOf(row.entry.author, sponsors, agentLabels)
        : null;

  return (
    <div
      className={cn(
        'rounded border px-1.5 py-1',
        row.superseded || row.unconfirmed
          ? 'border-rule-soft bg-paper-deep/60'
          : 'border-rule bg-white',
      )}
      data-attention-entry={row.kind}
      data-superseded={row.superseded ? 'true' : 'false'}
      data-unconfirmed={row.unconfirmed ? 'true' : 'false'}
    >
      <div className="flex items-baseline gap-1.5">
        <span
          className={cn(
            'rounded px-1 py-px font-mono text-[8px] uppercase tracking-[0.1em]',
            row.superseded
              ? 'bg-paper-deep text-ink-faint'
              : row.unconfirmed
                ? 'bg-warn-soft text-warn'
                : 'bg-accent-soft text-accent',
          )}
        >
          {row.superseded ? 'superseded' : row.unconfirmed ? 'unconfirmed' : KIND_LABEL[row.kind]}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-ink">
          {row.objectTitle}
        </span>
      </div>

      <p className="mt-0.5 text-[10.5px] leading-snug text-ink-soft">{row.reason}</p>

      {/* The binding, always: the exact revision this entry is about. */}
      <p className="mt-0.5 font-mono text-[9px] text-ink-faint" data-attention-revision={row.revisionId}>
        pinned to {row.revisionSeq === null ? row.revisionId : `rev ${row.revisionSeq}`}
        {row.superseded && row.headSeq !== null ? ` · head is rev ${row.headSeq}` : ''}
      </p>

      {requestedBy === null ? null : (
        <p className="mt-0.5 font-mono text-[8.5px] text-ink-faint">
          from{' '}
          {requestedBy.kind === 'agent'
            ? (requestedBy.agentLabel ?? 'an agent')
            : requestedBy.displayName}
        </p>
      )}

      <button
        type="button"
        onClick={() => onAct(row, row.action)}
        disabled={busy}
        title={
          row.superseded
            ? 'This pin was superseded; open the card to see what is current'
            : row.unconfirmed
              ? 'This tab has not received the pinned revision yet; open the card to read it'
              : row.action.label
        }
        className={cn(
          'mt-1 w-full rounded px-1.5 py-0.5 text-[10px] font-semibold',
          row.superseded || row.unconfirmed
            ? 'border border-rule bg-white text-ink-soft hover:border-ink-faint'
            : 'bg-ink text-paper hover:bg-slate-deep',
          busy ? 'opacity-50' : '',
        )}
        data-attention-action={row.action.kind}
      >
        {row.action.label}
      </button>
    </div>
  );
}
