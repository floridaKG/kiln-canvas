import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  McpError,
  type Card,
  type ReadObjectOutput,
  type Revision,
} from '@kiln/protocol';
import { MCP_TOOL_NAMES } from '@kiln/mcp-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IssuedTokenResponse } from '../src/schemas.ts';
import {
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
  startServer,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

/**
 * The mounted Streamable HTTP transport (decision D3), driven by the MCP SDK's own
 * client against the live server on an ephemeral port. Nothing here mocks the
 * transport, the token store or the authority: every assertion is made against a
 * real HTTP exchange and, where it matters, against the SQLite rows it left.
 */

let server: TestServer;
let fixture: RoomFixture;
const openClients: Client[] = [];

beforeEach(async () => {
  server = await startServer();
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  for (const client of openClients.splice(0)) await client.close();
  await server.close();
});

/** A real MCP client on the mounted path, authenticated with a bearer token. */
async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'kiln-mount-test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  openClients.push(client);
  return client;
}

type ToolResult = {
  readonly content: readonly { readonly type: string; readonly text?: string }[];
  readonly structuredContent?: Record<string, unknown> | undefined;
  readonly isError?: boolean | undefined;
};

async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as unknown as ToolResult;
}

/** The `{ok, output}` / `{ok, error}` envelope the tool registry returns. */
function envelopeOf(result: ToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const block = result.content[0];
  if (block === undefined || typeof block.text !== 'string') {
    throw new Error('tool result carried neither structured content nor a text block');
  }
  return JSON.parse(block.text) as unknown;
}

function outputOf<T>(result: ToolResult): T {
  expect(result.isError).toBeFalsy();
  const envelope = envelopeOf(result) as { ok: boolean; output: T };
  expect(envelope.ok).toBe(true);
  return envelope.output;
}

/** A refused tool call, as the protocol's `McpError` the agent reads. */
function failureOf(result: ToolResult): McpError {
  expect(result.isError).toBe(true);
  const envelope = envelopeOf(result) as { ok: boolean; error: unknown };
  expect(envelope.ok).toBe(false);
  return McpError.parse(envelope.error);
}

/**
 * A call the transport refuses before any tool runs: the SDK reports an unknown
 * tool as a tool error result, so the message is the whole evidence.
 */
async function transportRefusalOf(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const result = await callTool(client, name, args);
  expect(result.isError).toBe(true);
  const message = result.content[0]?.text ?? '';
  expect(message).toContain('not found');
  return message;
}

function openStore(): DatabaseSync {
  return new DatabaseSync(server.databasePath, { readOnly: true });
}

type Row = Record<string, unknown> | undefined;

function text(row: Row, column: string): string {
  const value = row?.[column];
  if (typeof value !== 'string') throw new Error(`column ${column} is not text: ${String(value)}`);
  return value;
}

function num(row: Row, column: string): number {
  const value = row?.[column];
  if (typeof value !== 'number') throw new Error(`column ${column} is not a number: ${String(value)}`);
  return value;
}

const COUNTED_TABLES = ['cards', 'revisions', 'proposals', 'reviews', 'decisions', 'merges', 'edges'] as const;

/** Row counts straight from the database file, so "nothing was written" is a fact. */
function rowCounts(): Record<string, number> {
  const store = openStore();
  try {
    const counts: Record<string, number> = {};
    for (const table of COUNTED_TABLES) {
      counts[table] = num(store.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as Row, 'total');
    }
    return counts;
  } finally {
    store.close();
  }
}

async function issueToken(scopes: readonly string[]): Promise<string> {
  const issued = expectStatus(
    await api<IssuedTokenResponse>(server, 'POST', `/rooms/${fixture.roomId}/tokens`, {
      token: fixture.ownerToken,
      body: { agentLabel: 'Scoped agent', scopes },
    }),
    201,
  );
  return issued.token;
}

