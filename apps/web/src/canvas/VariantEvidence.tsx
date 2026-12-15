import { useEffect, useState } from 'react';
import type { CheckReceipt } from './frontier';
import { resolveShotState, type ScreenshotViewport, type ShotRequest, type ShotState } from './shotState';
import { cn } from '../lib/cn';

/**
 * Fetches the shot through the room's authenticated route and turns it into an
 * object URL. The bearer travels in a header, so the image is fetched rather than
 * pointed at by `src`: a token in a URL is exactly what this app must never do.
 * The URL is revoked when the viewport changes or the panel closes.
 *
 * The effect keys on the viewport and a stable request id, not on the request
 * object: a parent that rebuilds that object each render would otherwise cancel
 * every in-flight fetch and leave the panel loading forever.
 */
function useScreenshot(request: ShotRequest | null, requestKey: string): ShotState {
  const [state, setState] = useState<ShotState>({ kind: 'loading' });
  const viewport = request?.viewport;

  useEffect(() => {
    if (request === null) return;
    let live = true;
    let url: string | null = null;
    setState({ kind: 'loading' });
    void (async () => {
      try {
        const blob = await request.load(request.viewport);
        if (!live) return;
        // The state machine is shared with the tests: a null answer is the server's
        // named 404, and it becomes "not captured" rather than a broken image.
        const resolved = resolveShotState(blob, request.viewport, (value) => {
          url = URL.createObjectURL(value);
          return url;
        });
        setState(resolved);
      } catch (error) {
        if (!live) return;
        setState(resolveShotState(error instanceof Error ? error : new Error(String(error)), request.viewport));
      }
    })();
    return () => {
      live = false;
      if (url !== null) URL.revokeObjectURL(url);
    };
    // `request` is read, not tracked: `requestKey` is what identifies it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, viewport]);

  return state;
}

const STATUS_STYLE: Record<CheckReceipt['status'], string> = {
  passed: 'bg-ok-soft text-ok',
  failed: 'bg-danger-soft text-danger',
  errored: 'bg-danger-soft text-danger',
  skipped: 'bg-paper-deep text-ink-faint',
};

/** One named check: what it is, whether it passed, and the text the browser captured. */
function ReceiptRow({ receipt }: { receipt: CheckReceipt }) {
  const failed = receipt.status === 'failed' || receipt.status === 'errored';
  return (
    <li
      className={cn(
        'rounded-md border px-2 py-1',
        failed ? 'border-danger/40 bg-danger-soft/40' : 'border-rule-soft bg-white',
      )}
      data-check={receipt.checkId}
      data-status={receipt.status}
    >
      <div className="flex items-baseline gap-1.5">
        <span
          className={cn(
            'rounded px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em]',
            STATUS_STYLE[receipt.status],
          )}
        >
          {receipt.status}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-ink" title={receipt.label}>
          {receipt.label}
        </span>
        <span className="font-mono text-[9px] tabular-nums text-ink-faint">{receipt.durationMs}ms</span>
      </div>
      {receipt.detail === null ? null : (
        <p
          // A failed check shows the captured console text itself, not a red dot:
          // this is the evidence a judge reads.
          className={cn(
            'mt-0.5 font-mono text-[9.5px] leading-relaxed',
            failed ? 'whitespace-pre-wrap break-words text-danger' : 'truncate text-ink-faint',
          )}
          title={receipt.detail}
        >
          {receipt.detail}
        </p>
      )}
    </li>
  );
}

export interface VariantEvidenceProps {
  /** The variant whose kept revision was measured. */
  label: string;
  /** True when the server kept this variant; only then is there a shot to show. */
  kept: boolean;
  /** Null when the variant produced no kept revision at all. */
  shot: ShotRequest | null;
  /** Stable identity of the revision being shown, so the fetch keys on data not objects. */
  shotKey: string;
  receipts: readonly CheckReceipt[];
  /** Shown when this tab has no run for the variant, so absence is explained. */
  receiptsNote: string | null;
}

/**
 * The kept variant's evidence: its real Chromium screenshot at the two viewports
 * the evaluator takes, and the named functional receipts from the run that
 * measured it.
 */
export function VariantEvidence({
  label,
  kept,
  shot,
  shotKey,
  receipts,
  receiptsNote,
}: VariantEvidenceProps) {
  const [viewport, setViewport] = useState<ScreenshotViewport>('desktop');
  const request = shot === null ? null : { ...shot, viewport };
  const state = useScreenshot(request, shotKey);

  return (
    <section className="rounded-lg border border-rule bg-white" aria-label={`Evidence for ${label}`}>
      <header className="flex items-center gap-2 border-b border-rule-soft px-2.5 py-1.5">
        <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
          {kept ? 'Kept variant' : 'Measured variant'}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold text-ink">{label}</span>
        <div className="flex gap-1" role="tablist" aria-label="Screenshot viewport">
          {(['desktop', 'mobile'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={viewport === mode}
              disabled={shot === null}
              onClick={() => setViewport(mode)}
              className={cn(
                'rounded border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.08em] transition-colors disabled:opacity-40',
                viewport === mode
                  ? 'border-ink bg-paper text-ink'
                  : 'border-rule bg-white text-ink-faint hover:border-ink-faint hover:text-ink',
              )}
            >
              {mode}
            </button>
          ))}
        </div>
      </header>

      <div className="px-2.5 py-2">
        {!kept || shot === null ? (
          <p className="rounded-md border border-dashed border-rule px-2 py-2 text-[10.5px] leading-relaxed text-ink-faint">
            {kept
              ? 'No screenshot yet: this tab has not received the run that measured this variant.'
              : 'This variant produced no kept revision, so there is nothing to screenshot.'}
          </p>
        ) : state.kind === 'loading' ? (
          <p className="rounded-md border border-dashed border-rule px-2 py-2 text-[10.5px] text-ink-faint">
            Loading the {viewport} shot…
          </p>
        ) : state.kind === 'not-captured' ? (
          <p
            data-shot-state="not-captured"
            className="rounded-md border border-dashed border-rule bg-paper px-2 py-2 text-[10.5px] leading-relaxed text-ink-faint"
          >
            Not captured. {state.reason}
          </p>
        ) : (
          <img
            data-shot-state="ready"
            src={state.url}
            alt={`${label}, ${viewport} screenshot taken in Chromium when the room measured it`}
            className="w-full rounded border border-rule-soft bg-paper object-contain"
          />
        )}

        <h4 className="mt-2 font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
          Functional receipts
        </h4>
        {receipts.length === 0 ? (
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-ink-faint">
            {receiptsNote ?? 'No check run is available for this variant in this tab.'}
          </p>
        ) : (
          <ul className="mt-1 space-y-1" aria-label={`Check results for ${label}`}>
            {receipts.map((receipt) => (
              <ReceiptRow key={receipt.checkId} receipt={receipt} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
