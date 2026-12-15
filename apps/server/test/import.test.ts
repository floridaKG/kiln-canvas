import { afterEach, describe, expect, it } from 'vitest';
import type { Card, RoomSnapshot } from '@kiln/protocol';
import type {
  CardHistoryResponse,
  ImportResponse,
  InviteResponse,
  JoinedInviteResponse,
} from '../src/schemas.ts';
import { VariantGenerationError } from '../src/generation/seam.ts';
import type { VariantGenerator } from '../src/generation/seam.ts';
import { assertWithinCap, fetchImportSource, MAX_FETCH_BYTES } from '../src/import/source.ts';
import { api, bootstrapRoom, expectStatus, startServer, type TestServer } from './helpers.ts';

/**
 * L14c-2: drop-to-import. A PRD, a page or a note becomes a linked brief + prototype,
 * the page fetch cannot be turned into a request to the server's own network, and a
 * generator failure costs the prototype rather than the room.
 */

const servers: TestServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function newServer(options: Parameters<typeof startServer>[0] = {}): Promise<TestServer> {
  const server = await startServer(options);
  servers.push(server);
  return server;
}

const PRD = [
  '# Checkout redesign',
  '',
  'We are rebuilding the checkout page so a returning customer can pay in two taps.',
  '',
  '## Goals',
  '- Show the saved card first, with a change link',
  '- Keep the order summary visible on a 390px phone',
  '- Ask for the promo code only when one exists',
  '',
  '## Open questions',
  '- Do we keep the express-pay button above the fold?',
].join('\n');

async function snapshot(server: TestServer, roomId: string, token: string): Promise<RoomSnapshot> {
  return expectStatus(await api<RoomSnapshot>(server, 'GET', `/rooms/${roomId}`, { token }), 200);
}

async function history(
  server: TestServer,
  roomId: string,
  objectId: string,
  token: string,
): Promise<CardHistoryResponse> {
  return expectStatus(
    await api<CardHistoryResponse>(server, 'GET', `/rooms/${roomId}/cards/${objectId}/history`, { token }),
    200,
  );
}

