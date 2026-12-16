import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { PinComment, PrototypeCard, Sponsor } from '@kiln/protocol';
import {
  fetchCardPreview,
  fetchShareIdentity,
  pinPreviewComment,
  type CardPreview,
  type PreviewFailure,
  type PreviewLink,
} from '../room/previewClient';
import { attributionOf, attributionText } from '../canvas/attribution';
import { sandboxDocument } from '../canvas/sandboxDocument';
import {
  handlePrototypeRequest,
  isPrototypeFrameMessage,
  parsePrototypeMessage,
  postToPrototypeFrame,
} from '../canvas/sandboxBridge';
import { FrameSelectorClient } from '../canvas/frameSelectors';
import {
  commentSelector,
  normalizePinSelector,
  pinPosition,
  selectorLabel,
  selectorSuffix,
  type SelectorPoints,
} from '../canvas/pinSelector';
import { EMPTY_ROOM_STATE } from '@kiln/protocol';
import { CardTypeBadge } from '../canvas/badges';
import { cn } from '../lib/cn';

/**
 * The standalone preview a share link opens: `/p/:roomId/:cardId#t=<share token>`.
 *
 * This is not the studio shrunk to one card — it is the page for someone with no
 * Kiln account and no room to enter: a client, a judge. It shows exactly one card's
 * head revision full-screen, takes pin comments under the guest name the token
 * carries, and refuses every other ambition: no room, no board, no history, no
 * other card, no export. The refusals are not enforced here — the token's own
 * binding enforces them server-side — but this page never offers an act the token
 * cannot perform, so a guest is never handed a button that would only be refused.
 */

const MOBILE_WIDTH = 390;
const TABLET_WIDTH = 768;

const VIEWPORTS = [
  { mode: 'desktop', label: 'Desktop', width: null },
  { mode: 'tablet', label: 'Tablet', width: TABLET_WIDTH },
  { mode: 'mobile', label: 'Mobile', width: MOBILE_WIDTH },
] as const;
type ViewportChoice = (typeof VIEWPORTS)[number]['mode'];

type PreviewPhase =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly preview: CardPreview;
      readonly displayName: string | null;
      /** The guest's own sponsor row, merged into `preview.authors` for naming. */
      readonly guest: Sponsor | null;
    }
  | { readonly kind: 'ended'; readonly reason: string }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

function failurePhase(failure: PreviewFailure): PreviewPhase {
  if (failure.kind === 'unauthenticated' || failure.kind === 'unknown') {
    return { kind: 'ended', reason: failure.message };
  }
  if (failure.kind === 'refused') return { kind: 'refused', reason: failure.message };
  return { kind: 'failed', reason: failure.message };
}

/** One word for one card type, in the page's own vocabulary. */
function kindWord(card: CardPreview['card']): string {
  return card.type;
}

