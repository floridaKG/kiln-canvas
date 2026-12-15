import { useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { PinComment, PrototypeCard, Sponsor, ViewportMode } from '@kiln/protocol';
import type { NodeProps } from '@xyflow/react';
import type { CardNode } from '../projection';
import { CardTypeBadge, CheckPill, CheckSummary, StaleBadge, StaleNotice } from '../badges';
import { attributionOf, attributionText } from '../attribution';
import { useRoomActions, useSemanticZoom } from '../context';
import { canProposeFromPin } from '../attention';
import { cn } from '../../lib/cn';

const MOBILE_WIDTH = 390;

/** Assembles the sandbox document; `srcdoc` keeps it same-origin-less by sandbox flags. */
function buildDocument(card: PrototypeCard): string {
  return `<!doctype html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${card.source.css}</style></head><body>${card.source.html}<script>${card.source.js}<\/script></body></html>`;
}

function PinOverlay({
  card,
  comments,
  sponsors,
  agentLabels,
  mode,
  pinning,
  onTogglePinning,
}: {
  card: PrototypeCard;
  comments: readonly PinComment[];
  sponsors: readonly Sponsor[];
  agentLabels: ReadonlyMap<string, string>;
  mode: ViewportMode;
  pinning: boolean;
  onTogglePinning(): void;
}) {
  const { pinComment } = useRoomActions();
  const [draft, setDraft] = useState<{ x: number; y: number } | null>(null);
  const [body, setBody] = useState('');
  const stageRef = useRef<HTMLDivElement | null>(null);

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!pinning || draft !== null) return;
    const stage = stageRef.current;
    if (stage === null) return;
    const rect = stage.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    setDraft({ x, y });
  };

  const commit = () => {
    if (draft === null) return;
    const trimmed = body.trim();
    if (trimmed.length === 0) return;
    pinComment(card.id, draft.x, draft.y, trimmed);
    setDraft(null);
    setBody('');
    onTogglePinning();
  };

  return (
    <>
      {comments.map((comment, index) => (
        <span
          key={comment.id}
          className="pin-marker"
          style={{ left: `${comment.anchor.x * 100}%`, top: `${comment.anchor.y * 100}%` }}
          title={`${attributionText(attributionOf(comment.author, sponsors, agentLabels))}: ${comment.body}`}
          data-attribution={comment.author.kind}
        >
          {index + 1}
        </span>
      ))}
      {draft !== null ? (
        <span className="pin-marker is-draft" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}>
          +
        </span>
      ) : null}
      {draft !== null ? (
        <div
          className="pin-popover"
          style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <p className="mb-1 font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
            Pin note · {mode}
          </p>
          <textarea
            autoFocus
            value={body}
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                commit();
              }
              if (event.key === 'Escape') setDraft(null);
            }}
            rows={3}
            placeholder="What should change here?"
            className="w-full resize-none rounded-md border border-rule bg-white px-2 py-1.5 text-[12px] leading-snug text-ink outline-none focus:border-accent"
          />
          <div className="mt-1.5 flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setDraft(null)}
              className="rounded-md px-2 py-1 text-[11px] text-ink-faint hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={commit}
              disabled={body.trim().length === 0}
              className="rounded-md bg-ink px-2.5 py-1 text-[11px] font-semibold text-paper disabled:opacity-40"
            >
              Pin
            </button>
          </div>
        </div>
      ) : null}
      {pinning ? (
        <div
          ref={stageRef}
          onClick={handleStageClick}
          className="absolute inset-0 cursor-crosshair"
          title="Click anywhere to pin a comment"
          aria-label="Pin comment surface"
        />
      ) : null}
    </>
  );
}

