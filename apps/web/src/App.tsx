import { useMemo, useState, useSyncExternalStore } from 'react';
import { openRoom, type BootstrappedRoom } from './room/bootstrap';
import { CanvasShell } from './canvas/CanvasShell';
import { presenceLabel } from './canvas/projection';
import { sponsorInitials } from './canvas/badges';
import type { RoomActions } from './canvas/context';
import { LocalHubTransport } from './room/localHubTransport';
import { RoomStore } from './room/roomStore';
import { ServerRoomTransport } from './room/serverTransport';
import { ConnectAgentModal } from './ui/ConnectAgentModal';
import { useMountEffect } from './lib/useMountEffect';
import { cn } from './lib/cn';

/** Base origin of the room authority; empty means same-origin through the dev proxy. */
const ROOM_SERVER_ORIGIN: string = import.meta.env.VITE_ROOM_SERVER_ORIGIN ?? '';
/** `local` keeps the canvas usable with no server; `server` (default) uses the authority. */
const ROOM_MODE: 'server' | 'local' = import.meta.env.VITE_ROOM_MODE === 'local' ? 'local' : 'server';
const MCP_URL = `${ROOM_SERVER_ORIGIN === '' ? window.location.origin : ROOM_SERVER_ORIGIN}/mcp`;

interface BootState {
  phase: 'connecting' | 'ready' | 'failed';
  room: BootstrappedRoom | null;
  store: RoomStore | null;
  error: string | null;
}

/**
 * Opening the board is one server round trip: create the demo room over REST, then
 * subscribe to it over the room WebSocket. The snapshot that arrives is the whole
 * board, so no client-side seed data can drift from the authority.
 */
function useRoomBoot(): BootState {
  const [state, setState] = useState<BootState>({ phase: 'connecting', room: null, store: null, error: null });

  useMountEffect(() => {
    let cancelled = false;
    let opened: RoomStore | null = null;

    async function boot(): Promise<void> {
      try {
        if (ROOM_MODE === 'local') {
          const local = new LocalHubTransport();
          const localStore = new RoomStore(local, { roomId: 'room_kiln01' as never });
          localStore.connect();
          opened = localStore;
          if (!cancelled) setState({ phase: 'ready', room: null, store: localStore, error: null });
          return;
        }
        const room = await openRoom({ origin: ROOM_SERVER_ORIGIN });
        if (cancelled) return;
        const transport = new ServerRoomTransport({ roomId: room.roomId, token: room.ownerToken });
        const store = new RoomStore(transport, { roomId: room.roomId });
        store.connect();
        opened = store;
        setState({ phase: 'ready', room, store, error: null });
      } catch (error) {
        if (cancelled) return;
        setState({
          phase: 'failed',
          room: null,
          store: null,
          error: error instanceof Error ? error.message : 'could not reach the room server',
        });
      }
    }

    void boot();
    return () => {
      cancelled = true;
      opened?.close();
    };
  });

  return state;
}

const STATUS_COPY: Record<string, string> = {
  idle: 'idle',
  connecting: 'connecting',
  open: 'live',
  reconnecting: 'reconnecting',
  closed: 'offline',
};

const EMPTY_SNAPSHOT = {
  data: {
    seq: 0,
    room: null,
    sponsors: [],
    cards: [],
    revisions: [],
    proposals: [],
    comments: [],
    edges: [],
    stale: [],
    decisions: [],
    presence: [],
    checkRuns: [],
    session: null,
    error: null,
  },
  status: 'connecting' as const,
};

