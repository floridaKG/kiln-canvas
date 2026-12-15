import { useMemo, useState, useSyncExternalStore } from 'react';
import { RoomId, type RoomId as RoomIdType } from '@kiln/protocol';
import { CanvasShell } from './canvas/CanvasShell';
import { presenceLabel } from './canvas/projection';
import { sponsorInitials } from './canvas/badges';
import type { RoomActions } from './canvas/context';
import { LocalHubTransport } from './room/localHubTransport';
import { RoomStore } from './room/roomStore';
import { webSocketTransport } from './room/transport';
import { ConnectAgentModal } from './ui/ConnectAgentModal';
import { cn } from './lib/cn';

const ROOM_WS_URL: string | undefined = import.meta.env.VITE_ROOM_WS_URL;
const ROOM_ID: RoomIdType = RoomId.parse('room_kiln01');
const MCP_URL = `${ROOM_WS_URL === undefined ? 'http://localhost:8787' : ROOM_WS_URL.replace(/^ws/, 'http').replace(/\/ws$/, '')}/mcp`;

function buildStore(): RoomStore {
  const transport = ROOM_WS_URL === undefined ? new LocalHubTransport() : webSocketTransport(ROOM_WS_URL);
  const store = new RoomStore(transport, { roomId: ROOM_ID });
  store.connect();
  return store;
}

const store = buildStore();

const STATUS_COPY: Record<string, string> = {
  idle: 'idle',
  connecting: 'connecting',
  open: 'live',
  reconnecting: 'reconnecting',
  closed: 'offline',
};

export default function App() {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);

  const actions = useMemo<RoomActions>(
    () => ({
      pinComment: (cardId, x, y, body) => store.pinComment(cardId, x, y, body),
      moveCard: (cardId, x, y) => store.moveCard(cardId, x, y),
      focusCard: (cardId) => setSelectedId(cardId),
    }),
    [],
  );

  const data = snapshot.data;
  const session = data.session;
  const selectedCard = data.cards.find((card) => card.id === selectedId) ?? null;
  const live = snapshot.status === 'open';

  const agentToken = session === null ? null : { token: session.token, bearer: `kiln_${session.token.tokenId}` };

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
            title={ROOM_WS_URL === undefined ? 'Local two-tab hub (no room server yet)' : ROOM_WS_URL}
          >
            <span className={cn('size-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn animate-pulse')} />
            {STATUS_COPY[snapshot.status] ?? snapshot.status}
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
