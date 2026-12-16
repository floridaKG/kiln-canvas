import { useRef } from 'react';
import type { Sponsor } from '@kiln/protocol';
import { attributionOf, attributionText, type AgentLabelMap } from '../canvas/attribution';
import type { PromotionGate } from '../canvas/promotion';
import {
  acceptanceOutcome,
  acceptedLine,
  approvalGroups,
  approvalSummary,
  checksLabel,
  readyProposalIds,
  refusalLines,
  type AcceptApprovalsResponse,
  type ApprovalBucket,
  type ApprovalEntry,
  type ApprovalQueue,
} from '../canvas/approvals';
import { useDialogFocus } from '../lib/useDialogFocus';
import { EmptyState, LoadingState } from './states';
import { cn } from '../lib/cn';

export interface ApprovalQueueModalProps {
  queue: ApprovalQueue | null;
  loading: boolean;
  error: string | null;
  /** Human-only gate from promotionGate(session, 'approve'); an agent never holds it. */
  gate: PromotionGate;
  busy: boolean;
  /** The room's answer after a batch accept, or null before one. */
  outcome: AcceptApprovalsResponse | null;
  sponsors: readonly Sponsor[];
  agentLabels: AgentLabelMap;
  onReload(): void;
  onAccept(proposalIds: readonly string[]): void;
  onClose(): void;
}

/** The display order the room sorts by, restated so a group can never be dropped. */
const GROUP_ORDER: readonly ApprovalBucket[] = ['ready', 'unchecked', 'failing', 'stale'];

const GROUP_LABEL: Record<ApprovalBucket, string> = {
  ready: 'Ready to accept',
  unchecked: 'No checks yet',
  failing: 'Failing checks',
  stale: 'Stale',
};

const BUCKET_LABEL: Record<ApprovalBucket, string> = {
  ready: 'ready',
  unchecked: 'no checks',
  failing: 'failing',
  stale: 'stale',
};

const BUCKET_TONE: Record<ApprovalBucket, string> = {
  ready: 'bg-ok-soft text-ok',
  unchecked: 'bg-paper-deep text-ink-faint',
  failing: 'bg-danger-soft text-danger',
  stale: 'bg-warn-soft text-warn',
};

/**
 * One proposal in the queue. The row repeats the room's own reason rather than a
 * client summary: only the room knows whether a refusal came from a moved head, a
 * failing check or a scope, and a reworded reason would hide which one fired.
 */