/** The live mockup, with pins as marks on it and a popover to write a new one. */
function PreviewStage({
  card,
  comments,
  authors,
  viewport,
  onPin,
  pinBusy,
}: {
  card: PrototypeCard;
  comments: readonly PinComment[];
  authors: readonly Sponsor[];
  viewport: ViewportChoice;
  onPin(x: number, y: number, body: string, selector?: string | null): void;
  pinBusy: boolean;
}) {
  const [draft, setDraft] = useState<{
    x: number;
    y: number;
    selector: string | null;
    captureId: number;
  } | null>(null);
  const [body, setBody] = useState('');
  // Off by default so the mockup stays interactive; on, a transparent layer over
  // the frame captures the click that places a note (an iframe swallows its own
  // clicks, so the pin cannot be placed on top of a live document otherwise).
  const [pinning, setPinning] = useState(false);
  const [selectorPoints, setSelectorPoints] = useState<SelectorPoints>({});
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const captureSeq = useRef(0);
  const captureRef = useRef<{
    id: number;
    promise: Promise<{ selector: string | null; x: number | null; y: number | null }>;
  } | null>(null);
  const scope = useMemo(() => ({ cardId: card.id, roomId: card.roomId }), [card.id, card.roomId]);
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
          comments
            .map((comment) => commentSelector(comment))
            .filter((selector): selector is string => selector !== null),
        ),
      ],
    [comments],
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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      selectorClient.dispose();
    };
  }, [selectorClient]);

  useEffect(() => {
    refreshSelectorPoints();
  }, [refreshSelectorPoints, viewport]);

  // The frame asks the app what it can give it the moment it mounts. A share token
  // may not call the compile route (that is a room read), so the honest answer is a
  // diagnostic, and the frame falls back to rendering the card's HTML/CSS/JS as the
  // document it is. The channel still has to be answered, or the frame waits five
  // seconds and shows a failure instead of the mockup.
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
          currentState: () => EMPTY_ROOM_STATE,
          // A guest is read-only on everything but pinning: room state is not in the
          // share grant, so a prototype control that tries to write is refused here.
          canWrite: () => false,
          write: () => Promise.reject(new Error('a shared preview is read-only for the prototype state')),
        },
        request,
      ).then((outcome) => {
        if (outcome.kind === 'reply') postToPrototypeFrame(frameRef.current?.contentWindow ?? null, outcome.message);
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [scope, selectorClient, refreshSelectorPoints]);

  const placeDraft = (x: number, y: number) => {
    if (draft !== null) return;
    const id = captureSeq.current + 1;
    captureSeq.current = id;
    setDraft({ x, y, selector: null, captureId: id });
    const promise = selectorClient
      .captureAt(x, y)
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
    if (draft !== null) return;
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
    onPin(x, y, trimmed, selector);
    captureRef.current = null;
    setDraft(null);
    setBody('');
    setPinning(false);
  };

  const width = VIEWPORTS.find((choice) => choice.mode === viewport)?.width ?? card.width;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 justify-center overflow-auto px-6 pb-20 pt-6">
        <div
          ref={stageRef}
          className={cn(
            'relative h-fit min-h-[420px] overflow-hidden rounded-xl border border-rule bg-white shadow-[0_14px_40px_rgb(27_35_48_/_0.10)]',
            viewport === 'mobile' ? 'mx-auto' : '',
          )}
          style={{ width }}
          data-preview-stage="true"
        >
        <iframe
          ref={frameRef}
          title={`${card.title} live preview`}
          srcDoc={sandboxDocument({
            appOrigin: window.location.origin,
            cardId: card.id,
            roomId: card.roomId,
            html: card.source.html,
            css: card.source.css,
            js: card.source.js,
          })}
          sandbox="allow-scripts allow-forms"
          className="block h-full min-h-[420px] w-full bg-white"
          onLoad={() => refreshSelectorPoints()}
        />
        {/* The note layer: off, the mockup is interactive; on, it captures the click
            that drops a pin, because a click inside the frame never reaches the page. */}
        {pinning ? (
          <div
            onClick={handleStageClick}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              placeDraft(0.5, 0.5);
            }}
            role="button"
            tabIndex={0}
            aria-label={`Place a note on ${card.title}`}
            title="Click anywhere to place a note"
            className="absolute inset-0 cursor-crosshair"
            data-pin-layer="true"
          />
        ) : null}
        {comments.map((comment, index) => {
          const selector = commentSelector(comment);
          const position = pinPosition(comment, selectorPoints);
          const author = attributionText(attributionOf(comment.author, authors));
          return (
            <span
              key={comment.id}
              className="pin-marker"
              style={{ left: `${position.x * 100}%`, top: `${position.y * 100}%` }}
              title={`${author}: ${comment.body}${selectorSuffix(selector)}`}
              role="img"
              aria-label={`Note ${index + 1}: ${author} — ${comment.body}${selectorSuffix(selector)}`}
              data-attribution={comment.author.kind}
              data-pin-selector={selector ?? undefined}
            >
              {index + 1}
            </span>
          );
        })}
        {draft !== null ? (
          <>
            <span className="pin-marker is-draft" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}>
              +
            </span>
            <div className="pin-popover" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}>
              <p className="mb-1 font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
                Note · on the {viewport} view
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
                maxLength={4000}
                placeholder="What should change here?"
                aria-label="Your note"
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
                  disabled={body.trim().length === 0 || pinBusy}
                  className="rounded-md bg-ink px-2.5 py-1 text-[11px] font-semibold text-paper transition-colors hover:bg-slate-deep active:bg-ink disabled:opacity-40"
                >
                  {pinBusy ? 'Saving…' : 'Leave note'}
                </button>
              </div>
            </div>
          </>
        ) : null}
        </div>
      </div>
      <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2">
        <button
          type="button"
          onClick={() => setPinning((value) => !value)}
          aria-pressed={pinning}
          className={cn(
            'pointer-events-auto inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-[12px] font-semibold shadow-[0_10px_30px_rgb(27_35_48_/_0.14)] transition-colors',
            pinning
              ? 'border-accent bg-accent-soft text-accent'
              : 'border-rule bg-[#fffdf8]/95 text-ink-soft hover:border-ink-faint',
          )}
          data-pin-toggle="true"
        >
          <span aria-hidden="true">⌖</span>
          {pinning ? 'Click the mockup to place a note' : `Add a note${comments.length > 0 ? ` (${comments.length})` : ''}`}
        </button>
      </div>
    </div>
  );
}

