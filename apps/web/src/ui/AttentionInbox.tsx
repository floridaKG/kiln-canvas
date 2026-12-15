import { useState } from 'react';
import type { ActorIdentity, AttentionReport, Card, CausalEdge, Revision, Sponsor } from '@kiln/protocol';
import { attributionOf, type AgentLabelMap } from '../canvas/attribution';
import {
  attentionRows,
  attentionSummary,
  visibleAttention,
  type AttentionAction,
  type AttentionRow,
} from '../canvas/attention';
import { useMountEffect } from '../lib/useMountEffect';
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

/**
 * Labels for the entry kinds this build knows. Keyed by string rather than by the
 * protocol union: the union grows additively (a newer room reports kinds this build
 * has never heard of), and an exhaustive record here would fail to compile against
 * the newer protocol instead of simply labelling the kind it does not know.
 */
const KIND_LABELS: Readonly<Record<string, string>> = {
  'stale-card': 'stale card',
  'stale-proposal': 'stale proposal',
  'review-awaiting-verdict': 'review',
  'proposal-awaiting-human-decision': 'proposal',
};

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? 'needs attention';
}

/**
 * Who asked for this entry. Read structurally so a kind this build does not know
 * still credits its author when the entry carries one.
 */
function requesterOf(entry: unknown): ActorIdentity | null {
  if (typeof entry !== 'object' || entry === null) return null;
  for (const key of ['requestedBy', 'author'] as const) {
    if (!(key in entry)) continue;
    const actor: unknown = (entry as Record<string, unknown>)[key];
    if (typeof actor === 'object' && actor !== null && 'kind' in actor && 'sponsorId' in actor) {
      return actor as ActorIdentity;
    }
  }
  return null;
}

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
          className="rounded px-1 font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint hover:text-ink disabled:opacity-40"
        >
          {state.loading ? '…' : 'refresh'}
        </button>
      </header>

      <p className="mt-0.5 text-[11px] text-ink-soft" data-attention-summary="true">
        {state.error !== null ? state.error : attentionSummary(rows)}
      </p>

      {rows.length === 0 && state.error === null ? (
        <p className="mt-1.5 text-[11px] leading-relaxed text-ink-faint">
          Nothing is waiting on you. A brief edit marks its downstream cards stale, and that
          appears here for whoever owns them.
        </p>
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
  const requester = requesterOf(row.entry);
  const requestedBy = requester === null ? null : attributionOf(requester, sponsors, agentLabels);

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
          {row.superseded ? 'superseded' : row.unconfirmed ? 'unconfirmed' : kindLabel(row.kind)}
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