export default function App() {
  const boot = useRoomBoot();
  const store = boot.store;
  const snapshot = useSyncExternalStore(
    store === null ? () => () => {} : store.subscribe,
    store === null ? () => EMPTY_SNAPSHOT : store.getSnapshot,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  const [invited, setInvited] = useState(false);

  const actions = useMemo<RoomActions>(
    () => ({
      pinComment: (cardId, x, y, body) => store?.pinComment(cardId, x, y, body),
      moveCard: (cardId, x, y) => store?.moveCard(cardId, x, y),
      focusCard: (cardId) => setSelectedId(cardId),
    }),
    [store],
  );

  const data = snapshot.data;
  const selectedCard = data.cards.find((card) => card.id === selectedId) ?? null;
  const live = snapshot.status === 'open';

  const agentToken =
    boot.room === null
      ? null
      : { token: boot.room.agentScopedToken, bearer: boot.room.agentToken };

  return (
    <div className="flex h-full flex-col bg-paper text-ink">
      <header className="flex flex-none items-center gap-4 border-b border-rule bg-[#fbf8f1] px-5 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="grid size-7 place-items-center rounded-md bg-ink font-display text-[15px] font-semibold text-paper">
            K
          </span>
          <div className="leading-tight">
            <h1 className="font-display text-[15px] font-semibold">{data.room?.name ?? 'Loading room'}</h1>
            <p className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">
              spatial studio · {data.cards.length} cards
            </p>
          </div>
        </div>

        <div className="mx-1 h-6 w-px bg-rule" />

        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold',
              live ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
            )}
            title={ROOM_MODE === 'local' ? 'Local hub — no room server' : `Room server ${ROOM_SERVER_ORIGIN || window.location.origin}`}
          >
            <span className={cn('size-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn animate-pulse')} />
            {boot.phase === 'failed' ? 'server unreachable' : (STATUS_COPY[snapshot.status] ?? snapshot.status)}
          </span>
          <span className="hidden text-[11px] text-ink-faint sm:inline">
            {presenceLabel(Math.max(0, data.presence.length - 1))}
          </span>
        </div>

        <div className="ml-auto flex items-center gap-2">
          {data.presence.slice(0, 4).map((entry) => {
            const sponsor = data.sponsors.find((candidate) => candidate.id === entry.actor.sponsorId);
            return (
              <span
                key={`${entry.actor.kind}-${entry.displayName}`}
                className="grid size-6 place-items-center rounded-full border-2 border-[#fbf8f1] text-[8.5px] font-semibold text-white"
                style={{ backgroundColor: sponsor?.color ?? '#46505f' }}
                title={`${entry.displayName}${entry.actor.kind === 'agent' ? ' (agent)' : ''}`}
              >
                {sponsorInitials(entry.displayName)}
              </span>
            );
          })}
          <button
            type="button"
            onClick={() => {
              const link = boot.room?.joinLink;
              if (link === undefined) return;
              void navigator.clipboard.writeText(link).then(
                () => setInvited(true),
                () => setInvited(false),
              );
            }}
            disabled={boot.room === null}
            title={boot.room?.joinLink ?? 'Room link is not ready yet'}
            className="rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft transition-colors hover:border-ink-faint disabled:opacity-40"
          >
            {invited ? 'Link copied' : 'Copy room link'}
          </button>
          <button
            type="button"
            onClick={() => setAgentOpen(true)}
            className="rounded-lg border border-ink bg-ink px-3 py-1.5 text-[11.5px] font-semibold text-paper transition-colors hover:bg-slate-deep"
          >
            Connect my agent
          </button>
        </div>
      </header>

      <main className="relative min-h-0 flex-1">
        <CanvasShell snapshot={snapshot} actions={actions} onSelect={setSelectedId} />

        <aside className="pointer-events-none absolute left-4 top-4 w-[264px] rounded-xl border border-rule bg-[#fffdf8]/95 p-3.5 shadow-[0_10px_30px_rgb(27_35_48_/_0.08)] backdrop-blur">
          <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-faint">Selection</p>
          {selectedCard === null ? (
            <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft">
              Click a card to inspect it. Drag the board to pan; scroll to zoom.
            </p>
          ) : (
            <div className="mt-1.5">
              <p className="font-display text-[15px] font-semibold leading-tight">{selectedCard.title}</p>
              <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.12em] text-ink-faint">
                {selectedCard.type} · {Math.round(selectedCard.x)},{Math.round(selectedCard.y)}
              </p>
              <p className="mt-2 text-[11.5px] leading-relaxed text-ink-soft">
                {selectedCard.type === 'prototype'
                  ? `${selectedCard.checkBar.length} live checks · ${data.comments.filter((comment) => comment.anchor.objectId === selectedCard.id).length} pins`
                  : selectedCard.type === 'brief'
                    ? `${selectedCard.goals.length} goals · ${selectedCard.openQuestions.length} open questions`
                    : `${selectedCard.rows.length} tasks · ${selectedCard.rows.filter((row) => row.status === 'done').length} done`}
              </p>
            </div>
          )}
          {boot.error !== null ? (
            <p className="mt-2 rounded-md bg-danger-soft px-2 py-1.5 text-[10.5px] leading-relaxed text-danger">
              {boot.error} — start the room server or set VITE_ROOM_MODE=local.
            </p>
          ) : null}
          {data.error !== null ? (
            <p className="mt-2 rounded-md bg-danger-soft px-2 py-1 text-[10.5px] text-danger">{data.error.message}</p>
          ) : null}
        </aside>

        <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-rule bg-[#fffdf8]/95 px-3.5 py-1.5 text-[10.5px] text-ink-faint shadow-sm backdrop-blur">
          drag to pan · scroll to zoom · click a card to inspect · <kbd>⌘</kbd>+scroll to zoom fast
        </div>
      </main>

      {agentOpen ? (
        <ConnectAgentModal token={agentToken} mcpUrl={MCP_URL} onClose={() => setAgentOpen(false)} />
      ) : null}
    </div>
  );
}