/** The brief, tasks or ended-card body. A preview of a non-prototype is still a review. */
function PreviewArticle({
  preview,
  authors,
  onPin,
  pinBusy,
  pinError,
}: {
  preview: CardPreview;
  authors: readonly Sponsor[];
  onPin(x: number, y: number, body: string, selector?: string | null): void;
  pinBusy: boolean;
  pinError: string | null;
}) {
  const { card, revision } = preview;
  return (
    <div className="min-h-0 flex-1 overflow-auto px-6 py-6">
      <article
        className="mx-auto w-full max-w-[720px] rounded-xl border border-rule bg-[#fffdf8] p-6 shadow-[0_14px_40px_rgb(27_35_48_/_0.08)]"
        data-preview-article="true"
      >
        <header className="flex items-baseline gap-3 border-b border-rule-soft pb-3">
          <CardTypeBadge type={card.type} />
          <h1 className="font-display text-[22px] font-semibold leading-tight text-ink">{card.title}</h1>
          <span className="ml-auto font-mono text-[9.5px] text-ink-faint">
            revision {revision.seq} · {new Date(revision.createdAt).toLocaleDateString()}
          </span>
        </header>
        {card.type === 'brief' ? (
          <div className="mt-4 space-y-4">
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-ink-soft">{card.bodyMarkdown}</p>
            {card.goals.length > 0 ? (
              <section>
                <h2 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">Goals</h2>
                <ul className="mt-1.5 space-y-1">
                  {card.goals.map((item) => (
                    <li key={item.id} className="flex items-start gap-2 text-[12.5px] text-ink-soft">
                      <span className="mt-1 size-1.5 flex-none rounded-full bg-rule" aria-hidden="true" />
                      {item.label}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : card.type === 'tasks' ? (
          <table className="mt-4 w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-rule-soft">
                <th className="py-1.5 pr-3 font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">Task</th>
                <th className="py-1.5 pr-3 font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">Status</th>
                <th className="py-1.5 font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">Owner</th>
              </tr>
            </thead>
            <tbody>
              {card.rows.map((row) => (
                <tr key={row.id} className="border-b border-rule-soft last:border-b-0">
                  <td className="py-2 pr-3 text-[12.5px] text-ink">{row.title}</td>
                  <td className="py-2 pr-3 font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-soft">
                    {row.status}
                  </td>
                  <td className="py-2 text-[11.5px] text-ink-soft">
                    {row.owner === null
                      ? '—'
                      : attributionText(attributionOf(row.owner, authors))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <footer className="mt-6 border-t border-rule-soft pt-3">
          <PinNoteForm onPin={onPin} pinBusy={pinBusy} pinError={pinError} hint={kindWord(card)} />
        </footer>
      </article>
    </div>
  );
}

function PinNoteForm({
  onPin,
  pinBusy,
  pinError,
  hint,
}: {
  onPin(x: number, y: number, body: string, selector?: string | null): void;
  pinBusy: boolean;
  pinError: string | null;
  hint: string;
}) {
  const [body, setBody] = useState('');
  const trimmed = body.trim();
  return (
    <div>
      <p className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">Leave a note</p>
      <textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={2}
        maxLength={4000}
        placeholder="What should change?"
        aria-label={`Your note on this ${hint}`}
        className="mt-1.5 w-full resize-none rounded-md border border-rule bg-white px-2.5 py-2 text-[12.5px] leading-snug text-ink outline-none focus:border-accent"
      />
      <div className="mt-1.5 flex items-center justify-between">
        {pinError === null ? (
          <span className="text-[10.5px] text-ink-faint">signed with your name from the link</span>
        ) : (
          <span className="text-[10.5px] leading-snug text-danger" role="alert" data-pin-error="true">
            {pinError}
          </span>
        )}
        <button
          type="button"
          onClick={() => {
            if (trimmed.length === 0) return;
            onPin(0.5, 0.5, trimmed);
            setBody('');
          }}
          disabled={trimmed.length === 0 || pinBusy}
          className="rounded-md bg-ink px-3 py-1.5 text-[11.5px] font-semibold text-paper transition-colors hover:bg-slate-deep disabled:opacity-40"
        >
          {pinBusy ? 'Saving…' : 'Leave note'}
        </button>
      </div>
    </div>
  );
}

/** A full-screen page that says why the card cannot be reviewed, and nothing else. */
function EndedPage({ phase, cardId }: { phase: PreviewPhase & { readonly kind: 'ended' | 'refused' | 'failed' }; cardId: string }) {
  return (
    <div className="grid h-full place-items-center bg-paper px-6" data-preview-ended="true">
      <div className="max-w-[420px] rounded-2xl border border-rule bg-[#fffdf8] p-7 text-center shadow-[0_18px_50px_rgb(27_35_48_/_0.10)]">
        <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">Shared preview</p>
        <h1 className="mt-1.5 font-display text-[22px] font-semibold leading-tight text-ink">
          {phase.kind === 'ended' ? 'This link has ended' : phase.kind === 'refused' ? 'This link cannot open this card' : 'This preview could not load'}
        </h1>
        <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">{phase.reason}</p>
        <p className="mt-4 font-mono text-[9.5px] text-ink-faint">
          card {cardId} · the board's owner can share a fresh link
        </p>
      </div>
    </div>
  );
}

/**
 * The page a share link opens. It is mounted by `main.tsx` before the studio, so it
 * shares no state with it: no room store, no session, no socket. Its only inputs
 * are the URL and the share token, which is why a guest browser touching this page
 * never becomes a room participant in any sense.
 */
export function SharePreviewApp({
  link,
  token,
  origin,
}: {
  link: PreviewLink;
  token: string;
  /** Empty means same-origin through the dev proxy. */
  origin: string;
}) {
  const [phase, setPhase] = useState<PreviewPhase>({ kind: 'loading' });
  const [viewport, setViewport] = useState<ViewportChoice>('desktop');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [notes, setNotes] = useState<readonly PinComment[] | null>(null);
  // The fetchers are resolved once per mount; a reload re-runs them, a re-render does not.
  const fetchers = useMemo(
    () => ({
      fetchImpl: (input: string, init?: RequestInit) => window.fetch(input, init),
      origin,
    }),
    [origin],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // The token's own binding is the page's first read: it says who the guest is
        // and which card the link may open, before any card content moves. An ended
        // link stops here, so the page never renders a card it cannot review.
        const identity = await fetchShareIdentity({ token, ...fetchers });
        if (cancelled) return;
        if (identity === null) {
          setPhase({ kind: 'ended', reason: 'this preview link has ended' });
          return;
        }
        if (identity.objectId !== link.cardId) {
          // The token names one card and the path names another: the honest answer is
          // a refusal, not a redirect that would quietly widen what the link opens.
          setPhase({ kind: 'refused', reason: 'this link opens a different card than the one in its address' });
          return;
        }
        const preview = await fetchCardPreview({ link, token, ...fetchers });
        if (cancelled) return;
        setNotes(preview.comments);
        setPhase({ kind: 'ready', preview, displayName: identity.displayName, guest: identity.sponsor });
      } catch (error) {
        if (cancelled) return;
        const failure: PreviewFailure =
          error instanceof Error && error.name === 'PreviewFailure'
            ? (error as PreviewFailure)
            : {
                kind: 'server',
                message: error instanceof Error ? error.message : 'the preview could not load',
                name: 'PreviewFailure',
              };
        setPhase(failurePhase(failure));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [link, token, fetchers]);

  const onPin = (x: number, y: number, body: string, selector?: string | null) => {
    if (phase.kind !== 'ready') return;
    const revisionId = phase.preview.revision.revisionId;
    setPinBusy(true);
    setPinError(null);
    void pinPreviewComment({ link, token, pin: { x, y, revisionId, selector }, body, ...fetchers })
      .then((comment) => {
        setNotes((current) => [...(current ?? []), comment]);
      })
      .catch((error: unknown) => {
        const failure = error as PreviewFailure;
        setPinError(failure.message);
        // An ended link cannot take further notes; the page says so at the top too.
        if (failure.kind === 'unauthenticated') {
          setPhase({ kind: 'ended', reason: failure.message });
        }
      })
      .finally(() => setPinBusy(false));
  };

  const header = (
    <header className="flex flex-none items-center gap-4 border-b border-rule bg-[#fbf8f1] px-5 py-2.5">
      <div className="flex items-center gap-2.5">
        <span className="grid size-7 place-items-center rounded-md bg-ink font-display text-[15px] font-semibold text-paper">
          K
        </span>
        <div className="leading-tight">
          <h1 className="font-display text-[15px] font-semibold">
            {phase.kind === 'ready' ? phase.preview.card.title : 'Shared preview'}
          </h1>
          <p className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">
            shared preview · {phase.kind === 'ready' ? kindWord(phase.preview.card) : 'one card'}
          </p>
        </div>
      </div>
      <div className="mx-1 h-6 w-px bg-rule" />
      {phase.kind === 'ready' ? (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-soft px-2.5 py-1 text-[11px] font-semibold text-ok">
          <span className="size-1.5 rounded-full bg-ok" />
          revision {phase.preview.revision.seq}
        </span>
      ) : null}
      {phase.kind === 'ready' && phase.displayName !== null ? (
        <span
          className="hidden items-center gap-1 rounded-full border border-rule bg-white px-2 py-0.5 md:inline-flex"
          title="You are reviewing as the name this link was made for"
        >
          <span className="font-mono text-[8.5px] uppercase tracking-[0.12em] text-ink-faint">you</span>
          {phase.displayName}
        </span>
      ) : null}
      <span className="ml-auto font-mono text-[9.5px] text-ink-faint">
        {notes === null ? '…' : `${notes.length} note${notes.length === 1 ? '' : 's'}`}
      </span>
      {phase.kind === 'ready' && phase.preview.card.type === 'prototype' ? (
        <div className="flex items-center gap-1 rounded-md border border-rule bg-paper p-0.5">
          {VIEWPORTS.map((option) => (
            <button
              key={option.mode}
              type="button"
              onClick={() => setViewport(option.mode)}
              className={cn(
                'rounded px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.1em] transition-colors',
                viewport === option.mode ? 'bg-ink text-paper' : 'text-ink-faint hover:text-ink',
              )}
              aria-pressed={viewport === option.mode}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </header>
  );

  if (phase.kind === 'loading') {
    return (
      <div className="flex h-full flex-col bg-paper text-ink">
        {header}
        <div className="grid flex-1 place-items-center">
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint" role="status">
            opening the shared preview…
          </p>
        </div>
      </div>
    );
  }

  if (phase.kind !== 'ready') {
    return (
      <div className="flex h-full flex-col bg-paper text-ink">
        {header}
        <EndedPage phase={phase} cardId={link.cardId} />
      </div>
    );
  }

  const { card } = phase.preview;
  const shownComments = notes ?? phase.preview.comments;
  // The guest's own sponsor may not be in the preview's author list yet: the list
  // was built from the head revision and the comments that existed when the page
  // loaded, and a note pinned just now is signed by this guest. Without this the
  // note they just left would read "Unknown sponsor".
  const authors =
    phase.guest === null || phase.preview.authors.some((author) => author.id === phase.guest?.id)
      ? phase.preview.authors
      : [...phase.preview.authors, phase.guest];

  return (
    <div className="flex h-full flex-col bg-paper text-ink">
      {header}
      {card.type === 'prototype' ? (
        <PreviewStage
          card={card}
          comments={shownComments}
          authors={authors}
          viewport={viewport}
          onPin={onPin}
          pinBusy={pinBusy}
        />
      ) : (
        <PreviewArticle preview={phase.preview} authors={authors} onPin={onPin} pinBusy={pinBusy} pinError={pinError} />
      )}
      {/* The notes of this card, and only them: a review thread for one card,
          not a room surface. Rendered inside the stage as pins and listed here as text. */}
      <aside className="flex max-h-[240px] flex-none flex-col overflow-auto border-t border-rule bg-[#fbf8f1] px-5 py-3">
        <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-faint">
          Review notes · {shownComments.length}
        </p>
        {shownComments.length === 0 ? (
          <p className="mt-1 text-[11.5px] text-ink-soft" data-notes-empty="true">
            No notes yet. Click the {card.type === 'prototype' ? 'mockup' : 'card'} to leave the first one.
          </p>
        ) : (
          <ol className="mt-1.5 space-y-1.5">
            {shownComments.map((comment, index) => (
              <li key={comment.id} className="flex items-start gap-2" data-note-body={comment.body}>
                <span className="mt-0.5 grid size-4 flex-none place-items-center rounded-full border border-rule bg-white font-mono text-[8.5px] text-ink-soft">
                  {index + 1}
                </span>
                <span className="text-[11.5px] leading-snug text-ink-soft">
                  <span className="font-semibold text-ink">
                    {attributionText(attributionOf(comment.author, authors))}
                  </span>{' '}
                  — {comment.body}
                  {commentSelector(comment) === null ? null : (
                    <code
                      className="ml-1.5 inline-block max-w-full truncate rounded bg-paper-deep px-1 py-0.5 font-mono text-[8.5px] text-ink-soft align-middle"
                      title={`Anchored to DOM element ${commentSelector(comment)}`}
                      data-pin-selector={commentSelector(comment) ?? undefined}
                    >
                      {selectorLabel(commentSelector(comment) ?? '')}
                    </code>
                  )}
                </span>
              </li>
            ))}
          </ol>
        )}
        {pinError !== null ? (
          <p className="mt-1.5 text-[10.5px] leading-snug text-danger" role="alert">
            {pinError}
          </p>
        ) : null}
      </aside>
    </div>
  );
}
