import type { WsClientIntent, WsServerEvent } from '@kiln/protocol';

/** Bidirectional wire the room store speaks; the fixture and the real WS client both implement it. */
export interface RoomTransport {
  connect(): void;
  close(): void;
  send(intent: WsClientIntent): void;
  /** Registers the server-event sink; returns an unsubscribe. */
  onEvent(sink: (event: WsServerEvent) => void): () => void;
  /** Registers a connection-state sink; returns an unsubscribe. */
  onStatus(sink: (status: TransportStatus) => void): () => void;
}

export type TransportStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface BackoffOptions {
  initialMs: number;
  maxMs: number;
  multiplier: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { initialMs: 400, maxMs: 8000, multiplier: 2 };

export interface SocketHandlers {
  open: (() => void) | null;
  message: ((data: string) => void) | null;
  close: (() => void) | null;
}

/** The slice of `WebSocket` the transport needs, so tests can substitute a fake. */
export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readonly handlers: SocketHandlers;
}

export type SocketFactory = () => SocketLike;

/** Adapts a real `WebSocket` to the socket seam the transport tests substitute. */
export function adaptWebSocket(ws: WebSocket): SocketLike {
  const handlers: SocketHandlers = { open: null, message: null, close: null };
  ws.onopen = () => handlers.open?.();
  ws.onmessage = (event: MessageEvent) => {
    if (typeof event.data === 'string') handlers.message?.(event.data);
  };
  ws.onclose = () => handlers.close?.();
  ws.onerror = () => {
    // A close always follows in WebSocket semantics; the close handler reconnects.
  };
  return {
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
    handlers,
  };
}

/**
 * WebSocket transport with exponential backoff. The room store stays unaware of
 * connection state: it gets status changes and events, and re-syncs from the
 * snapshot the server sends on every (re)connect.
 */
export class WsRoomTransport implements RoomTransport {
  private socket: SocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private nextDelayMs: number;
  private open = false;
  private closedByUser = false;
  private readonly eventSinks = new Set<(event: WsServerEvent) => void>();
  private readonly statusSinks = new Set<(status: TransportStatus) => void>();

  constructor(
    private readonly factory: SocketFactory,
    private readonly backoff: BackoffOptions = DEFAULT_BACKOFF,
  ) {
    this.nextDelayMs = backoff.initialMs;
  }

  get isOpen(): boolean {
    return this.socket !== null && this.open;
  }

  connect(): void {
    if (this.closedByUser || this.socket !== null || this.reconnectTimer !== null) return;
    this.emitStatus('connecting');
    let socket: SocketLike;
    try {
      socket = this.factory();
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    this.open = false;
    socket.handlers.open = () => {
      this.open = true;
      this.nextDelayMs = this.backoff.initialMs;
      this.emitStatus('open');
    };
    socket.handlers.message = (raw) => this.handleMessage(raw);
    socket.handlers.close = () => {
      this.socket = null;
      this.open = false;
      if (this.closedByUser) return;
      this.emitStatus('reconnecting');
      this.scheduleReconnect();
    };
  }

  send(intent: WsClientIntent): void {
    if (!this.isOpen) return;
    try {
      this.socket?.send(JSON.stringify(intent));
    } catch {
      // The close handler owns recovery; a failed send is not fatal on its own.
    }
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.close();
    this.socket = null;
    this.open = false;
    this.emitStatus('closed');
  }

  onEvent(sink: (event: WsServerEvent) => void): () => void {
    this.eventSinks.add(sink);
    return () => {
      this.eventSinks.delete(sink);
    };
  }

  onStatus(sink: (status: TransportStatus) => void): () => void {
    this.statusSinks.add(sink);
    sink(this.currentStatus());
    return () => {
      this.statusSinks.delete(sink);
    };
  }

  private currentStatus(): TransportStatus {
    if (this.closedByUser) return 'closed';
    if (this.isOpen) return 'open';
    return this.reconnectTimer === null ? 'idle' : 'reconnecting';
  }

  private handleMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isWsServerEvent(parsed)) return;
    for (const sink of this.eventSinks) sink(parsed);
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    const delay = this.nextDelayMs;
    this.nextDelayMs = Math.min(this.nextDelayMs * this.backoff.multiplier, this.backoff.maxMs);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private emitStatus(status: TransportStatus): void {
    for (const sink of this.statusSinks) sink(status);
  }
}

export function webSocketTransport(url: string): WsRoomTransport {
  return new WsRoomTransport(() => adaptWebSocket(new WebSocket(url)));
}

/**
 * Narrow runtime guard on the server's event discriminant. The store re-validates
 * payloads through the protocol schemas at the trust boundary; this only decides
 * which event family arrived, so malformed JSON never reaches the reducer.
 */
function isWsServerEvent(value: unknown): value is WsServerEvent {
  if (typeof value !== 'object' || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return (
    typeof type === 'string' &&
    (type === 'server.session' ||
      type === 'server.snapshot' ||
      type === 'server.presence' ||
      type === 'server.cardDelta' ||
      type === 'server.revisionLanded' ||
      type === 'server.proposalCreated' ||
      type === 'server.commentPinned' ||
      type === 'server.trialRecorded' ||
      type === 'server.checkRunRecorded' ||
      type === 'server.error')
  );
}