function EntryRow({
  entry,
  bucket,
  sponsors,
  agentLabels,
}: {
  entry: ApprovalEntry;
  bucket: ApprovalBucket;
  sponsors: readonly Sponsor[];
  agentLabels: AgentLabelMap;
}) {
  const author = attributionOf(entry.proposal.author, sponsors, agentLabels);
  return (
    <li
      className={cn(
        'rounded-lg border px-3 py-2',
        bucket === 'ready' ? 'border-rule bg-white' : 'border-rule-soft bg-[#fffdf8]',
      )}
      data-approval-entry={entry.proposal.id}
      data-approval-bucket={bucket}
    >
      <div className="flex items-baseline gap-2">
        <span
          className={cn(
            'rounded px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em]',
            BUCKET_TONE[bucket],
          )}
          data-approval-badge={bucket}
        >
          {BUCKET_LABEL[bucket]}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-ink">
          {entry.card.title}
        </span>
        <span className="font-mono text-[9px] text-ink-faint">{entry.proposal.id}</span>
      </div>
      <p className="mt-0.5 font-mono text-[9px] text-ink-faint" data-approval-author={author.key}>
        {attributionText(author)}
      </p>
      <p className="mt-0.5 text-[10.5px] text-ink-soft" data-approval-checks="true">
        {checksLabel(entry.checks)}
      </p>
      {entry.checks.status === 'failing' ? (
        <ul className="mt-1 space-y-0.5" data-approval-failing="true">
          {entry.checks.failing.map((line, index) => (
            <li
              key={`${line}-${index}`}
              className="rounded bg-danger-soft px-1.5 py-0.5 text-[10px] leading-relaxed text-danger"
            >
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-1 text-[10.5px] leading-relaxed text-ink-soft" data-approval-reason="true">
        {entry.reason}
      </p>
    </li>
  );
}

/**
 * The room's approval backlog. Every row is the room's own entry — bucket, check
 * counts and reason are read off it — and the only accept is the batch button,
 * which carries `readyProposalIds` and nothing else, so a stale, failing or
 * unchecked proposal can never be sent even if the server flagged it ready.
 */
export function ApprovalQueueModal({
  queue,
  loading,
  error,
  gate,
  busy,
  outcome,
  sponsors,
  agentLabels,
  onReload,
  onAccept,
  onClose,
}: ApprovalQueueModalProps): JSX.Element {
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef, onClose);

  const ids = queue === null ? [] : readyProposalIds(queue);
  const groups = queue === null ? null : approvalGroups(queue);
  const summary =
    queue !== null
      ? approvalSummary(queue)
      : loading
        ? 'Reading the approval queue…'
        : error !== null
          ? 'The approval queue could not be read'
          : 'Nothing is waiting for your decision';

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel max-w-[680px]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="approvals-title"
        aria-busy={busy || loading}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-rule-soft px-6 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">
              Approval queue
            </p>
            <h2 id="approvals-title" className="mt-1 font-display text-[20px] font-semibold leading-tight">
              Approvals
            </h2>
            <p className="mt-1 text-[11px] text-ink-faint" data-approval-summary="true" aria-live="polite">
              {summary}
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
          {error === null ? null : (
            <p
              className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-[11px] leading-relaxed text-danger"
              role="alert"
              data-approval-error="true"
            >
              {error}
            </p>
          )}

          {outcome === null ? null : (
            <div
              className="mb-3 rounded-lg border border-rule bg-white px-3 py-2 text-[11px] leading-relaxed"
              role="status"
              data-approval-outcome="true"
            >
              <p className="font-semibold text-ink">{acceptanceOutcome(outcome).message}</p>
              <p className="mt-0.5 text-ink-soft">{acceptedLine(outcome)}</p>
              {refusalLines(outcome).length === 0 ? null : (
                <ul className="mt-1 space-y-0.5">
                  {refusalLines(outcome).map((line, index) => (
                    <li
                      key={`${line}-${index}`}
                      className="rounded bg-danger-soft px-1.5 py-0.5 text-[10.5px] leading-relaxed text-danger"
                      data-approval-refusal="true"
                    >
                      {line}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {loading ? (
            <LoadingState label="Reading the approval queue from the room" rows={3} />
          ) : queue === null ? (
            error !== null ? (
              <EmptyState
                tone="attention"
                title="The approval queue could not be read."
                body="Use Reload to ask the room again; nothing is claimed about the backlog until it answers."
              />
            ) : (
              <EmptyState
                title="Nothing is waiting for your decision."
                body="When someone proposes a change it arrives here, with the room's checks and the room's own reason."
              />
            )
          ) : queue.entries.length === 0 ? (
            <EmptyState
              title="Nothing is waiting for your decision."
              body="When someone proposes a change it arrives here, with the room's checks and the room's own reason."
            />
          ) : (
            <div className="space-y-3">
              {GROUP_ORDER.map((bucket) => {
                const entries = groups === null ? [] : groups[bucket];
                if (entries.length === 0) return null;
                const headingId = `approvals-group-${bucket}`;
                return (
                  <section key={bucket} data-approval-group={bucket} aria-labelledby={headingId}>
                    <h3
                      id={headingId}
                      className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint"
                    >
                      {GROUP_LABEL[bucket]}
                    </h3>
                    <ul className="mt-1 space-y-1.5">
                      {entries.map((entry) => (
                        <EntryRow
                          key={String(entry.proposal.id)}
                          entry={entry}
                          bucket={bucket}
                          sponsors={sponsors}
                          agentLabels={agentLabels}
                        />
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <footer className="border-t border-rule-soft bg-[#fbf8f1] px-5 py-3">
          <div className="flex items-center justify-between gap-3">
            {gate.enabled ? (
              <span
                className="min-w-0 flex-1 text-[11px] leading-snug text-ink-soft"
                data-approval-note="true"
              >
                Accept is human-only and carries only the passing, non-stale proposals. Unchecked,
                failing and stale entries stay put with the room's reasons.
              </span>
            ) : (
              <span
                className="min-w-0 flex-1 text-[11px] leading-snug text-ink-soft"
                data-approval-blocked="true"
              >
                {gate.message}
              </span>
            )}
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onReload}
                disabled={busy || loading}
                className="shrink-0 whitespace-nowrap rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
              >
                Reload
              </button>
              {gate.enabled ? (
                <button
                  type="button"
                  data-approval-accept="true"
                  onClick={() => onAccept(ids)}
                  disabled={busy || ids.length === 0}
                  title={
                    ids.length === 0
                      ? 'Nothing in this queue is passing and non-stale, so there is nothing to accept'
                      : 'Accept every passing, non-stale proposal in one batch'
                  }
                  className="shrink-0 whitespace-nowrap rounded-lg bg-ink px-3.5 py-1.5 text-[11.5px] font-semibold text-paper hover:bg-slate-deep disabled:opacity-40"
                >
                  Accept {ids.length} passing
                </button>
              ) : null}
              <button
                type="button"
                onClick={onClose}
                className="shrink-0 whitespace-nowrap rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft hover:border-ink-faint"
              >
                Done
              </button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
