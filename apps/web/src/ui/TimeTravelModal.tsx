import { useMemo, useRef } from 'react';
import type { Revision, RoomSnapshot } from '@kiln/protocol';
import { CanvasShell } from '../canvas/CanvasShell';
import type { CompileCacheEntry } from '../canvas/compileCache';
import type { CausalState } from '../canvas/projection';
import {
  clampReplaySeq,
  readOnlyActions,
  replayCompileFor,
  replayRange,
  replayStoreSnapshot,
  scrubLabel,
} from '../canvas/replay';
import { useDialogFocus } from '../lib/useDialogFocus';
import { EmptyState, LoadingState } from './states';

export interface TimeTravelModalProps {
  headSeq: number;
  seq: number;
  snapshot: RoomSnapshot | null;
  loading: boolean;
  error: string | null;
  /**
   * Compiles one historical revision so the replayed board renders the mockup that
   * was head then. Compiling is a read: it never writes room state.
   */
  compileRevision?: (revision: Revision) => Promise<CompileCacheEntry>;
  onScrub(seq: number): void;
  onClose(): void;
}

/** The board at an earlier revision has no causal affordances: nothing can ripple. */
const READ_ONLY_CAUSAL: CausalState = {
  staleReasons: new Map<string, string>(),
  rippleBusyCardId: null,
  rippleError: null,
  canRipple: false,
  reverseBusyCommentId: null,
  reverseError: null,
  reverseTargets: new Map<string, readonly string[]>(),
  revisionLabels: new Map<string, string>(),
};

const READ_ONLY_ACTIONS = readOnlyActions();

function ignoreSelection(): void {}

/**
 * The room as of an earlier sequence, drawn on a read-only board. Scrubbing reads a
 * replay snapshot and renders it; nothing in this dialog writes room state.
 */
export function TimeTravelModal({
  headSeq,
  seq,
  snapshot,
  loading,
  error,
  compileRevision,
  onScrub,
  onClose,
}: TimeTravelModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef, onClose);
  const range = replayRange(headSeq);
  const current = clampReplaySeq(seq, headSeq);
  const compileFor = useMemo(
    () =>
      snapshot === null || compileRevision === undefined
        ? null
        : replayCompileFor(snapshot, compileRevision),
    [snapshot, compileRevision],
  );

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel max-w-[920px]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="time-travel-title"
        aria-describedby="time-travel-readonly-note"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-rule-soft px-6 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">Replay</p>
            <h2 id="time-travel-title" className="mt-1 font-display text-[20px] font-semibold leading-tight">
              Time travel
            </h2>
            <p
              className="mt-1 font-mono text-[11px] text-ink-faint"
              aria-live="polite"
              data-time-travel-label="true"
            >
              {scrubLabel(current, headSeq)}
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

        <div className="max-h-[68vh] overflow-y-auto px-6 py-4">
          <p
            id="time-travel-readonly-note"
            className="rounded-lg bg-paper-deep px-3 py-2 text-[11px] leading-relaxed text-ink-soft"
            data-time-travel-readonly="true"
          >
            Read-only replay — nothing here writes room state.
          </p>

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => onScrub(clampReplaySeq(current - 1, headSeq))}
              disabled={current <= range.min}
              data-time-travel-step="prev"
              className="rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
            >
              Previous
            </button>
            <input
              type="range"
              min={range.min}
              max={range.max}
              step={1}
              value={current}
              onChange={(event) => onScrub(clampReplaySeq(Number(event.target.value), headSeq))}
              data-time-travel-scrubber="true"
              aria-label="Replay the room at an earlier revision"
              aria-valuetext={scrubLabel(current, headSeq)}
              className="min-w-0 flex-1 accent-ink"
            />
            <button
              type="button"
              onClick={() => onScrub(clampReplaySeq(current + 1, headSeq))}
              disabled={current >= range.max}
              data-time-travel-step="next"
              className="rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
            >
              Next
            </button>
          </div>

          {error === null ? null : (
            <p
              className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-[11px] leading-relaxed text-danger"
              role="alert"
              data-time-travel-error="true"
            >
              {error}
            </p>
          )}

          <div className="mt-3">
            {loading ? (
              <LoadingState label="Reading the room at that revision" rows={3} />
            ) : snapshot !== null ? (
              <div
                className="h-[320px] w-full overflow-hidden rounded-lg border border-rule"
                role="region"
                aria-label={`Replay board at ${scrubLabel(current, headSeq)}`}
                data-time-travel-board="true"
                data-time-travel-seq={snapshot.seq}
              >
                <CanvasShell
                  snapshot={replayStoreSnapshot(snapshot)}
                  actions={READ_ONLY_ACTIONS}
                  causal={READ_ONLY_CAUSAL}
                  selectedId={null}
                  onSelect={ignoreSelection}
                  compileFor={compileFor}
                  readOnly
                  showMiniMap={false}
                />
              </div>
            ) : error !== null ? null : (
              <EmptyState
                title="Nothing to show at this revision."
                body="Scrub to a revision the room has recorded."
              />
            )}
          </div>
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-rule-soft bg-[#fbf8f1] px-6 py-3">
          <span className="font-mono text-[10px] text-ink-faint">{scrubLabel(current, headSeq)}</span>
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