export function PrototypeNode({ data, selected }: NodeProps<CardNode>) {
  const { card } = data;
  if (card.type !== 'prototype') return null;
  const { tier } = useSemanticZoom();
  const { rippleForward, rippleBackFromComment } = useRoomActions();
  const [mode, setMode] = useState<ViewportMode>(card.viewport);
  const [pinning, setPinning] = useState(false);
  const [interactive, setInteractivity] = useState(false);
  // The pin whose reverse ripple the human is composing, keyed by comment id.
  const [quoting, setQuoting] = useState<string | null>(null);

  const desktopWidth = card.width;
  const stageWidth = mode === 'mobile' ? MOBILE_WIDTH : desktopWidth;
  const pending = data.checkStatus === null;
  const resultsByCheck = new Map(data.checkResults.map((result) => [result.checkId, result]));
  // Only a pin anchored to a revision of this prototype can teach the brief
  // anything: an unanchored note has no base to propose against.
  const promotable = data.comments.filter(canProposeFromPin);
  const targetLabel = data.reverseTargets.length === 0 ? null : data.reverseTargets.join(' and ');

  const submitReverse = (commentId: string) => {
    rippleBackFromComment(commentId);
    setQuoting(null);
  };

  return (
    <article className={`card-frame${selected ? ' is-selected' : ''}${data.stale ? ' is-stale' : ''}`}>
      <header className="card-header">
        <CardTypeBadge type="prototype" />
        <h2 className="min-w-0 flex-1 truncate font-display text-[16px] font-semibold leading-tight">
          {card.title}
        </h2>
        {data.stale ? <StaleBadge reason={data.staleReason} /> : null}
        <div className="flex items-center gap-1 rounded-md border border-rule bg-paper p-0.5">
          {(['desktop', 'mobile'] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setMode(option)}
              className={cn(
                'rounded px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.1em] transition-colors',
                mode === option ? 'bg-ink text-paper' : 'text-ink-faint hover:text-ink',
              )}
              aria-pressed={mode === option}
            >
              {option === 'desktop' ? 'Desktop' : `Mobile ${MOBILE_WIDTH}`}
            </button>
          ))}
        </div>
      </header>

      {data.stale ? (
        <StaleNotice
          reason={data.staleReason}
          busy={data.rippleBusy}
          error={data.rippleError}
          canRipple={data.canRipple}
          onRipple={() => rippleForward(card.id)}
        />
      ) : null}

      <div className="card-body relative bg-paper-deep">
        <div className="flex justify-center px-3 py-3">
          <div
            className={cn(
              'relative overflow-hidden rounded-lg border border-rule bg-white shadow-sm transition-[width] duration-200',
              mode === 'mobile' ? 'mx-auto' : '',
            )}
            style={{ width: stageWidth, height: tier === 'far' ? 240 : undefined }}
          >
            <iframe
              title={`${card.title} live prototype`}
              srcDoc={buildDocument(card)}
              // `allow-forms` is needed for mockups whose JS handles submit; without
              // it the browser refuses the submit event entirely. `allow-same-origin`
              // stays off, so the frame keeps an opaque origin and cannot touch the app.
              sandbox="allow-scripts allow-forms"
              className="block w-full bg-white"
              style={{ height: tier === 'far' ? 240 : card.height - 190 }}
              loading="lazy"
            />
            {/* Wheel and drag events inside an iframe never reach the canvas, so the
                stage stays shielded until the user opts into interacting with it. */}
            {!interactive && !pinning ? (
              <button
                type="button"
                onClick={() => setInteractivity(true)}
                className="group absolute inset-0 grid place-items-center bg-paper/0"
                aria-label="Interact with the prototype"
              >
                <span className="rounded-full border border-rule bg-[#fffdf8]/95 px-3 py-1.5 text-[10.5px] font-semibold text-ink-soft opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                  Click to interact
                </span>
              </button>
            ) : null}
            {pinning ? (
              <PinOverlay
                card={card}
                comments={data.comments}
                sponsors={data.sponsors}
                agentLabels={data.agentLabels}
                mode={mode}
                pinning={pinning}
                onTogglePinning={() => setPinning(false)}
              />
            ) : (
              data.comments.map((comment, index) => (
                <span
                  key={comment.id}
                  className="pin-marker"
                  style={{ left: `${comment.anchor.x * 100}%`, top: `${comment.anchor.y * 100}%` }}
                  title={`${attributionText(attributionOf(comment.author, data.sponsors, data.agentLabels))}: ${comment.body}`}
                  data-attribution={comment.author.kind}
                >
                  {index + 1}
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      <footer className="card-footer flex-wrap">
        <button
          type="button"
          onClick={() => setPinning((value) => !value)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] font-semibold transition-colors',
            pinning
              ? 'border-accent bg-accent-soft text-accent'
              : 'border-rule bg-white text-ink-soft hover:border-ink-faint',
          )}
          aria-pressed={pinning}
        >
          <span aria-hidden="true">⌖</span>
          {pinning ? 'Click stage to pin' : `Pin comment${data.comments.length > 0 ? ` (${data.comments.length})` : ''}`}
        </button>
        {interactive || pinning ? (
          <button
            type="button"
            onClick={() => setInteractivity(false)}
            className="rounded-md border border-rule bg-white px-2 py-1 text-[10.5px] font-semibold text-ink-soft hover:border-ink-faint"
          >
            Lock stage
          </button>
        ) : null}
        {tier === 'near' ? <CheckSummary results={data.checkResults} /> : null}
        <span className="ml-auto font-mono text-[9.5px] text-ink-faint">
          {mode === 'mobile' ? `${MOBILE_WIDTH}px` : `${Math.round(desktopWidth)}px`}
        </span>
      </footer>

      {tier !== 'far' ? (
        <div className="flex flex-wrap gap-1 border-t border-rule-soft bg-[#fbf8f1] px-3 py-1.5">
          {card.checkBar.map((check) => (
            <CheckPill key={check.checkId} check={check} result={resultsByCheck.get(check.checkId)} pending={pending} />
          ))}
        </div>
      ) : null}

      {promotable.length > 0 ? (
        <section
          className="border-t border-rule-soft bg-[#fffdf8] px-3 py-2"
          data-reverse-ripple="true"
        >
          <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
            Pins that can teach the {targetLabel ?? 'brief'}
          </p>
          <ul className="mt-1 space-y-1">
            {promotable.map((comment) => {
              const open = quoting === comment.id;
              const busy = data.reverseBusyCommentId === comment.id;
              return (
                <li key={comment.id} className="rounded border border-rule-soft bg-paper px-1.5 py-1">
                  <p className="text-[10.5px] leading-snug text-ink-soft">{comment.body}</p>
                  <div className="mt-1 flex items-center gap-1.5">
                    <span className="font-mono text-[8.5px] text-ink-faint">
                      pinned to {data.revisionLabels.get(comment.anchor.revisionId ?? '') ?? comment.anchor.revisionId}
                    </span>
                    {open ? (
                      <>
                        <button
                          type="button"
                          onClick={() => submitReverse(comment.id)}
                          disabled={busy}
                          className="rounded bg-ink px-1.5 py-0.5 text-[9.5px] font-semibold text-paper disabled:opacity-50"
                          data-reverse-ripple-submit="true"
                        >
                          {busy ? 'proposing…' : `Propose to ${targetLabel ?? 'brief'}`}
                        </button>
                        <button
                          type="button"
                          onClick={() => setQuoting(null)}
                          className="rounded px-1 py-0.5 text-[9.5px] text-ink-faint hover:text-ink"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setQuoting(comment.id)}
                        title={`Propose this comment back to the ${targetLabel ?? 'brief'} with the comment quoted as the reason`}
                        className="rounded border border-rule bg-white px-1.5 py-0.5 text-[9.5px] font-semibold text-ink-soft hover:border-ink-faint"
                        data-reverse-ripple-open="true"
                      >
                        Ripple back
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {data.reverseError === null ? null : (
            <p className="mt-1 text-[10px] leading-snug text-danger" data-reverse-ripple-error="true">
              {data.reverseError}
            </p>
          )}
        </section>
      ) : null}
    </article>
  );
}

/** Exported for tests: the exact document the sandbox renders. */
export function prototypeDocumentForTest(card: PrototypeCard): string {
  return buildDocument(card);
}
