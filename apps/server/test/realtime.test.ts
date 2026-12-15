import { ErrorEnvelope, isNewerSequence, type Revision } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RoomHistoryResponse } from '../src/schemas.ts';
import {
  TestSocket,
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
  prototypeContent,
  socketRejection,
  startServer,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

let server: TestServer;
let fixture: RoomFixture;

beforeEach(async () => {
  server = await startServer();
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  await server.close();
});

function asError(body: unknown): ErrorEnvelope {
  return ErrorEnvelope.parse(body);
}

async function history(): Promise<RoomHistoryResponse> {
  return expectStatus(
    await api<RoomHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/history`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

async function landRevision(cardId: string, payload: unknown, baseRevisionId: string): Promise<Revision> {
  return expectStatus(
    await api<Revision>(server, 'POST', `/rooms/${fixture.roomId}/cards/${cardId}/revisions`, {
      token: fixture.ownerToken,
      body: { payload, baseRevisionId },
    }),
    201,
  );
}

describe('websocket session', () => {
  it('sends the session and an authoritative snapshot on connect', async () => {
    const socket = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    const session = await socket.next('server.session');
    expect(session.actor).toEqual({ kind: 'human', sponsorId: fixture.ownerSponsorId });
    expect(session.sponsor.displayName).toBe('Alex');
    const snapshot = await socket.next('server.snapshot');
    expect(snapshot.snapshot.roomId).toBe(fixture.roomId);
    expect(snapshot.snapshot.cards).toEqual([]);
    await socket.close();
  });

  it('delivers one card move to two clients with the same sequence, plus presence', async () => {
    const card = await createCard(server, fixture, briefContent);
    const alex = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    await alex.next('server.snapshot');
    const maya = await TestSocket.open(server, fixture.roomId, fixture.memberToken);
    await maya.next('server.snapshot');

    const presence = await alex.nextMatching(
      'server.presence',
      (event) => event.entry.displayName === 'Maya',
    );
    expect(presence.change).toBe('join');

    alex.send({ type: 'client.moveCard', objectId: card.id, x: 400, y: 300, zIndex: 4 });
    const alexDelta = await alex.next('server.cardDelta');
    const mayaDelta = await maya.next('server.cardDelta');
    expect(alexDelta.seq).toBe(mayaDelta.seq);
    expect(alexDelta.delta).toEqual({ op: 'move', objectId: card.id, x: 400, y: 300, zIndex: 4 });
    expect(mayaDelta.delta).toEqual(alexDelta.delta);

    await alex.close();
    await maya.close();
  });

  it('returns the authoritative snapshot on reconnect and a stale delta cannot regress it', async () => {
    const card = await createCard(server, fixture, briefContent);
    const first = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    await first.next('server.snapshot');
    first.send({ type: 'client.moveCard', objectId: card.id, x: 100, y: 100, zIndex: 1 });
    const staleDelta = await first.next('server.cardDelta');
    first.send({ type: 'client.moveCard', objectId: card.id, x: 500, y: 500, zIndex: 2 });
    const freshDelta = await first.next('server.cardDelta');
    expect(freshDelta.seq).toBeGreaterThan(staleDelta.seq);
    await first.close();

    const reconnected = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    const snapshot = await reconnected.next('server.snapshot');
    const authoritative = snapshot.snapshot.cards.find((entry) => entry.id === card.id);
    expect(authoritative?.x).toBe(500);

    expect(isNewerSequence(snapshot.seq, staleDelta.seq)).toBe(false);
    let x = authoritative?.x ?? 0;
    if (isNewerSequence(snapshot.seq, staleDelta.seq) && staleDelta.delta.op === 'move') {
      x = staleDelta.delta.x;
    }
    expect(x).toBe(500);
    await reconnected.close();
  });

  it('assigns a strictly increasing sequence to every event in the room', async () => {
    const socket = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    await socket.next('server.snapshot');

    const card = await createCard(server, fixture, briefContent);
    const upsert = await socket.next('server.cardDelta');
    const landed = await socket.next('server.revisionLanded');
    socket.send({ type: 'client.moveCard', objectId: card.id, x: 12, y: 12, zIndex: 1 });
    const moved = await socket.next('server.cardDelta');

    expect(upsert.delta.op).toBe('upsert');
    expect(moved.delta.op).toBe('move');
    const sequences = [upsert.seq, landed.seq, moved.seq];
    for (const [index, seq] of sequences.entries()) {
      const previous = sequences[index - 1];
      if (previous !== undefined) expect(seq).toBeGreaterThan(previous);
    }
    await socket.close();
  });
});

describe('websocket authorization', () => {
  it('refuses an outsider on the upgrade with 401 or 403', async () => {
    const other = await bootstrapRoom(server, 'Another room');
    expect(await socketRejection(server, fixture.roomId, other.ownerToken)).toBe(403);
    expect(await socketRejection(server, fixture.roomId, 'not-a-real-token')).toBe(401);
    expect(await socketRejection(server, fixture.roomId, null)).toBe(401);
  });

  it('refuses an agent decision on the socket with 403 even holding every scope', async () => {
    const card = await createCard(server, fixture, briefContent);
    const head = (await history()).revisions[0];
    if (head === undefined) throw new Error('the card should have revision 1');

    const agent = await TestSocket.open(server, fixture.roomId, fixture.agentToken);
    const session = await agent.next('server.session');
    expect(session.actor.kind).toBe('agent');

    agent.send({
      type: 'client.decide',
      objectId: card.id,
      revisionId: head.revisionId,
      baseRevisionId: head.revisionId,
      kind: 'approve',
      rationale: 'checks are green',
    });
    const event = await agent.next('server.error');
    const error = asError(event.error);
    expect(error.type === 'error' && error.status).toBe(403);
    expect(error.type === 'error' && error.message).toContain('human-only-action');
    await agent.close();
  });

  it('refuses a move by a sponsor who does not own the card', async () => {
    const card = await createCard(server, fixture, briefContent);
    const maya = await TestSocket.open(server, fixture.roomId, fixture.memberToken);
    await maya.next('server.snapshot');
    maya.send({ type: 'client.moveCard', objectId: card.id, x: 1, y: 1, zIndex: 1 });
    const event = await maya.next('server.error');
    const error = asError(event.error);
    expect(error.type === 'error' && error.status).toBe(403);
    expect(error.type === 'error' && error.message).toContain('not-object-owner');
    await maya.close();
  });

  it('rejects an invalid intent with 400 and the zod issue', async () => {
    const socket = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    await socket.next('server.snapshot');
    socket.send({ type: 'client.moveCard', objectId: 'not-an-id', x: 1, y: 1, zIndex: 1 });
    const event = await socket.next('server.error');
    const error = asError(event.error);
    expect(error.type === 'error' && error.status).toBe(400);
    expect(error.type === 'error' && error.message).toContain('objectId');
    await socket.close();
  });

  it('refuses an intent that names another room', async () => {
    const socket = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    await socket.next('server.snapshot');
    socket.send({ type: 'client.join', roomId: 'room_zzzzzz' });
    const event = await socket.next('server.error');
    const error = asError(event.error);
    expect(error.type === 'error' && error.status).toBe(403);
    await socket.close();
  });
});

describe('websocket intents', () => {
  it('pins a comment from a socket and shows it to every client', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const alex = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    await alex.next('server.snapshot');
    const maya = await TestSocket.open(server, fixture.roomId, fixture.memberToken);
    await maya.next('server.snapshot');

    alex.send({
      type: 'client.pinComment',
      roomId: fixture.roomId,
      anchor: { x: 24, y: 48, objectId: card.id, revisionId: null },
      body: 'The CTA contrast looks low here.',
      parentCommentId: null,
    });
    const pinned = await maya.next('server.commentPinned');
    expect(pinned.comment.author).toEqual({ kind: 'human', sponsorId: fixture.ownerSponsorId });
    expect(pinned.comment.body).toContain('contrast');

    const room = await api<{ comments: { id: string }[] }>(
      server,
      'GET',
      `/rooms/${fixture.roomId}`,
      { token: fixture.memberToken },
    );
    expect(room.body.comments.map((comment) => comment.id)).toEqual([pinned.comment.id]);
    await alex.close();
    await maya.close();
  });

  it('turns a socket proposal into a proposalCreated event', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision = (await history()).revisions[0];
    if (revision === undefined) throw new Error('the card should have revision 1');
    const agent = await TestSocket.open(server, fixture.roomId, fixture.agentToken);
    await agent.next('server.snapshot');
    agent.send({
      type: 'client.propose',
      draft: {
        objectId: card.id,
        baseRevisionId: revision.revisionId,
        payload: { ...briefContent, title: 'Agent proposal' },
      },
    });
    const event = await agent.next('server.proposalCreated');
    expect(event.proposal.author.kind).toBe('agent');
    expect(event.proposal.origin).toEqual({ kind: 'direct' });
    await agent.close();
  });

  it('records a human decision from a socket and resyncs on demand', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision = (await history()).revisions[0];
    if (revision === undefined) throw new Error('the card should have revision 1');
    const socket = await TestSocket.open(server, fixture.roomId, fixture.memberToken);
    await socket.next('server.snapshot');

    socket.send({
      type: 'client.decide',
      objectId: card.id,
      revisionId: revision.revisionId,
      baseRevisionId: revision.revisionId,
      kind: 'approve',
      rationale: 'green from the socket',
    });
    const afterDecision = await socket.next('server.snapshot');
    expect(afterDecision.snapshot.decisions).toHaveLength(1);

    socket.send({ type: 'client.resync', roomId: fixture.roomId, sinceSeq: 0 });
    const resynced = await socket.next('server.snapshot');
    expect(resynced.seq).toBeGreaterThanOrEqual(afterDecision.seq);
    expect(resynced.snapshot.decisions).toHaveLength(1);
    await socket.close();
  });
});

describe('causal staleness', () => {
  it('marks a downstream card stale when its source revision moves', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const prototype = await createCard(server, fixture, prototypeContent, { x: 500, y: 80, zIndex: 2 });
    const briefRevision = (await history()).revisions.find((entry) => entry.objectId === brief.id);
    if (briefRevision === undefined) throw new Error('the brief should have revision 1');

    expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/edges`, {
        token: fixture.ownerToken,
        body: {
          relation: 'drives',
          from: { kind: 'revision', objectId: brief.id, revisionId: briefRevision.revisionId },
          to: { kind: 'object', objectId: prototype.id },
          rationale: 'the brief drives the mock',
        },
      }),
      201,
    );

    const socket = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    await socket.next('server.snapshot');
    await landRevision(brief.id, { ...briefContent, title: 'Onboarding brief v2' }, briefRevision.revisionId);

    const landed = await socket.next('server.revisionLanded');
    expect(landed.revision.objectId).toBe(brief.id);
    const upsert = await socket.next('server.cardDelta');
    expect(upsert.delta.op).toBe('upsert');
    const stale = await socket.next('server.cardDelta');
    expect(stale.delta.op).toBe('stale');
    if (stale.delta.op !== 'stale') throw new Error('expected a stale delta');
    expect(stale.delta.record.objectId).toBe(prototype.id);
    expect(stale.delta.record.sourceObjectId).toBe(brief.id);
    await socket.close();
  });
});