describe('mounted MCP transport at /mcp', () => {
  it('answers initialize and tools/list with the composed tool names (L04b)', async () => {
    // The mounted verifier is the room server's own store, not the HMAC dev
    // verifier: this token is an opaque secret the server minted, and it
    // authenticates every call in this file.
    expect(fixture.agentToken).not.toMatch(/^kiln_v1\./);

    const client = await connect(fixture.agentToken);

    expect(client.getServerVersion()?.name).toBe('kiln-mcp-server');

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
  });

  it('creates a card beside a Brief and names the revision the store persisted (L08)', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const client = await connect(fixture.agentToken);

    const result = await callTool(client, 'place_card_beside', {
      roomId: fixture.roomId,
      besideObjectId: brief.id,
      type: 'tasks',
      offset: { x: 40, y: 16 },
    });
    const { card } = outputOf<{ card: Card }>(result);
    expect(card.id).not.toBe(brief.id);
    expect(card.roomId).toBe(fixture.roomId);
    expect(card.type).toBe('tasks');

    // The proof is the persisted row and the revision that authored it, not the echo.
    const store = openStore();
    try {
      const cardRow = store
        .prepare('SELECT id, room_id, owner_sponsor_id, x, y, z_index FROM cards WHERE id = ?')
        .get(card.id) as Row;
      expect(text(cardRow, 'room_id')).toBe(fixture.roomId);
      expect(text(cardRow, 'owner_sponsor_id')).toBe(fixture.ownerSponsorId);
      expect(num(cardRow, 'x')).toBe(brief.x + brief.width + 40);
      expect(num(cardRow, 'y')).toBe(brief.y + 16);
      expect(num(cardRow, 'z_index')).toBe(brief.zIndex + 1);

      const revisions = store
        .prepare(
          'SELECT revision_id, object_id, parent_revision_id, seq, author_json FROM revisions WHERE object_id = ? ORDER BY seq',
        )
        .all(card.id) as Row[];
      expect(revisions).toHaveLength(1);
      const revision = revisions[0];
      expect(text(revision, 'object_id')).toBe(card.id);
      expect(num(revision, 'seq')).toBe(1);
      expect(revision?.['parent_revision_id']).toBeNull();
      const revisionId = text(revision, 'revision_id');

      const author = JSON.parse(text(revision, 'author_json')) as {
        kind: string;
        sponsorId: string;
        agentSessionId: string;
      };
      expect(author.kind).toBe('agent');
      expect(author.sponsorId).toBe(fixture.ownerSponsorId);
      expect(author.agentSessionId).toMatch(/^ags_[0-9a-f]{12}$/);

      // The card's revision link, read back over MCP, is that same stored row.
      const read = await callTool(client, 'read_object', { objectId: card.id });
      const object = outputOf<ReadObjectOutput>(read);
      expect(object.headRevisionId).toBe(revisionId);
      expect(object.revisions.map((entry: Revision) => entry.revisionId)).toEqual([revisionId]);
      expect(object.card.id).toBe(card.id);
    } finally {
      store.close();
    }
  });

  it('scopes read_room and read_object to the token, refusing another room', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const other = await bootstrapRoom(server, 'Another room');
    const otherClient = await connect(other.agentToken);

    const crossRoom = await callTool(otherClient, 'read_room', { roomId: fixture.roomId });
    const roomRefusal = failureOf(crossRoom);
    expect(roomRefusal.code).toBe('unauthorized');
    expect(roomRefusal.message).toContain('bound to a different room');
    expect(JSON.stringify(envelopeOf(crossRoom))).not.toContain(brief.id);

    const crossObject = await callTool(otherClient, 'read_object', { objectId: brief.id });
    const objectRefusal = failureOf(crossObject);
    expect(objectRefusal.code).toBe('not-found');
    expect(objectRefusal.message).toContain(`not in room ${other.roomId}`);

    // A token that carries a scope but not the one this read needs names the gap.
    const readerClient = await connect(await issueToken(['object:read']));
    const scopeRefusal = failureOf(await callTool(readerClient, 'read_room', { roomId: fixture.roomId }));
    expect(scopeRefusal.code).toBe('out-of-scope');
    expect(scopeRefusal.requiredScope).toBe('room:read');

    // The scope the token does carry still works: the refusal was about room:read.
    const readable = outputOf<{ card: Card }>(
      await callTool(readerClient, 'read_object', { objectId: brief.id }),
    );
    expect(readable.card.id).toBe(brief.id);
  });

  it('refuses a request with no Authorization header with 401 and WWW-Authenticate', async () => {
    const response = await fetch(`${server.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'anonymous', version: '0.0.0' },
        },
      }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('Bearer');
    const body = (await response.json()) as { error?: { code?: number } };
    expect(body.error?.code).toBe(-32001);

    // A token this server never issued is refused the same way, before the body.
    const unknown = await fetch(`${server.url}/mcp`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer kiln_v1.not-a-real-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get('www-authenticate')).toContain('Bearer');
  });

  it('refuses an agent a human-only promotion act through /mcp and writes no row', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const client = await connect(fixture.agentToken);
    const before = rowCounts();

    // Promotion is human-only, so no promotion tool is registered: an agent that
    // asks for one is refused by the transport, not merely by its token scopes.
    for (const name of ['accept_merge', 'record_decision', 'approve_revision']) {
      await transportRefusalOf(client, name, { roomId: fixture.roomId, objectId: brief.id });
    }

    // The same agent token is refused the human-only act on the authority surface
    // too, so the empty tables below are the gate working, not a missing route.
    const store = openStore();
    try {
      const head = store
        .prepare('SELECT revision_id FROM revisions WHERE object_id = ? ORDER BY seq DESC LIMIT 1')
        .get(brief.id) as Row;
      const denied = await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.agentToken,
        body: {
          objectId: brief.id,
          revisionId: text(head, 'revision_id'),
          baseRevisionId: text(head, 'revision_id'),
          kind: 'approve',
          rationale: 'agent self-approval',
        },
      });
      expect(denied.status).toBe(403);
    } finally {
      store.close();
    }

    expect(rowCounts()).toEqual(before);
  });
});
