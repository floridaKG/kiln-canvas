import {
  WsServerEvent,
  type ActorIdentity,
  type RoomId,
  type RoomSeq,
} from '@kiln/protocol';
import { WebSocket } from 'ws';
import { now } from '../clock.ts';
import type { Repository } from '../store/repository.ts';
import { eventObjectId } from '../store/room-events.ts';

export type RoomPeer = {
  readonly socket: WebSocket;
  readonly actor: ActorIdentity;
  readonly displayName: string;
};

/**
 * Fan-out for one server process. Room state itself lives in the store; the hub
 * only knows which sockets are listening, and it assigns the room sequence that
 * every event carries.
 */
export class RoomHub {
  private readonly repository: Repository;
  private readonly rooms = new Map<string, Set<RoomPeer>>();
  private readonly lastSeq = new Map<string, RoomSeq>();
  private closed = false;

  constructor(repository: Repository) {
    this.repository = repository;
  }

  /**
   * Shutdown fence. A socket that closes while the process is stopping would
   * otherwise publish a presence event into a store that is already closed; after
   * this the hub answers with the last sequence it assigned and broadcasts nothing.
   */
  close(): void {
    this.closed = true;
    this.rooms.clear();
  }

  join(roomId: RoomId, peer: RoomPeer): void {
    const peers = this.rooms.get(roomId);
    if (peers === undefined) {
      this.rooms.set(roomId, new Set([peer]));
      return;
    }
    peers.add(peer);
  }

  leave(roomId: RoomId, peer: RoomPeer): void {
    const peers = this.rooms.get(roomId);
    if (peers === undefined) return;
    peers.delete(peer);
    if (peers.size === 0) this.rooms.delete(roomId);
  }

  /**
   * Closes the sockets one identity holds. A revoked token stops authenticating, but an
   * already-open socket authenticated once and would keep its session, so revoking a
   * credential also cuts its live connections.
   */
  disconnect(roomId: RoomId, predicate: (peer: RoomPeer) => boolean): void {
    const peers = this.rooms.get(roomId);
    if (peers === undefined) return;
    for (const peer of peers) {
      if (predicate(peer) && peer.socket.readyState === WebSocket.OPEN) {
        peer.socket.close(1008, 'credential revoked');
      }
    }
  }

  /** One socket, one event. Parsed on the way out so the wire is always valid. */
  send(socket: WebSocket, event: WsServerEvent): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(WsServerEvent.parse(event)));
  }

  broadcast(roomId: RoomId, event: WsServerEvent): void {
    const peers = this.rooms.get(roomId);
    if (peers === undefined) return;
    const payload = JSON.stringify(WsServerEvent.parse(event));
    for (const peer of peers) {
      if (peer.socket.readyState === WebSocket.OPEN) peer.socket.send(payload);
    }
  }

  /**
   * Persist-then-broadcast: the room sequence is bumped in the store before the
   * event exists, so no client can see an event ahead of the state it describes.
   *
   * The event is also indexed in `room_events` (object it was about, sequence it
   * carries) so a later read can ask what changed after a given sequence without
   * replaying anything: the row is written in the same step as the broadcast,
   * before any listener can observe the event.
   */
  publish(roomId: RoomId, build: (seq: RoomSeq) => WsServerEvent): RoomSeq {
    if (this.closed) return this.lastSeq.get(roomId) ?? 0;
    const seq = this.repository.bumpSeq(roomId);
    this.lastSeq.set(roomId, seq);
    const event = build(seq);
    this.repository.recordRoomEvent(roomId, seq, eventObjectId(event), event.type, now());
    this.broadcast(roomId, event);
    return seq;
  }
}
