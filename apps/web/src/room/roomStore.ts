import {
  ObjectId,
  type Card,
  type CardDelta,
  type RoomId,
  type WsServerEvent,
} from '@kiln/protocol';
import { normalizePinSelector } from '../canvas/pinSelector';
import { applyServerEvent, EMPTY_ROOM_DATA, type RoomData } from './reducer';
import type { RoomTransport, TransportStatus } from './transport';

export interface RoomStoreSnapshot {
  data: RoomData;
  status: TransportStatus;
}

interface PendingMove {
  x: number;
  y: number;
  zIndex: number;
}

export interface RoomStoreOptions {
  /** Room to join once the socket opens; the server answers with a full snapshot. */
  roomId: RoomId;
  /**
   * Agent session labels this client already knows. `AgentActor` carries only the
   * session id, so without this an agent's action could not name its session.
   */
  knownAgentLabels?: ReadonlyMap<string, string>;
}

/**
 * Single owner of room state for the canvas. Server events are authoritative and
 * sequence-guarded (see `applyServerEvent`); local drags apply optimistically and
 * are cleared as soon as the server confirms a newer position for that card.
 */
export class RoomStore {
  private data: RoomData = EMPTY_ROOM_DATA;
  private status: TransportStatus = 'idle';
  private snapshot: RoomStoreSnapshot = { data: this.data, status: this.status };
  private readonly pendingMoves = new Map<string, PendingMove>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribeEvent: () => void;
  private readonly unsubscribeStatus: () => void;

  constructor(
    private readonly transport: RoomTransport,
    private readonly options: RoomStoreOptions,
  ) {
    if (options.knownAgentLabels !== undefined) {
      this.data = { ...this.data, agentLabels: new Map(options.knownAgentLabels) };
    }
    this.unsubscribeEvent = transport.onEvent((event) => this.handleEvent(event));
    this.unsubscribeStatus = transport.onStatus((status) => this.setStatus(status));
  }

  connect(): void {
    this.transport.connect();
  }

  close(): void {
    this.unsubscribeEvent();
    this.unsubscribeStatus();
    this.transport.close();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): RoomStoreSnapshot => this.snapshot;

  /** Optimistic drag: render immediately, tell the server, let it confirm or override. */
  moveCard(objectId: string, x: number, y: number): void {
    const card = this.data.cards.find((candidate) => candidate.id === objectId);
    if (card === undefined) return;
    const zIndex = card.zIndex;
    this.pendingMoves.set(objectId, { x, y, zIndex });
    this.publish();
    this.transport.send({
      type: 'client.moveCard',
      objectId: ObjectId.parse(objectId),
      x,
      y,
      zIndex,
    });
  }

  /**
   * Broadcasts what this client has selected. It rides the `client.cursor` intent,
   * which the server accepts but does not fan out (v1 has no cursor event), so the
   * canvas never claims another browser saw it when it did not.
   */
  shareSelection(x: number, y: number): void {
    this.transport.send({ type: 'client.cursor', roomId: this.options.roomId, x, y });
  }

  pinComment(
    objectId: string,
    x: number,
    y: number,
    body: string,
    selector?: string | null,
  ): void {
    const card = this.data.cards.find((candidate) => candidate.id === objectId);
    if (card === undefined) return;
    const normalized = card.type === 'prototype' ? normalizePinSelector(selector) : null;
    this.transport.send({
      type: 'client.pinComment',
      roomId: card.roomId,
      anchor: {
        x,
        y,
        objectId: card.id,
        revisionId: null,
        ...(normalized === null ? {} : { selector: normalized }),
      },
      body,
      parentCommentId: null,
    });
  }

  /** Render view of a card: the pending drag position wins until the server confirms. */
  cards(): Card[] {
    if (this.pendingMoves.size === 0) return this.data.cards;
    return this.data.cards.map((card) => {
      const pending = this.pendingMoves.get(card.id);
      return pending === undefined ? card : { ...card, x: pending.x, y: pending.y, zIndex: pending.zIndex };
    });
  }

  private handleEvent(event: WsServerEvent): void {
    const previousSeq = this.data.seq;
    this.data = applyServerEvent(this.data, event);
    if (this.data.seq !== previousSeq) {
      this.clearConfirmedMoves(event);
    }
    this.publish();
  }

  /**
   * A newer snapshot or move delta for a card supersedes any local preview for it,
   * so a reconnect that lands an older authoritative position is not overridden by
   * a stale drag the user made before the socket dropped.
   */
  private clearConfirmedMoves(event: WsServerEvent): void {
    if (event.type === 'server.snapshot') {
      this.pendingMoves.clear();
      return;
    }
    if (event.type !== 'server.cardDelta') return;
    const delta: CardDelta = event.delta;
    if (delta.op === 'move') this.pendingMoves.delete(delta.objectId);
    if (delta.op === 'upsert') this.pendingMoves.delete(delta.card.id);
    if (delta.op === 'remove') this.pendingMoves.delete(delta.objectId);
  }

  private setStatus(status: TransportStatus): void {
    if (this.status === status) return;
    const wasOpen = this.status === 'open';
    this.status = status;
    // Joining after every (re)open is what makes reconnect recovery server-driven:
    // the server answers `client.join` with a full snapshot at the current seq.
    if (status === 'open' && !wasOpen) {
      this.transport.send({ type: 'client.join', roomId: this.options.roomId });
    }
    this.publish();
  }

  private publish(): void {
    this.snapshot = { data: this.data, status: this.status };
    for (const listener of this.listeners) listener();
  }
}
