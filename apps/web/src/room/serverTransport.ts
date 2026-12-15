import type { WsClientIntent, WsServerEvent } from '@kiln/protocol';
import {
  adaptWebSocket,
  DEFAULT_BACKOFF,
  WsRoomTransport,
  type BackoffOptions,
  type RoomTransport,
  type TransportStatus,
} from './transport';

export interface ServerTransportOptions {
  /** Base origin for the socket, e.g. `ws://127.0.0.1:8787`; empty = same origin. */
  origin?: string;
  roomId: string;
  token: string;
  backoff?: BackoffOptions;
}

/**
 * The production transport: the room authority's WebSocket endpoint. The server
 * sends `server.session` + a full `server.snapshot` on connect and on every
 * reconnect, so recovery is server-driven. The bearer goes in the query string
 * because a browser cannot set an Authorization header on a WebSocket, and the
 * server accepts exactly that form.
 */
export class ServerRoomTransport implements RoomTransport {
  private readonly inner: WsRoomTransport;
  readonly roomId: string;
  readonly token: string;

  constructor(options: ServerTransportOptions) {
    this.roomId = options.roomId;
    this.token = options.token;
    const base =
      options.origin ?? `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`;
    const url = `${base.replace(/\/$/, '')}/rooms/${encodeURIComponent(options.roomId)}/ws?token=${encodeURIComponent(options.token)}`;
    this.inner = new WsRoomTransport(() => adaptWebSocket(new WebSocket(url)), options.backoff ?? DEFAULT_BACKOFF);
  }

  connect(): void {
    this.inner.connect();
  }

  close(): void {
    this.inner.close();
  }

  send(intent: WsClientIntent): void {
    this.inner.send(intent);
  }

  onEvent(sink: (event: WsServerEvent) => void): () => void {
    return this.inner.onEvent(sink);
  }

  onStatus(sink: (status: TransportStatus) => void): () => void {
    return this.inner.onStatus(sink);
  }
}
