import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { PinComment, PrototypeCard, RoomState, Sponsor, ViewportMode } from '@kiln/protocol';
import type { NodeProps } from '@xyflow/react';
import { prototypeStageHeight, type CardNode } from '../projection';
import { CardTypeBadge, CheckPill, CheckSummary, StaleBadge, StaleNotice } from '../badges';
import { attributionOf, attributionText } from '../attribution';
import { useRoomActions, useSemanticZoom } from '../context';
import { canProposeFromPin } from '../attention';
import {
  changedKeysFor,
  handlePrototypeRequest,
  isPrototypeFrameMessage,
  parsePrototypeMessage,
  postOutcomeToPrototypeFrame,
  postToPrototypeFrame,
  SANDBOX_STATES,
  stateChangedFor,
  type CompiledReply,
  type SandboxState,
} from '../sandboxBridge';
import { FrameSelectorClient } from '../frameSelectors';
import {
  commentSelector,
  normalizePinSelector,
  pinPosition,
  selectorLabel,
  selectorSuffix,
  type SelectorPoints,
} from '../pinSelector';
import { sandboxDocument } from '../sandboxDocument';
import { cn } from '../../lib/cn';
import { CardHandles } from './CardHandles';

const MOBILE_WIDTH = 390;
/** Tablet is the middle viewport the brief asks for, between desktop and 390px. */
const TABLET_WIDTH = 768;

/** The three viewport widths a judge can compare. `mobile` is the 390px gate width. */
const VIEWPORTS = [
  { mode: 'desktop', label: 'Desktop', width: null },
  { mode: 'tablet', label: 'Tablet', width: TABLET_WIDTH },
  { mode: 'mobile', label: 'Mobile', width: MOBILE_WIDTH },
] as const;
type ViewportChoice = (typeof VIEWPORTS)[number]['mode'];

type PinDraft = { x: number; y: number; selector: string | null; captureId: number };

type CaptureAt = (x: number, y: number) => Promise<{
  selector: string | null;
  x: number | null;
  y: number | null;
}>;

