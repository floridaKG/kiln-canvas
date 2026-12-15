import { WsClientIntent, type PresenceEntry, type RoomId } from '@kiln/protocol';
import type { RawData, WebSocket } from 'ws';
import type { Session } from '../auth.ts';
import type { Authority } from '../authority.ts';
import { ApiError, forbidden, invalid, toErrorEnvelope } from '../errors.ts';
import type { RoomHub, RoomPeer } from './hub.ts';

export type RoomSocketOptions = {
  readonly socket: WebSocket;
  readonly session: Session;
  readonly roomId: RoomId;
  readonly authority: Authority;
  readonly hub: RoomHub;
};

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

/**
 * One socket, one room. On connect the client gets `server.session` and the
 * authoritative `server.snapshot`; after that it receives `WsServerEvent` deltas
 * and may send `WsClientIntent` only. Every write goes through `Authority`, so the
 * socket can never do something the REST surface would refuse.
 */
export function attachRoomSocket(options: RoomSocketOptions): void {
  const { socket, session, roomId, authority, hub } = options;
  const entry: PresenceEntry = {
    actor: session.actor,
    displayName: session.sponsor.displayName,
  };
  const peer: RoomPeer = {
    socket,
    actor: session.actor,
    displayName: session.sponsor.displayName,
  };
  let subscribed = false;

  function subscribe(): void {
    if (subscribed) return;
    hub.join(roomId, peer);
    subscribed = true;
    hub.publish(roomId, (seq) => ({ type: 'server.presence', seq, change: 'join', entry }));
  }

  function unsubscribe(): void {
    if (!subscribed) return;
    hub.leave(roomId, peer);
    subscribed = false;
    hub.publish(roomId, (seq) => ({ type: 'server.presence', seq, change: 'leave', entry }));
  }

  function sendSnapshot(): void {
    const snapshot = authority.snapshot(session, roomId);
    hub.send(socket, { type: 'server.snapshot', seq: snapshot.seq, snapshot });
  }

  function reportError(error: unknown): void {
    const mapped = toErrorEnvelope(error);
    if (mapped.status >= 500) console.error('[kiln] websocket handler failed', error);
    hub.send(socket, {
      type: 'server.error',
      seq: authority.currentSeq(roomId),
      error: mapped.envelope,
    });
  }

  function requireRoom(candidate: RoomId): void {
    if (candidate !== roomId) {
      throw forbidden(`this socket is bound to room ${roomId}`);
    }
  }

  function requireSubscribed(): void {
    if (!subscribed) throw forbidden(`join room ${roomId} before changing it`);
    // A socket authenticated once; a revoke can land while it is open, so every write
    // re-checks that the credential it authenticated with is still live.
    authority.assertSessionLive(session);
  }

  function handleIntent(intent: WsClientIntent): void {
    switch (intent.type) {
      case 'client.join':
        requireRoom(intent.roomId);
        subscribe();
        sendSnapshot();
        return;
      case 'client.leave':
        requireRoom(intent.roomId);
        unsubscribe();
        return;
      case 'client.resync':
        requireRoom(intent.roomId);
        sendSnapshot();
        return;
      case 'client.cursor':
        // v1 has no cursor event: a cursor is local presence and is not fanned out.
        return;
      case 'client.moveCard':
        requireSubscribed();
        authority.updateCard(session, roomId, intent.objectId, {
          x: intent.x,
          y: intent.y,
          zIndex: intent.zIndex,
        });
        return;
      case 'client.pinComment':
        requireRoom(intent.roomId);
        requireSubscribed();
        authority.pinComment(session, roomId, {
          anchor: intent.anchor,
          body: intent.body,
          parentCommentId: intent.parentCommentId,
        });
        return;
      case 'client.propose':
        requireSubscribed();
        // The intent carries no origin, so a socket proposal is a direct one;
        // forward and reverse ripples go through REST where the origin is named.
        authority.createProposal(session, roomId, {
          draft: intent.draft,
          origin: { kind: 'direct' },
        });
        return;
      case 'client.requestReview':
        requireSubscribed();
        // The intent's optional `note` has no home in `ReviewRequest`, so it is not
        // stored: a note belongs in a pin comment or a review finding.
        authority.requestReview(session, roomId, {
          objectId: intent.objectId,
          revisionId: intent.revisionId,
          reviewerSponsorId: intent.reviewerSponsorId,
        });
        return;
      case 'client.decide':
        requireSubscribed();
        authority.recordDecision(session, roomId, {
          objectId: intent.objectId,
          revisionId: intent.revisionId,
          baseRevisionId: intent.baseRevisionId,
          kind: intent.kind,
          rationale: intent.rationale,
        });
        return;
      case 'client.recordTrial':
        // A trial is measured, not reported: the room authority runs the loop
        // itself (POST /rooms/:roomId/loops/:loopId/trials), so a socket cannot
        // claim its own score or keep its own variant.
        throw new ApiError(
          403,
          'out-of-scope',
          'trials are measured by the room authority; post to /rooms/:roomId/loops/:loopId/trials',
        );
    }
  }

  function parseIntent(data: RawData): WsClientIntent {
    let decoded: unknown;
    try {
      decoded = JSON.parse(rawText(data));
    } catch {
      throw invalid('websocket intent is not valid JSON');
    }
    return WsClientIntent.parse(decoded);
  }

  hub.send(socket, {
    type: 'server.session',
    seq: authority.currentSeq(roomId),
    actor: session.actor,
    sponsor: session.sponsor,
    token: session.token,
  });
  subscribe();
  sendSnapshot();

  socket.on('message', (data) => {
    try {
      handleIntent(parseIntent(data));
    } catch (error) {
      reportError(error);
    }
  });
  socket.on('close', () => {
    unsubscribe();
  });
  socket.on('error', (error) => {
    console.error('[kiln] websocket error', error);
    unsubscribe();
  });
}
