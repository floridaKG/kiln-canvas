import {
  McpError,
  ObjectId,
  RevisionId,
  StaleBaseConflict,
  type McpToolName,
  type ReadObjectOutput,
  type Revision,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { staleBaseConflict } from '../src/errors.ts';
import { toMcpFailure } from '../src/mcp/errors.ts';
import type {
  IssuedTokenResponse,
  RoomHistoryResponse,
  TokenIntrospectionResponse,
} from '../src/schemas.ts';
import {
  ALL_SCOPES,
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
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

function toolPath(roomId: string, name: McpToolName): string {
  return `/api/rooms/${roomId}/mcp/tools/${name}`;
}

async function callTool(
  token: string,
  roomId: string,
  name: McpToolName,
  input: unknown,
): Promise<{ status: number; body: unknown }> {
  return api(server, 'POST', toolPath(roomId, name), { token, body: { input } });
}

async function firstRevisionOf(cardId: string): Promise<Revision> {
  const trail = expectStatus(
    await api<RoomHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/history`, {
      token: fixture.ownerToken,
    }),
    200,
  );
  const revision = trail.revisions.find((entry) => entry.objectId === cardId);
  if (revision === undefined) throw new Error(`card ${cardId} has no revisions`);
  return revision;
}

describe('MCP tool route', () => {
  it('reads the room named by the token and ignores a room id in the body', async () => {
    const card = await createCard(server, fixture, briefContent);
    const other = await bootstrapRoom(server, 'Another room');

    const response = await callTool(fixture.agentToken, fixture.roomId, 'read_room', {
      roomId: other.roomId,
    });
    expect(response.status).toBe(200);
    const output = response.body as {
      mode: string;
      roomId: string;
      seq: number;
      cards: Array<{ id: string; seq: number; headRevisionId: string | null }>;
    };
    // The compact index: the token's room, the room's head sequence, and one row
    // per card. The room id in the body never widens the answer.
    expect(output.mode).toBe('compact');
    expect(output.roomId).toBe(fixture.roomId);
    expect(output.seq).toBeGreaterThan(0);
    expect(output.cards.map((entry) => entry.id)).toEqual([card.id]);
    expect(output.cards[0]?.headRevisionId).not.toBeNull();
    expect(output.cards[0]?.seq).toBe(output.seq);
  });

  it('filters the index to cards changed after a room sequence', async () => {
    const first = await createCard(server, fixture, briefContent);
    const seen = await callTool(fixture.agentToken, fixture.roomId, 'read_room', {
      roomId: fixture.roomId,
    });
    const head = (seen.body as { seq: number }).seq;

    const second = await createCard(server, fixture, briefContent);
    const delta = await callTool(fixture.agentToken, fixture.roomId, 'read_room', {
      roomId: fixture.roomId,
      since: head,
    });
    expect(delta.status).toBe(200);
    const output = delta.body as { cards: Array<{ id: string }>; seq: number };
    expect(output.cards.map((entry) => entry.id)).toEqual([second.id]);
    expect(output.seq).toBeGreaterThan(head);
    expect(output.cards.some((entry) => entry.id === first.id)).toBe(false);
  });

  it('reads one object with its revisions, comments and edges', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision = await firstRevisionOf(card.id);
    const response = await callTool(fixture.agentToken, fixture.roomId, 'read_object', {
      objectId: card.id,
    });
    expect(response.status).toBe(200);
    const output = response.body as ReadObjectOutput;
    expect(output.card.id).toBe(card.id);
    expect(output.headRevisionId).toBe(revision.revisionId);
    expect(output.revisions).toHaveLength(1);
    expect(output.comments).toEqual([]);
    expect(output.edges).toEqual([]);
  });

  it('lets an agent propose a revision through the tool route', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision = await firstRevisionOf(card.id);
    const response = await callTool(fixture.agentToken, fixture.roomId, 'propose_revision', {
      objectId: card.id,
      baseRevisionId: revision.revisionId,
      payload: { ...briefContent, title: 'Proposed brief' },
    });
    expect(response.status).toBe(200);
    const output = response.body as { proposal: { author: { kind: string }; status: string } };
    expect(output.proposal.author.kind).toBe('agent');
    expect(output.proposal.status).toBe('open');
  });

  it('refuses an outsider token with 403 and a bad token with 401', async () => {
    const other = await bootstrapRoom(server, 'Another room');
    const outsider = await callTool(other.ownerToken, fixture.roomId, 'read_room', {
      roomId: fixture.roomId,
    });
    expect(outsider.status).toBe(403);
    expect(McpError.parse(outsider.body).code).toBe('out-of-scope');

    const anonymous = await api(server, 'POST', toolPath(fixture.roomId, 'read_room'), {
      body: { input: { roomId: fixture.roomId } },
    });
    expect(anonymous.status).toBe(401);
  });

  it('reports a missing scope as an out-of-scope MCP error', async () => {
    const limited = expectStatus(
      await api<IssuedTokenResponse>(server, 'POST', `/rooms/${fixture.roomId}/tokens`, {
        token: fixture.ownerToken,
        body: { agentLabel: 'Read only', scopes: ['room:read', 'object:read'] },
      }),
      201,
    );
    const card = await createCard(server, fixture, briefContent);
    const response = await callTool(limited.token, fixture.roomId, 'place_card_beside', {
      roomId: fixture.roomId,
      besideObjectId: card.id,
      type: 'brief',
      offset: { x: 40, y: 0 },
    });
    expect(response.status).toBe(403);
    const error = McpError.parse(response.body);
    expect(error.code).toBe('out-of-scope');
    expect(error.requiredScope).toBe('object:write');
  });

  it('refuses an actor claim that does not match the token sponsor', async () => {
    const response = await api(server, 'POST', toolPath(fixture.roomId, 'read_room'), {
      token: fixture.agentToken,
      body: {
        input: { roomId: fixture.roomId },
        actor: { kind: 'human', sponsorId: fixture.memberSponsorId },
      },
    });
    expect(response.status).toBe(403);
    expect(McpError.parse(response.body).code).toBe('out-of-scope');
  });

  it('rejects an unknown tool and an invalid input with MCP errors', async () => {
    const unknown = await api(server, 'POST', `/api/rooms/${fixture.roomId}/mcp/tools/nope`, {
      token: fixture.agentToken,
      body: { input: {} },
    });
    expect(unknown.status).toBe(404);
    expect(McpError.parse(unknown.body).code).toBe('not-found');

    const invalid = await callTool(fixture.agentToken, fixture.roomId, 'read_object', {
      objectId: 'not-an-id',
    });
    expect(invalid.status).toBe(400);
    expect(McpError.parse(invalid.body).code).toBe('invalid');
  });

  it('pulls the accepted kit through the tool route', async () => {
    const card = await createCard(server, fixture, briefContent);
    const response = await callTool(fixture.agentToken, fixture.roomId, 'kiln_pull_accepted', {
      roomId: fixture.roomId,
      objectIds: [card.id],
    });
    expect(response.status).toBe(200);
    const output = response.body as { kit: { specMarkdown: string } };
    expect(output.kit.specMarkdown).toContain('Onboarding brief');
  });
});

describe('MCP error mapping', () => {
  it('carries a stale base revision through as the protocol conflict body', () => {
    const failure = toMcpFailure(
      staleBaseConflict({
        objectId: ObjectId.parse('obj_0001'),
        baseRevisionId: RevisionId.parse('rev_0001'),
        currentRevisionId: RevisionId.parse('rev_0002'),
      }),
    );
    expect(failure.status).toBe(409);
    expect(failure.error.code).toBe('stale');
    const conflict = StaleBaseConflict.parse(failure.error.conflict);
    expect(conflict.baseRevisionId).toBe(RevisionId.parse('rev_0001'));
    expect(conflict.currentRevisionId).toBe(RevisionId.parse('rev_0002'));
  });
});

describe('token introspection', () => {
  it('returns the claims for a live token', async () => {
    const response = await api<TokenIntrospectionResponse>(
      server,
      'POST',
      '/api/tokens/introspect',
      { token: fixture.agentToken },
    );
    expect(response.status).toBe(200);
    expect(response.body.active).toBe(true);
    expect(response.body.actor?.kind).toBe('agent');
    expect(response.body.token?.roomId).toBe(fixture.roomId);
    expect(response.body.token?.scopes).toEqual([...ALL_SCOPES]);
  });

  it('reports an unusable token as inactive without failing the request', async () => {
    const response = await api<TokenIntrospectionResponse>(
      server,
      'POST',
      '/api/tokens/introspect',
      { token: 'not-a-real-token' },
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ active: false, token: null, actor: null, sponsor: null });
  });
});