function PinOverlay({
  card,
  comments,
  sponsors,
  agentLabels,
  mode,
  pinning,
  selectorPoints,
  captureAt,
  onTogglePinning,
}: {
  card: PrototypeCard;
  comments: readonly PinComment[];
  sponsors: readonly Sponsor[];
  agentLabels: ReadonlyMap<string, string>;
  mode: ViewportMode;
  pinning: boolean;
  selectorPoints: SelectorPoints;
  captureAt: CaptureAt;
  onTogglePinning(): void;
}) {
  const { pinComment } = useRoomActions();
  const [draft, setDraft] = useState<PinDraft | null>(null);
  const [body, setBody] = useState('');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const captureSeq = useRef(0);
  const captureRef = useRef<{ id: number; promise: ReturnType<CaptureAt> } | null>(null);

  const placeDraft = (x: number, y: number) => {
    if (!pinning || draft !== null) return;
    const id = captureSeq.current + 1;
    captureSeq.current = id;
    setDraft({ x, y, selector: null, captureId: id });
    const promise = captureAt(x, y)
      .then((captured) => {
        const selector = normalizePinSelector(captured.selector);
        const next = {
          selector,
          x: selector !== null && captured.x !== null ? captured.x : x,
          y: selector !== null && captured.y !== null ? captured.y : y,
        };
        setDraft((current) =>
          current !== null && current.captureId === id ? { ...current, ...next } : current,
        );
        return { selector, x: next.x, y: next.y };
      })
      .catch(() => ({ selector: null, x, y }));
    captureRef.current = { id, promise };
  };

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!pinning || draft !== null) return;
    const stage = stageRef.current;
    if (stage === null) return;
    const rect = stage.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    placeDraft(x, y);
  };

  const commit = async () => {
    if (draft === null) return;
    const trimmed = body.trim();
    if (trimmed.length === 0) return;
    const pending =
      captureRef.current !== null && captureRef.current.id === draft.captureId
        ? captureRef.current.promise
        : null;
    const captured = pending === null ? null : await pending;
    const selector = normalizePinSelector(captured?.selector ?? draft.selector);
    const x = captured?.x ?? draft.x;
    const y = captured?.y ?? draft.y;
    pinComment(card.id, x, y, trimmed, selector);
    captureRef.current = null;
    setDraft(null);
    setBody('');
    onTogglePinning();
  };

  return (
    <>
      {comments.map((comment, index) => {
        const selector = commentSelector(comment);
        const position = pinPosition(comment, selectorPoints);
        const author = attributionText(attributionOf(comment.author, sponsors, agentLabels));
        return (
          <span
            key={comment.id}
            className="pin-marker"
            style={{ left: `${position.x * 100}%`, top: `${position.y * 100}%` }}
            title={`${author}: ${comment.body}${selectorSuffix(selector)}`}
            // A pin is a mark on the mockup, not a control: it announces itself as an
            // image with its note and author, rather than taking a tab stop that
            // would do nothing when pressed.
            role="img"
            aria-label={`Pin ${index + 1}: ${author} — ${comment.body}${selectorSuffix(selector)}`}
            data-attribution={comment.author.kind}
            data-pin-selector={selector ?? undefined}
          >
            {index + 1}
          </span>
        );
      })}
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
            {draft.selector === null ? null : (
              <span className="ml-1 normal-case tracking-normal" data-pin-draft-selector={draft.selector}>
                {selectorLabel(draft.selector)}
              </span>
            )}
          </p>
          <textarea
            autoFocus
            value={body}
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void commit();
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
              onClick={() => void commit()}
              disabled={body.trim().length === 0}
              className="rounded-md bg-ink px-2.5 py-1 text-[11px] font-semibold text-paper transition-colors hover:bg-slate-deep active:bg-ink disabled:opacity-40"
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
          onKeyDown={(event) => {
            // The stage is the only place a pin can be placed, so the keyboard gets
            // the same act: Enter or Space drops it at the centre of the mockup.
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            if (draft !== null) return;
            placeDraft(0.5, 0.5);
          }}
          role="button"
          tabIndex={0}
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
  const [mode, setMode] = useState<ViewportChoice>(card.viewport === 'mobile' ? 'mobile' : 'desktop');
  const [mockupState, setMockupState] = useState<SandboxState>('default');
  const [stateError, setStateError] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  // The bridge host reads the newest state at call time, so a request that lands
  // after a snapshot sees the snapshot's values rather than the render's.
  const stateRef = useRef<RoomState>(data.roomState);
  stateRef.current = data.roomState;

  const { writeState, canWriteState } = useRoomActions();
  const scope = useMemo(() => ({ cardId: card.id, roomId: card.roomId }), [card.id, card.roomId]);
  const [selectorPoints, setSelectorPoints] = useState<SelectorPoints>({});
  const selectorClient = useMemo(
    () =>
      new FrameSelectorClient((message) =>
        postToPrototypeFrame(frameRef.current?.contentWindow ?? null, message),
      ),
    [],
  );
  const mountedRef = useRef(true);
  const selectorRequestSeq = useRef(0);
  const commentSelectors = useMemo(
    () =>
      [
        ...new Set(
          data.comments
            .map((comment) => commentSelector(comment))
            .filter((selector): selector is string => selector !== null),
        ),
      ],
    [data.comments],
  );
  const refreshSelectorPoints = useCallback(() => {
    if (commentSelectors.length === 0) {
      setSelectorPoints({});
      return;
    }
    selectorRequestSeq.current += 1;
    const seq = selectorRequestSeq.current;
    void selectorClient.resolve(commentSelectors).then((points) => {
      if (!mountedRef.current || selectorRequestSeq.current !== seq) return;
      setSelectorPoints(points);
    });
  }, [commentSelectors, selectorClient]);
  const capturePinAt = useCallback<CaptureAt>(
    async (x, y) => {
      const captured = await selectorClient.captureAt(x, y);
      return {
        selector: normalizePinSelector(captured.selector),
        x: captured.x,
        y: captured.y,
      };
    },
    [selectorClient],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      selectorClient.dispose();
    };
  }, [selectorClient]);

  useEffect(() => {
    refreshSelectorPoints();
  }, [refreshSelectorPoints, mode, mockupState]);

  // The frame asks once per mount; the cache is keyed by revision so a repaint (a
  // drag, a sibling's state change) never recompiles the same source.
  const compiled = useMemo<(() => Promise<CompiledReply>) | undefined>(() => {
    if (data.compile === null) return undefined;
    const load = data.compile;
    return async () => {
      try {
        const entry = await load();
        if (!entry.outcome.ok) {
          return { ok: false as const, message: entry.outcome.message, lines: entry.outcome.lines };
        }
        return {
          ok: true as const,
          module: entry.outcome.module,
          runtimeSource: entry.runtimeSource,
        };
      } catch (error) {
        // A transport failure is shown as itself: the frame must not claim the
        // prototype is broken when the room was simply unreachable.
        return {
          ok: false as const,
          message: 'this prototype could not be compiled',
          lines: [error instanceof Error ? error.message : 'the room did not answer'],
        };
      }
    };
  }, [data.compile]);

  // One listener per frame answers reads, performs writes, and reports refusals. It
  // is bound to this frame's window, so another window's messages are ignored even
  // if they arrive. The frame is opaque-origin, so its messages carry
  // `origin: 'null'`; see `isPrototypeFrameMessage` for why identity is the pin.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (frame === null) return;
      if (!isPrototypeFrameMessage(event, frame.contentWindow, window.location.origin)) return;
      const message = parsePrototypeMessage(event.data);
      if (message === null) return;
      if (message.type === 'kiln.dom.changed') {
        refreshSelectorPoints();
        return;
      }
      if (selectorClient.handleReply(message)) return;
      if (message.type === 'kiln.selector.captured' || message.type === 'kiln.selector.rects') {
        return;
      }
      const request = message;
      void handlePrototypeRequest(
        {
          scope,
          currentState: () => stateRef.current,
          canWrite: canWriteState,
          write: (name, value) => writeState(scope.cardId, name, value),
          ...(compiled === undefined ? {} : { compiled }),
        },
        request,
      ).then((outcome) => {
        if (outcome.kind !== 'reply') return;
        // A refusal is shown to the human next to the controls, and sent back so the
        // prototype can roll its optimistic value back if it wants to.
        if (outcome.message.type === 'kiln.state.refused' && outcome.message.reason !== 'ready') {
          setStateError(outcome.message.reason);
        }
        postOutcomeToPrototypeFrame(frameRef.current?.contentWindow ?? null, outcome);
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [scope, writeState, canWriteState, compiled, selectorClient, refreshSelectorPoints]);

  // The viewport and mockup state travel into the frame whenever either changes, so
  // a prototype reads them from the bridge instead of from its own URL.
  useEffect(() => {
    postToPrototypeFrame(frameRef.current?.contentWindow ?? null, {
      type: 'kiln.mode',
      state: mockupState,
      viewport: mode,
    });
  }, [mockupState, mode]);

  // A snapshot can change this card's keys; the frame hears about its own only, so a
  // value another card wrote never appears here.
  const previousState = useRef<RoomState>(data.roomState);
  useEffect(() => {
    const before = previousState.current;
    previousState.current = data.roomState;
    const frameWindow = frameRef.current?.contentWindow ?? null;
    if (frameWindow === null) return;
    for (const key of changedKeysFor(scope, data.roomState, before)) {
      const message = stateChangedFor(scope, data.roomState, key);
      if (message !== null) postToPrototypeFrame(frameWindow, message);
    }
  }, [data.roomState, scope]);
  const [pinning, setPinning] = useState(false);
  const [interactive, setInteractivity] = useState(false);
  // The pin whose reverse ripple the human is composing, keyed by comment id.
  const [quoting, setQuoting] = useState<string | null>(null);

  const desktopWidth = card.width;
  const stageWidth = VIEWPORTS.find((choice) => choice.mode === mode)?.width ?? desktopWidth;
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
      <CardHandles />
      <header className="card-header">
        <CardTypeBadge type="prototype" />
        <h2 className="min-w-0 flex-1 truncate font-display text-[16px] font-semibold leading-tight">
          {card.title}
        </h2>
        {data.stale ? <StaleBadge reason={data.staleReason} /> : null}
        <div className="flex items-center gap-1 rounded-md border border-rule bg-paper p-0.5">
          {VIEWPORTS.map((option) => (
            <button
              key={option.mode}
              type="button"
              onClick={() => setMode(option.mode)}
              className={cn(
                'rounded px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.1em] transition-colors',
                mode === option.mode ? 'bg-ink text-paper' : 'text-ink-faint hover:text-ink',
              )}
              aria-pressed={mode === option.mode}
            >
              {option.label}
            </button>
          ))}
        </div>
      </header>

      {/* The four states of one mockup, so a judge sees all of them without editing
          the prototype. The prototype reads this through the bridge. */}
      <div
        className="flex items-center gap-1 border-b border-rule bg-paper px-3 py-1.5"
        role="group"
        aria-label="Mockup state"
      >
        {SANDBOX_STATES.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setMockupState(option)}
            className={cn(
              'rounded px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.1em] transition-colors',
              mockupState === option ? 'bg-accent-soft text-accent' : 'text-ink-faint hover:text-ink',
            )}
            aria-pressed={mockupState === option}
            data-mockup-state={option}
          >
            {option}
          </button>
        ))}
        {stateError === null ? null : (
          <span className="ml-1 truncate text-[10px] text-danger" data-state-error="true">
            {stateError}
          </span>
        )}
      </div>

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
            style={{
              width: stageWidth,
              height:
                tier === 'far'
                  ? 240
                  : data.revisionPending
                    ? prototypeStageHeight(card, tier)
                    : undefined,
            }}
          >
            {data.revisionPending ? (
              <div
                className="grid h-full place-items-center px-4 text-center"
                data-revision-pending="true"
              >
                <p className="text-[11px] leading-relaxed text-ink-faint">
                  Waiting for this card's first revision…
                </p>
              </div>
            ) : (
              <>
                <iframe
                  ref={frameRef}
                  title={`${card.title} live prototype`}
                  srcDoc={sandboxDocument({
                    appOrigin: window.location.origin,
                    cardId: card.id,
                    roomId: card.roomId,
                    html: card.source.html,
                    css: card.source.css,
                    js: card.source.js,
                  })}
                  // `allow-forms` is needed for mockups whose JS handles submit; without
                  // it the browser refuses the submit event entirely. `allow-same-origin`
                  // stays off, so the frame keeps an opaque origin and cannot touch the app.
                  sandbox="allow-scripts allow-forms"
                  className="block w-full bg-white"
                  style={{ height: prototypeStageHeight(card, tier) }}
                  loading="lazy"
                  onLoad={() => refreshSelectorPoints()}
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
                    mode={mode === 'mobile' ? 'mobile' : 'desktop'}
                    pinning={pinning}
                    selectorPoints={selectorPoints}
                    captureAt={capturePinAt}
                    onTogglePinning={() => setPinning(false)}
                  />
                ) : (
                  data.comments.map((comment, index) => {
                    const selector = commentSelector(comment);
                    const position = pinPosition(comment, selectorPoints);
                    const author = attributionText(
                      attributionOf(comment.author, data.sponsors, data.agentLabels),
                    );
                    return (
                      <span
                        key={comment.id}
                        className="pin-marker"
                        style={{ left: `${position.x * 100}%`, top: `${position.y * 100}%` }}
                        title={`${author}: ${comment.body}${selectorSuffix(selector)}`}
                        role="img"
                        aria-label={`Pin ${index + 1}: ${author} — ${comment.body}${selectorSuffix(selector)}`}
                        data-attribution={comment.author.kind}
                        data-pin-selector={selector ?? undefined}
                      >
                        {index + 1}
                      </span>
                    );
                  })
                )}
              </>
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

      {data.comments.length > 0 ? (
        <section
          className="border-t border-rule-soft bg-[#fffdf8] px-3 py-2"
          data-pin-thread="true"
          data-reverse-ripple={promotable.length > 0 ? 'true' : undefined}
        >
          <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
            Pins ({data.comments.length})
            {targetLabel !== null && promotable.length > 0 ? ` · can teach the ${targetLabel}` : ''}
          </p>
          <ul className="mt-1 space-y-1">
            {data.comments.map((comment) => {
              const selector = commentSelector(comment);
              const open = quoting === comment.id;
              const busy = data.reverseBusyCommentId === comment.id;
              const promotableComment = canProposeFromPin(comment);
              const revisionId = comment.anchor.revisionId;
              return (
                <li key={comment.id} className="rounded border border-rule-soft bg-paper px-1.5 py-1">
                  <p className="text-[10.5px] leading-snug text-ink-soft">{comment.body}</p>
                  {selector === null ? null : (
                    <code
                      className="mt-1 inline-block max-w-full truncate rounded bg-paper-deep px-1 py-0.5 font-mono text-[8.5px] text-ink-soft"
                      title={`Anchored to DOM element ${selector}`}
                      data-pin-selector={selector}
                    >
                      {selectorLabel(selector)}
                    </code>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {revisionId === null ? null : (
                      <span className="font-mono text-[8.5px] text-ink-faint">
                        pinned to {data.revisionLabels.get(revisionId) ?? revisionId}
                      </span>
                    )}
                    {promotableComment ? (
                      open ? (
                        <>
                          <button
                            type="button"
                            onClick={() => submitReverse(comment.id)}
                            disabled={busy}
                            className="rounded bg-ink px-1.5 py-0.5 text-[9.5px] font-semibold text-paper transition-colors hover:bg-slate-deep active:bg-ink disabled:opacity-50"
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
                      )
                    ) : null}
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

