import { ErrorEnvelope, type Card } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ConnectedAgentList,
  IssuedTokenResponse,
  RevokedAgentResponse,
} from '../src/schemas.ts';
import {
  ALL_SCOPES,
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
  socketRejection,
  startServer,
  TestSocket,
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

async function connectAgent(label: string, token = fixture.ownerToken): Promise<IssuedTokenResponse> {
  return expectStatus(
    await api<IssuedTokenResponse>(server, 'POST', `/rooms/${fixture.roomId}/tokens`, {
      token,
      body: { agentLabel: label, scopes: ALL_SCOPES },
    }),
    201,
  );
}

async function listAgents(token = fixture.ownerToken): Promise<ConnectedAgentList> {
  return expectStatus(
    await api<ConnectedAgentList>(server, 'GET', `/rooms/${fixture.roomId}/agents`, { token }),
    200,
  );
}

function revoke(agentSessionId: string, token = fixture.ownerToken) {
  return api<RevokedAgentResponse>(
    server,
    'DELETE',
    `/rooms/${fixture.roomId}/agents/${agentSessionId}`,
    { token },
  );
}

/** A write the owner's agent may make: moving a card the owner owns. */
function moveCard(card: Card, token: string) {
  return api(server, 'PATCH', `/rooms/${fixture.roomId}/cards/${card.id}`, {
    token,
    body: { x: 60, y: 60 },
  });
}

describe('connected agents', () => {
  it('lists what is connected, for whom, with what scopes and until when', async () => {
    const agent = await connectAgent("Alex's Agent");
    const listed = await listAgents();

    expect(listed.roomId).toBe(fixture.roomId);
    const entry = listed.agents.find((row) => row.agentSessionId === agent.agentSession.id);
    if (entry === undefined) throw new Error('the connected agent should be listed');
    expect(entry.label).toBe("Alex's Agent");
    expect(entry.sponsor.id).toBe(fixture.ownerSponsorId);
    expect(entry.scopes).toEqual([...ALL_SCOPES]);
    expect(entry.liveTokens).toBe(1);
    expect(entry.active).toBe(true);
    expect(entry.issuedAt).toBe(agent.scopedToken.issuedAt);
    expect(entry.expiresAt).toBe(agent.scopedToken.expiresAt);
    // The bearer secret is not part of the answer: the panel never re-displays a token.
    expect(JSON.stringify(listed)).not.toContain(agent.token);
  });

  it('refuses the agent list and the revoke to anyone but the owner', async () => {
    const agent = await connectAgent("Alex's Agent");
    // A member is refused for not being the owner; an agent for not being human.
    const fromMember = await api(server, 'GET', `/rooms/${fixture.roomId}/agents`, {
      token: fixture.memberToken,
    });
    expect(fromMember.status).toBe(403);
    expect(asError(fromMember.body).message).toContain('only the owner');

    const fromAgent = await api(server, 'GET', `/rooms/${fixture.roomId}/agents`, {
      token: fixture.agentToken,
    });
    expect(fromAgent.status).toBe(403);
    expect(asError(fromAgent.body).message).toContain('human-only-action');
    const refusedRevoke = await revoke(agent.agentSession.id, fixture.memberToken);
    expect(refusedRevoke.status).toBe(403);
    // A refused revoke changes nothing: the token still authenticates.
    expect((await listAgents()).agents[0]?.active).toBe(true);
  });

  it('revokes mid-session: the same token is refused 401 while another live token of the same sponsor works', async () => {
    const first = await connectAgent("Alex's Agent");
    const second = await connectAgent("Alex's second agent");
    const card = await createCard(server, fixture, briefContent);

    // Both tokens work before the revoke.
    expectStatus(await moveCard(card, first.token), 200);
    expectStatus(await moveCard(card, second.token), 200);

    const revoked = expectStatus(await revoke(first.agentSession.id), 200);
    expect(revoked.revokedTokens).toBe(1);
    expect(revoked.agentSessionId).toBe(first.agentSession.id);

    // The same bearer is now unknown, not merely under-scoped: 401, and nothing moved.
    const afterRevoke = await moveCard(card, first.token);
    expect(afterRevoke.status).toBe(401);
    expect(asError(afterRevoke.body).code).toBe('unauthorized');

    // Every door is shut: a fresh socket and the MCP transport refuse it too.
    expect(await socketRejection(server, fixture.roomId, first.token)).toBe(401);
    const mcp = await api(server, 'POST', `/api/rooms/${fixture.roomId}/mcp/tools/read_room`, {
      token: first.token,
      body: { input: {} },
    });
    expect(mcp.status).toBe(401);

    // The sponsor's other live token is untouched.
    expectStatus(await moveCard(card, second.token), 200);

    const listed = await listAgents();
    const firstEntry = listed.agents.find((row) => row.agentSessionId === first.agentSession.id);
    const secondEntry = listed.agents.find((row) => row.agentSessionId === second.agentSession.id);
    expect(firstEntry?.active).toBe(false);
    expect(firstEntry?.liveTokens).toBe(0);
    expect(firstEntry?.scopes).toEqual([]);
    expect(secondEntry?.active).toBe(true);
  });

  it('cuts off the revoked agent socket and leaves the other one open', async () => {
    const first = await connectAgent("Alex's Agent");
    const second = await connectAgent("Alex's second agent");
    const firstSocket = await TestSocket.open(server, fixture.roomId, first.token);
    await firstSocket.next('server.snapshot');
    const secondSocket = await TestSocket.open(server, fixture.roomId, second.token);
    await secondSocket.next('server.snapshot');

    expectStatus(await revoke(first.agentSession.id), 200);
    expect(await firstSocket.awaitClose()).toBe(1008);

    // The surviving session still receives events.
    const card = await createCard(server, fixture, briefContent);
    const delta = await secondSocket.nextMatching(
      'server.cardDelta',
      (event) => event.delta.op === 'upsert' && event.delta.card.id === card.id,
    );
    expect(delta.type).toBe('server.cardDelta');
    await secondSocket.close();
  });

  it('is idempotent on a second revoke and refuses an unknown session', async () => {
    const agent = await connectAgent("Alex's Agent");
    expectStatus(await revoke(agent.agentSession.id), 200);
    const again = expectStatus(await revoke(agent.agentSession.id), 200);
    expect(again.revokedTokens).toBe(0);

    const unknown = await revoke('ags_0000000000000000');
    expect(unknown.status).toBe(404);
    expect(asError(unknown.body).code).toBe('not-found');
  });
});
