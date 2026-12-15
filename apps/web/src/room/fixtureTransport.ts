import {
  CommentId,
  PinComment,
  type Card,
  type CardDelta,
  type WsClientIntent,
  type WsServerEvent,
} from '@kiln/protocol';
import {
  alexAgent,
  alexHuman,
  alexSponsor,
  fixtureCheckRun,
  fixturePresence,
  fixtureSnapshot,
  fixtureToken,
  ROOM_ID_VALUE,
} from './fixtures';
import type { RoomTransport, TransportStatus } from './transport';

export interface FixtureTransportOptions {
  /** Milliseconds before the snapshot lands; simulates a real round trip. */
  snapshotLatencyMs?: number;
  /** Milliseconds before a delta echoes back. */
  deltaLatencyMs?: number;
}

type Timer = ReturnType<typeof setTimeout>;

/**
 * In-memory stand-in for the room authority server (L04). It speaks the real
 * `WsClientIntent` / `WsServerEvent` wire and applies intents with server-assigned
 * sequences, so the store, reducer and canvas exercise production code paths;
 * only the socket is fake.
 */
export class FixtureRoomTransport implements RoomTransport {
  private readonly snapshotLatencyMs: number;
  private readonly deltaLatencyMs: number;
  private readonly eventSinks = new Set<(event: WsServerEvent) => void>();
  private readonly statusSinks = new Set<(status: TransportStatus) => void>();
  private readonly timers = new Set<Timer>();
  private comments: PinComment[];
  private cards: Card[];
  private seq = 0;
  private connected = false;
  private closedByUser = false;
  private readonly checkRun = fixtureCheckRun();

  constructor(options: FixtureTransportOptions = {}) {
    const snapshot = fixtureSnapshot();
    this.cards = snapshot.cards;
    this.comments = snapshot.comments;
    this.snapshotLatencyMs = options.snapshotLatencyMs ?? 180;
    this.deltaLatencyMs = options.deltaLatencyMs ?? 45;
  }

  connect(): void {
    if (this.connected || this.closedByUser) return;
    this.connected = true;
    this.emitStatus('connecting');
    this.later(this.snapshotLatencyMs, () => {
      if (this.closedByUser) return;
      this.seq += 1;
      this.emit({
        type: 'server.session',
        seq: this.seq,
        actor: alexHuman,
        sponsor: alexSponsor,
        token: fixtureToken(),
      });
      this.emitSnapshot();
      this.seq += 1;
      this.emit({ type: 'server.checkRunRecorded', seq: this.seq, run: this.checkRun });
      this.emitStatus('open');
    });
  }

  close(): void {
    this.closedByUser = true;
    this.connected = false;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.emitStatus('closed');
  }

  send(intent: WsClientIntent): void {
    if (!this.connected) return;
    switch (intent.type) {
      case 'client.moveCard': {
        const delta: CardDelta = {
          op: 'move',
          objectId: intent.objectId,
          x: intent.x,
          y: intent.y,
          zIndex: intent.zIndex,
        };
        // The move only becomes authoritative when the delta is delivered; a socket
        // that drops inside the latency window loses it, exactly like a real one.
        this.later(this.deltaLatencyMs, () => {
          if (this.closedByUser) return;
          this.cards = this.cards.map((card) =>
            card.id === intent.objectId ? { ...card, x: intent.x, y: intent.y, zIndex: intent.zIndex } : card,
          );
          this.seq += 1;
          this.emit({ type: 'server.cardDelta', seq: this.seq, delta });
        });
        return;
      }
      case 'client.pinComment': {
        const now = new Date().toISOString();
        const comment = PinComment.parse({
          id: CommentId.parse(`cmt_${randomSuffix()}`),
          roomId: ROOM_ID_VALUE,
          anchor: intent.anchor,
          author: alexAgent,
          body: intent.body,
          parentCommentId: intent.parentCommentId,
          resolved: false,
          createdAt: now,
          updatedAt: now,
        });
        this.comments = [...this.comments, comment];
        this.later(this.deltaLatencyMs, () => {
          if (this.closedByUser) return;
          this.seq += 1;
          this.emit({ type: 'server.commentPinned', seq: this.seq, comment });
        });
        return;
      }
      case 'client.join':
      case 'client.resync':
        this.later(this.deltaLatencyMs, () => {
          if (!this.closedByUser) this.emitSnapshot();
        });
        return;
      default:
        // Cursor and governance intents need the authority server (L04).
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
    sink(this.connected ? 'connecting' : 'idle');
    return () => {
      this.statusSinks.delete(sink);
    };
  }

  /** Test hook: deliver an event verbatim, including one the store must drop. */
  replay(event: WsServerEvent): void {
    this.emit(event);
  }

  /** Test hook: drop the socket, then resync from a fresh snapshot. */
  simulateDrop(): void {
    this.connected = false;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.emitStatus('reconnecting');
    this.later(this.snapshotLatencyMs, () => {
      if (this.closedByUser) return;
      this.connected = true;
      this.seq += 1;
      this.emitSnapshot();
      this.emitStatus('open');
    });
  }

  private emitSnapshot(): void {
    const snapshot = fixtureSnapshot();
    this.emit({
      type: 'server.snapshot',
      seq: this.seq,
      snapshot: { ...snapshot, seq: this.seq, cards: this.cards, comments: this.comments },
    });
    // Presence joins are their own sequenced events, as the server will send them.
    for (const entry of fixturePresence()) {
      this.seq += 1;
      this.emit({ type: 'server.presence', seq: this.seq, change: 'join', entry });
    }
  }

  private emit(event: WsServerEvent): void {
    for (const sink of this.eventSinks) sink(event);
  }

  private emitStatus(status: TransportStatus): void {
    for (const sink of this.statusSinks) sink(status);
  }

  private later(delayMs: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, delayMs);
    this.timers.add(timer);
  }
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 8).padEnd(4, '0');
}
