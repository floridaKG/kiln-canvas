import { useRef, useState } from 'react';
import type { Proposal, Sponsor } from '@kiln/protocol';
import { attributionOf, type AgentLabelMap } from '../canvas/attribution';
import { useDialogFocus } from '../lib/useDialogFocus';
import { cn } from '../lib/cn';

/**
 * One drafted ripple, as the authority returned it: the proposal row carries the
 * payload the server wrote, pinned to the revision the dependent card was at. The
 * modal shows that payload *before* the human is asked to accept it, so a ripple
 * is never described as a change nobody has seen.
 */
export interface RippleDraft {
  readonly proposal: Proposal;
  readonly objectTitle: string;
  readonly objectType: string;
  readonly baseSeq: number | null;
  readonly sourceLabel: string;
}

export interface RippleDraftModalProps {
  drafts: readonly RippleDraft[];
  /** True when every proposal already existed: a repeat, not a new change. */
  repeated: boolean;
  sponsors: readonly Sponsor[];
  agentLabels: AgentLabelMap;
  busy: boolean;
  error: string | null;
  onClose(): void;
  onReview(draft: RippleDraft): void;
}

/** A payload rendered as the lines that actually changed, read off the proposal. */
export function payloadLines(proposal: Proposal): string[] {
  const payload = proposal.payload;
  if (payload.type === 'brief') {
    const lines = [`title: ${payload.title}`];
    // The body is where a ripple's reasoning lands (a reverse ripple appends the
    // pin comment it came from), so it is shown, not summarised away.
    for (const paragraph of payload.bodyMarkdown.split(/\n{2,}/)) {
      const text = paragraph.replace(/\s+/g, ' ').trim();
      if (text.length > 0) lines.push(`body: ${text.length > 220 ? `${text.slice(0, 220)}…` : text}`);
    }
    for (const goal of payload.goals) lines.push(`goal: ${goal.label}${goal.done ? ' ✓' : ''}`);
    for (const constraint of payload.constraints) lines.push(`constraint: ${constraint.label}`);
    for (const question of payload.openQuestions) lines.push(`open question: ${question.label}`);
    return lines;
  }
  if (payload.type === 'tasks') {
    return payload.rows.map((row) => `${row.status} · ${row.title}`);
  }
  return [`prototype: ${payload.title}`, `html ${payload.source.html.length} chars`, `css ${payload.source.css.length} chars`, `js ${payload.source.js.length} chars`];
}

/**
 * What the ripple wrote, before anyone accepts it. This is the "show the drafted
 * diff before it is proposed" step: the human reads the change and decides, rather
 * than the canvas filing a proposal behind their back.
 */
export function RippleDraftModal({
  drafts,
  repeated,
  sponsors,
  agentLabels,
  busy,
  error,
  onClose,
  onReview,
}: RippleDraftModalProps) {
  const [openIndex, setOpenIndex] = useState(0);
  const active = drafts[openIndex] ?? null;
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef, onClose);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel max-w-[620px]"
        role="dialog"
        aria-modal="true"
        aria-label="Ripple draft"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        data-ripple-modal="true"
      >
        <header className="flex items-start gap-3 border-b border-rule-soft px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-faint">
              {repeated ? 'already proposed' : 'drafted by the room'}
            </p>
            <h2 className="mt-0.5 font-display text-[17px] font-semibold leading-tight">
              {drafts.length === 1 ? 'One ripple proposal' : `${drafts.length} ripple proposals`}
            </h2>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-soft">
              {repeated
                ? 'The room already holds this ripple, so nothing new was written. Reviewing opens the same proposal.'
                : 'The room drafted these changes from the upstream revision. Nothing lands until a human accepts one.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-rule bg-white px-2 py-1 text-[11px] font-semibold text-ink-soft hover:border-ink-faint"
          >
            Close
          </button>
        </header>

        <div className="flex min-h-0 flex-1">
          <ul className="w-[190px] flex-none border-r border-rule-soft bg-paper p-2">
            {drafts.map((draft, index) => {
              const attribution = attributionOf(draft.proposal.author, sponsors, agentLabels);
              return (
                <li key={draft.proposal.id}>
                  <button
                    type="button"
                    onClick={() => setOpenIndex(index)}
                    aria-current={index === openIndex}
                    className={cn(
                      'w-full rounded px-1.5 py-1 text-left text-[11px] leading-snug',
                      index === openIndex ? 'bg-white font-semibold text-ink' : 'text-ink-soft hover:bg-white/60',
                    )}
                  >
                    <span className="block truncate">{draft.objectTitle}</span>
                    <span className="block font-mono text-[8.5px] uppercase tracking-[0.1em] text-ink-faint">
                      {draft.objectType} · {attribution.kind === 'agent' ? (attribution.agentLabel ?? 'agent') : attribution.displayName}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="min-w-0 flex-1 overflow-auto p-3.5">
            {active === null ? (
              <p className="text-[11.5px] text-ink-faint">No draft to show.</p>
            ) : (
              <>
                <div className="flex items-baseline gap-1.5">
                  <p className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">
                    {active.objectTitle}
                  </p>
                  <span className="rounded bg-warn-soft px-1 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em] text-warn">
                    {active.proposal.origin.kind}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[9.5px] text-ink-faint">
                  against {active.baseSeq === null ? active.proposal.baseRevisionId : `rev ${active.baseSeq}`} ·{' '}
                  from {active.sourceLabel}
                </p>
                {active.proposal.origin.kind === 'reverse-ripple' &&
                active.proposal.origin.commentId !== null ? (
                  <p
                    className="mt-1 rounded border border-accent/30 bg-accent-soft/60 px-1.5 py-1 text-[10px] leading-snug text-ink-soft"
                    data-ripple-reason="true"
                  >
                    Reason: pin comment {active.proposal.origin.commentId}, quoted in the drafted body.
                  </p>
                ) : null}

                <p className="mt-2.5 font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
                  Drafted change
                </p>
                <ul className="mt-1 space-y-0.5" data-ripple-payload="true">
                  {payloadLines(active.proposal).map((line, index) => (
                    <li
                      key={`${index}-${line}`}
                      className="rounded bg-ok-soft/60 px-1.5 py-0.5 font-mono text-[10px] leading-relaxed text-ink-soft"
                    >
                      {line}
                    </li>
                  ))}
                </ul>

                {error === null ? null : (
                  <p className="mt-2 rounded-md bg-danger-soft px-2 py-1 text-[10.5px] text-danger">{error}</p>
                )}

                <div className="mt-3 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onReview(active)}
                    disabled={busy}
                    className="rounded-md border border-ink bg-ink px-2.5 py-1 text-[11px] font-semibold text-paper transition-colors hover:bg-slate-deep active:bg-ink disabled:opacity-50"
                  >
                    Open in Compare
                  </button>
                  <p className="text-[10px] leading-snug text-ink-faint">
                    Accepting is a separate, human act.
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