describe('import: a pasted PRD becomes a linked pair', () => {
  it('lands a brief, a prototype beside it, and a drives edge, with both sources recorded', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);

    const imported = expectStatus(
      await api<ImportResponse>(server, 'POST', `/rooms/${fixture.roomId}/import`, {
        token: fixture.memberToken,
        body: { kind: 'markdown', text: PRD, x: 60, y: 40 },
      }),
      201,
    );

    // The brief is the document: its own heading is the title, its bullets are goals.
    expect(imported.status).toBe('imported');
    expect(imported.brief.type).toBe('brief');
    expect(imported.brief.title).toBe('Checkout redesign');
    expect(imported.brief.goals.map((goal) => goal.label)).toEqual([
      'Show the saved card first, with a change link',
      'Keep the order summary visible on a 390px phone',
      'Ask for the promo code only when one exists',
    ]);
    expect(imported.brief.openQuestions.map((item) => item.label)).toEqual([
      'Do we keep the express-pay button above the fold?',
    ]);
    expect(imported.brief.x).toBe(60);
    expect(imported.brief.y).toBe(40);

    // The prototype sits beside the brief, not on top of it.
    expect(imported.prototype).not.toBeNull();
    const prototype = imported.prototype as Card & { type: 'prototype' };
    expect(prototype.type).toBe('prototype');
    expect(prototype.x).toBeGreaterThan(imported.brief.x + imported.brief.width);
    expect(prototype.y).toBe(imported.brief.y);
    expect(prototype.source.html).toContain('Checkout redesign');
    expect(prototype.checkBar.length).toBeGreaterThan(0);

    // One typed edge, brief -> prototype.
    expect(imported.edge?.relation).toBe('drives');
    expect(imported.edge?.from).toEqual({ kind: 'object', objectId: imported.brief.id });
    expect(imported.edge?.to).toEqual({ kind: 'object', objectId: prototype.id });

    // Both revisions say where their content came from; the prototype names the brief.
    const briefHistory = await history(server, fixture.roomId, imported.brief.id, fixture.memberToken);
    expect(briefHistory.revisions[0]?.source?.kind).toBe('import-markdown');
    expect(briefHistory.revisions[0]?.source?.ref).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(briefHistory.revisions[0]?.source?.fetchedAt).toBeNull();
    const prototypeHistory = await history(server, fixture.roomId, prototype.id, fixture.memberToken);
    expect(prototypeHistory.revisions[0]?.source).toEqual({
      kind: 'generated',
      ref: imported.brief.id,
      fetchedAt: null,
    });

    // Both cards and the edge are in the room, and the generation names its fallback.
    const state = await snapshot(server, fixture.roomId, fixture.ownerToken);
    const ids = state.cards.map((card) => card.id);
    expect(ids).toContain(imported.brief.id);
    expect(ids).toContain(prototype.id);
    expect(state.edges.map((edge) => edge.id)).toContain(imported.edge?.id);
    expect(imported.generation.status).toBe('generated');
  });

  it('imports a screenshot note as text and says that no image was read', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);

    const imported = expectStatus(
      await api<ImportResponse>(server, 'POST', `/rooms/${fixture.roomId}/import`, {
        token: fixture.memberToken,
        body: { kind: 'note', text: 'Screenshot: the cart icon is missing its badge on mobile.' },
      }),
      201,
    );

    expect(imported.source.kind).toBe('import-note');
    expect(imported.note).toContain('no image is read');
    const briefHistory = await history(server, fixture.roomId, imported.brief.id, fixture.memberToken);
    expect(briefHistory.revisions[0]?.source?.kind).toBe('import-note');
  });

  it('is idempotent per source: the same text twice is one pair and a named 409', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);

    const first = expectStatus(
      await api<ImportResponse>(server, 'POST', `/rooms/${fixture.roomId}/import`, {
        token: fixture.memberToken,
        body: { kind: 'markdown', text: PRD },
      }),
      201,
    );
    const second = await api<{ code: string; message: string }>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/import`,
      { token: fixture.memberToken, body: { kind: 'markdown', text: `\n${PRD}\n` } },
    );
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('already-imported');
    expect(second.body.message).toContain(first.brief.id);

    const state = await snapshot(server, fixture.roomId, fixture.memberToken);
    expect(state.cards.filter((card) => card.type === 'brief').length).toBe(1);
    expect(state.cards.filter((card) => card.type === 'prototype').length).toBe(1);
  });
});

describe('import: the URL fetch cannot reach the server’s own network', () => {
  const refused: readonly { readonly url: string; readonly why: string }[] = [
    { url: 'http://localhost:3000/admin', why: 'localhost' },
    { url: 'http://127.0.0.1/', why: 'loopback' },
    { url: 'http://169.254.169.254/latest/meta-data/', why: 'link-local metadata' },
    { url: 'http://10.0.0.5/internal', why: 'RFC1918 10/8' },
    { url: 'http://192.168.1.1/router', why: 'RFC1918 192.168/16' },
    { url: 'http://[::1]/', why: 'IPv6 loopback' },
  ];

  for (const { url, why } of refused) {
    it(`refuses ${why} with a named error and writes no card`, async () => {
      const server = await newServer();
      const fixture = await bootstrapRoom(server);
      const before = await snapshot(server, fixture.roomId, fixture.ownerToken);

      const answer = await api<{ code: string; message: string }>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/import`,
        { token: fixture.memberToken, body: { kind: 'url', url } },
      );
      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('import-blocked');
      expect(answer.body.message).toContain('refusing to fetch');

      const after = await snapshot(server, fixture.roomId, fixture.ownerToken);
      expect(after.cards.length).toBe(before.cards.length);
      expect(after.edges.length).toBe(before.edges.length);
    });
  }

  it('re-validates a redirect and never requests the private hop it points at', async () => {
    const requested: string[] = [];
    const transport = async (url: URL) => {
      requested.push(url.toString());
      return {
        status: 302,
        location: 'http://127.0.0.1/secret',
        contentType: '',
        body: Buffer.alloc(0),
      };
    };

    await expect(fetchImportSource('http://93.184.216.34/start', transport)).rejects.toMatchObject({
      status: 400,
      code: 'import-blocked',
    });
    // The first hop was fetched; the private hop was refused before any request.
    expect(requested).toEqual(['http://93.184.216.34/start']);
  });

  it('refuses a body over the byte cap and writes no card', async () => {
    const transport = async () => ({
      status: 200,
      location: null,
      contentType: 'text/plain',
      body: Buffer.alloc(MAX_FETCH_BYTES + 1, 0x61),
    });

    await expect(fetchImportSource('http://93.184.216.34/big', transport)).rejects.toMatchObject({
      code: 'import-limit',
    });
    expect(() => assertWithinCap(MAX_FETCH_BYTES)).not.toThrow();
    expect(() => assertWithinCap(MAX_FETCH_BYTES + 1)).toThrowError(/import limit/);

    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const answer = await api<{ code: string; message: string }>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/import`,
      { token: fixture.memberToken, body: { kind: 'markdown', text: 'x'.repeat(20_001) } },
    );
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('import-limit');
    const state = await snapshot(server, fixture.roomId, fixture.ownerToken);
    expect(state.cards.length).toBe(0);
  });
});

describe('import: generation goes through the room’s seam', () => {
  it('drafts the prototype with the deterministic fallback when no provider is configured', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);

    const imported = expectStatus(
      await api<ImportResponse>(server, 'POST', `/rooms/${fixture.roomId}/import`, {
        token: fixture.memberToken,
        body: { kind: 'markdown', text: PRD },
      }),
      201,
    );

    expect(imported.generation.status).toBe('generated');
    expect(imported.prototype?.source.html).toContain('kiln-import');
    expect(imported.prototype?.source.html).toContain('Checkout redesign');
    expect(imported.edge).not.toBeNull();
  });

  it('keeps the brief and names the reason when the provider fails, writing no prototype', async () => {
    const failing: VariantGenerator = {
      async generate() {
        throw new VariantGenerationError('upstream', 'the provider could not be reached');
      },
      async compose() {
        throw new VariantGenerationError('upstream', 'the provider could not be reached');
      },
    };
    const server = await newServer({ variantGenerator: failing });
    const fixture = await bootstrapRoom(server);

    const imported = expectStatus(
      await api<ImportResponse>(server, 'POST', `/rooms/${fixture.roomId}/import`, {
        token: fixture.memberToken,
        body: { kind: 'markdown', text: PRD },
      }),
      201,
    );

    expect(imported.prototype).toBeNull();
    expect(imported.edge).toBeNull();
    expect(imported.generation.status).toBe('unavailable');
    expect(imported.generation.status === 'unavailable' ? imported.generation.reason : '').toContain(
      'could not be reached',
    );

    // The brief is real and readable; nothing else was written.
    const state = await snapshot(server, fixture.roomId, fixture.ownerToken);
    expect(state.cards.map((card) => card.id)).toEqual([imported.brief.id]);
    expect(state.edges.length).toBe(0);
    const briefHistory = await history(server, fixture.roomId, imported.brief.id, fixture.ownerToken);
    expect(briefHistory.revisions.length).toBe(1);
  });
});

describe('import: the role gate', () => {
  it('refuses an observer and writes nothing', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);

    const invite = expectStatus(
      await api<InviteResponse>(server, 'POST', `/rooms/${fixture.roomId}/invites`, {
        token: fixture.ownerToken,
        body: { role: 'observer' },
      }),
      201,
    );
    const joined = expectStatus(
      await api<JoinedInviteResponse>(server, 'POST', `/invites/${invite.code}/join`, {
        body: { displayName: 'Sam' },
      }),
      201,
    );

    const refused = await api<{ code: string }>(server, 'POST', `/rooms/${fixture.roomId}/import`, {
      token: joined.token,
      body: { kind: 'markdown', text: PRD },
    });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('forbidden');

    const state = await snapshot(server, fixture.roomId, fixture.ownerToken);
    expect(state.cards.length).toBe(0);
  });
});
