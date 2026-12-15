import {
  Card,
  CommentId,
  PinComment,
  type WsClientIntent,
  type WsServerEvent,
} from '@kiln/protocol';
import {
  alexHuman,
  alexSponsor,
  fixtureCheckRun,
  fixturePresence,
  fixtureSnapshot,
  fixtureToken,
  ROOM_ID_VALUE,
} from './fixtures';
import type { RoomTransport, TransportStatus } from './transport';

interface HubDatabase {
  seq: number;
  cards: Card[];
  comments: PinComment[];
}

const STORAGE_KEY = 'kiln.fixture.room.v1';
const CHANNEL_NAME = 'kiln.fixture.room';

function seedDatabase(): HubDatabase {
  const snapshot = fixtureSnapshot();
  return { seq: 1, cards: snapshot.cards, comments: snapshot.comments };
}

/**
 * Browser-local authority for the demo before `apps/server` (L04) is wired in.
 * Room state lives in `localStorage`, and a `BroadcastChannel` fans changes out to
 * every open tab, so two windows really do share one room: a drag in one lands in
 * the other, and a refresh recovers from the same store. It applies the same
 * `WsClientIntent` intents and emits the same `WsServerEvent` events as the real
 * socket, so swapping in `WsRoomTransport` changes only this file's wiring.
 */
export class LocalHubTransport implements RoomTransport {
  private readonly eventSinks = new Set<(event: WsServerEvent) => void>();
  private readonly statusSinks = new Set<(status: TransportStatus) => void>();
  private channel: BroadcastChannel | null = null;
  private connected = false;
  private closedByUser = false;
  private readonly tabId = Math.random().toString(36).slice(2, 10);

  connect(): void {
    if (this.connected || this.closedByUser) return;
    this.connected = true;
    this.emitStatus('connecting');
    this.channel = new BroadcastChannel(CHANNEL_NAME);
    this.channel.onmessage = (message: MessageEvent) => {
      const data = message.data;
      if (typeof data !== 'object' || data === null) return;
      const sender = (data as { sender?: unknown }).sender;
      if (sender === this.tabId) return;
      this.emitSnapshot('open');
    };
    queueMicrotask(() => {
      if (this.closedByUser) return;
      this.seqFromSession();
      this.emitSnapshot('open');
    });
  }

  close(): void {
    this.closedByUser = true;
    this.connected = false;
    this.channel?.close();
    this.channel = null;
    this.emitStatus('closed');
  }

  send(intent: WsClientIntent): void {
    if (!this.connected) return;
    const database = this.read();
    switch (intent.type) {
      case 'client.moveCard': {
        database.cards = database.cards.map((card) =>
          card.id === intent.objectId ? { ...card, x: intent.x, y: intent.y, zIndex: intent.zIndex } : card,
        );
        this.commit(database);
        return;
      }
      case 'client.pinComment': {
        const now = new Date().toISOString();
        const comment = PinComment.parse({
          id: CommentId.parse(`cmt_${randomSuffix()}`),
          roomId: ROOM_ID_VALUE,
          anchor: intent.anchor,
          author: alexHuman,
          body: intent.body,
          parentCommentId: intent.parentCommentId,
          resolved: false,
          createdAt: now,
          updatedAt: now,
        });
        database.comments = [...database.comments, comment];
        this.commit(database);
        return;
      }
      case 'client.join':
      case 'client.resync':
        this.emitSnapshot(this.connected ? 'open' : 'connecting');
        return;
      default:
        return;
    }
  }

  onEvent(sink: (event: WsServerEvent) => void): () => void {
    this.eventSinks.add(sink);
    return () => {
      this.eventSinks.delete(sink);
    };
  }

  onStatus(sink: (status: TransportStatus) => void): () => void {
    this.statusSinks.add(sink);
    sink(this.connected ? 'open' : 'idle');
    return () => {
      this.statusSinks.delete(sink);
    };
  }

  /** Test hook: reload the room from the shared store, as a refresh would. */
  reload(): void {
    this.emitSnapshot(this.connected ? 'open' : 'idle');
  }

  /** Test hook: drop and re-open the channel, as a reconnect would. */
  simulateDrop(): void {
    this.channel?.close();
    this.connected = false;
    this.emitStatus('reconnecting');
    this.channel = new BroadcastChannel(CHANNEL_NAME);
    this.channel.onmessage = (message: MessageEvent) => {
      const sender = (message.data as { sender?: unknown } | null)?.sender;
      if (sender === this.tabId) return;
      this.emitSnapshot('open');
    };
    this.connected = true;
    queueMicrotask(() => {
      if (this.closedByUser) return;
      this.emitSnapshot('open');
    });
  }

  private seqFromSession(): void {
    this.emit({
      type: 'server.session',
      seq: this.read().seq,
      actor: alexHuman,
      sponsor: alexSponsor,
      token: fixtureToken(),
    });
  }

  private read(): HubDatabase {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw === null) {
        const seed = seedDatabase();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(seed));
        return seed;
      }
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) return seedDatabase();
      const candidate = parsed as Partial<HubDatabase>;
      return {
        seq: typeof candidate.seq === 'number' ? candidate.seq : 1,
        cards: Card.array().parse(candidate.cards ?? []),
        comments: PinComment.array().parse(candidate.comments ?? []),
      };
    } catch {
      return seedDatabase();
    }
  }

  private commit(database: HubDatabase): void {
    const next: HubDatabase = { ...database, seq: database.seq + 1 };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Private-mode storage failures fall back to in-memory state for this tab.
    }
    this.channel?.postMessage({ sender: this.tabId, seq: next.seq });
    this.emitSnapshot('open');
  }

  private emitSnapshot(status: TransportStatus): void {
    const database = this.read();
    // Each event carries its own monotonically increasing seq, so the store's
    // ordering guard accepts the snapshot and then every presence join.
    let seq = database.seq + 1;
    this.emit({
      type: 'server.snapshot',
      seq,
      snapshot: {
        ...fixtureSnapshot(),
        seq,
        cards: database.cards,
        comments: database.comments,
      },
    });
    seq += 1;
    this.emit({ type: 'server.checkRunRecorded', seq, run: fixtureCheckRun() });
    for (const entry of fixturePresence()) {
      seq += 1;
      this.emit({ type: 'server.presence', seq, change: 'join', entry });
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...database, seq }));
    } catch {
      // A failed seq write only risks a dropped event on the next read.
    }
    this.emitStatus(status);
  }

  private emit(event: WsServerEvent): void {
    for (const sink of this.eventSinks) sink(event);
  }

  private emitStatus(status: TransportStatus): void {
    for (const sink of this.statusSinks) sink(status);
  }
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 8).padEnd(4, '0');
}
