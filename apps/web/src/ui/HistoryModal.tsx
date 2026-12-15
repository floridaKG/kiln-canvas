import { useRef, useState } from 'react';
import type { Card, Revision } from '@kiln/protocol';
import { historyRows, restoreBlocker, type HistoryRow } from '../canvas/history';
import type { CardHistory } from '../room/roomApi';
import type { PromotionGate } from '../canvas/promotion';
import { useDialogFocus } from '../lib/useDialogFocus';
import { EmptyState, LoadingState } from './states';
import { cn } from '../lib/cn';

export interface HistoryModalProps {
  card: Card;
  /** The chain the authority returned, or null while it is being read. */
  history: CardHistory | null;
  loading: boolean;
  error: string | null;
  /** Whether this session may restore at all; an agent never can. */
  gate: PromotionGate;
  busy: boolean;
  /** Set after a 409: the head moved while the human was choosing. */
  staleNotice: string | null;
  onClose(): void;
  onRestore(revision: Revision): void;
  /** Opens Compare with this row on the left and the head on the right. */
  onCompare(revision: Revision): void;
  onReload(): void;
}

function Row({
  row,
  gate,
  busy,
  history,
  onRestore,
  onCompare,
}: {
  row: HistoryRow;
  gate: PromotionGate;
  busy: boolean;
  history: CardHistory;
  onRestore(revision: Revision): void;
  onCompare(revision: Revision): void;
}) {
  const blocker = restoreBlocker(history, row.revision);
  const disabled = busy || !gate.enabled || blocker !== null;
  const reason = !gate.enabled ? gate.message : (blocker ?? 'Restore this revision as a new head');
  return (
    <li
      className={cn(
        'rounded-lg border px-3 py-2',
        row.isHead ? 'border-ink-faint bg-white' : 'border-rule-soft bg-[#fffdf8]',
      )}
      data-revision={row.revision.revisionId}
      data-head={row.isHead ? 'true' : 'false'}
    >
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-[10px] tabular-nums text-ink-faint">v{row.seq}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-ink">
          {row.revision.payload.title}
        </span>
        {row.isHead ? (
          <span className="rounded bg-ok-soft px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em] text-ok">
            head
          </span>
        ) : null}
      </div>
      <p className="mt-0.5 font-mono text-[9.5px] text-ink-faint">{row.summary}</p>
      <p className="font-mono text-[9px] text-ink-faint">
        {row.revision.revisionId} · {new Date(row.revision.createdAt).toLocaleString()}
      </p>
      <div className="mt-1.5 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onRestore(row.revision)}
          disabled={disabled}
          title={reason}
          className={cn(
            'rounded-md border px-2 py-0.5 text-[10px] font-semibold disabled:opacity-40',
            row.isHead
              ? 'border-rule text-ink-faint opacity-40'
              : 'border-ink bg-ink text-paper hover:bg-slate-deep disabled:opacity-40',
          )}
        >
          {gate.enabled ? 'Restore' : 'Human only'}
        </button>
        <button
          type="button"
          onClick={() => onCompare(row.revision)}
          disabled={row.isHead}
          title={
            row.isHead
              ? 'This revision is already the head'
              : 'Compare this revision with the current head, side by side'
          }
          className="rounded-md border border-rule bg-white px-2 py-0.5 text-[10px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
        >
          Compare with current
        </button>
      </div>
    </li>
  );
}

/**
 * Full immutable timeline for one card. Restoring is append-only: the server brings
 * the old payload back as a new head, so this view never offers to rewrite a row.
 */
export function HistoryModal({
  card,
  history,
  loading,
  error,
  gate,
  busy,
  staleNotice,
  onClose,
  onRestore,
  onCompare,
  onReload,
}: HistoryModalProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const rows = history === null ? [] : historyRows(history);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef, onClose);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel max-w-[560px]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-rule-soft px-6 py-5">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">History</p>
            <h2 id="history-title" className="mt-1 font-display text-[20px] font-semibold leading-tight">
              {card.title}
            </h2>
            <p className="mt-1 text-[11px] text-ink-faint">
              Every revision is immutable. A restore appends a new head, so nothing here is ever rewritten.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-rule px-2 py-1 text-[11px] text-ink-soft hover:border-ink-faint"
          >
            Close
          </button>
        </header>

        <div className="max-h-[52vh] overflow-y-auto px-6 py-4">
          {staleNotice === null ? null : (
            <div
              className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-[11px] leading-relaxed text-warn"
              role="status"
            >
              <p className="font-semibold">The card moved while you were choosing.</p>
              <p className="mt-0.5">{staleNotice}</p>
              <button
                type="button"
                onClick={onReload}
                className="mt-1.5 rounded-md border border-warn px-2 py-0.5 text-[10.5px] font-semibold text-warn transition-colors hover:bg-warn-soft active:bg-warn-soft"
              >
                Reload history
              </button>
            </div>
          )}

          {!gate.enabled ? (
            <p className="mb-3 rounded-lg bg-paper-deep px-3 py-2 text-[11px] leading-relaxed text-ink-soft">
              {gate.message}
            </p>
          ) : null}

          {error === null ? null : (
            <p className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-[11px] leading-relaxed text-danger">
              {error}
            </p>
          )}

          {loading ? (
            <LoadingState label="Reading the card's chain" rows={3} />
          ) : history === null || rows.length === 0 ? (
            <EmptyState
              title="This card has no revisions yet."
              body="A revision lands the first time someone accepts a change to it."
            />
          ) : (
            <ol className="space-y-2">
              {[...rows].reverse().map((row) => (
                <div key={row.revision.revisionId}>
                  <Row
                    row={row}
                    gate={gate}
                    busy={busy}
                    history={history}
                    onRestore={onRestore}
                    onCompare={onCompare}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setExpanded((current) =>
                        current === row.revision.revisionId ? null : row.revision.revisionId,
                      )
                    }
                    className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint hover:text-ink-soft"
                    aria-expanded={expanded === row.revision.revisionId}
                  >
                    {expanded === row.revision.revisionId ? 'hide payload' : 'show payload'}
                  </button>
                  {expanded === row.revision.revisionId ? (
                    <pre className="mt-1 max-h-40 overflow-auto rounded bg-slate-deep p-2 font-mono text-[9.5px] leading-relaxed text-paper">
                      {JSON.stringify(row.revision.payload, null, 2)}
                    </pre>
                  ) : null}
                </div>
              ))}
            </ol>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-rule-soft bg-[#fbf8f1] px-6 py-3">
          <span className="font-mono text-[10px] text-ink-faint">
            {history === null ? '—' : `${history.revisions.length} revisions`}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-ink px-4 py-1.5 text-[11.5px] font-semibold text-paper hover:bg-slate-deep"
          >
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
