import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorEnvelope } from '@kiln/protocol';
import { DeterministicVariantGenerator } from '../src/generation/deterministic.ts';
import type { CreatedLoopResponse, RaceResponse, RoomProviderResponse } from '../src/schemas.ts';
import {
  api,
  bootstrapRoom,
  expectStatus,
  startServer,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

/**
 * Two sentinel keys, assembled at runtime: the hygiene gate rejects any committed
 * string that looks like a provider key, and these only have to be distinctive enough
 * that a leak anywhere would be unmistakable.
 */
const KEY_A = ['fw', 'room', 'alpha', 'never', 'leak', 'a1'].join('_');
const KEY_B = ['fw', 'room', 'beta', 'never', 'leak', 'b1'].join('_');

/** The raced prototype: two checks, so a stub can score 1 or 1/2 by its own source. */
const racedPrototype = {
  type: 'prototype',
  title: 'Provider race mock',
  source: {
    html: '<main id="app"><h1>Welcome</h1></main>',
    css: 'body { margin: 0; }',
    js: 'document.title = "ready";',
  },
  viewport: 'desktop',
  checkBar: [
    { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
    {
      kind: 'overflow',
      checkId: 'chk_0002',
      label: 'No horizontal scroll at 390px',
      viewportWidth: 390,
      maxHorizontalOverflowPx: 0,
    },
  ],
};

type Stub = {
  readonly baseUrl: string;
  readonly requests: IncomingMessage[];
  readonly authorizations: string[];
  readonly close: () => Promise<void>;
};

/** One OpenAI-compatible chat-completions endpoint, answering with `js` as the variant. */
async function startStub(label: string, js: string): Promise<Stub> {
  const requests: IncomingMessage[] = [];
  const authorizations: string[] = [];
  const server: Server = createServer((request, response) => {
    requests.push(request);
    authorizations.push(request.headers.authorization ?? '');
    request.resume();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                variants: [
                  {
                    direction: { label, rationale: `answered by the ${label} endpoint` },
                    source: {
                      html: '<main id="app"><h1>Welcome</h1></main>',
                      css: 'body { margin: 0; }',
                      js,
                    },
                  },
                ],
              }),
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the stub did not bind');
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    authorizations,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let server: TestServer;
let fixture: RoomFixture;
const responses: unknown[] = [];
const stubs: Stub[] = [];

beforeEach(async () => {
  server = await startServer({ variantGenerator: new DeterministicVariantGenerator() });
  fixture = await bootstrapRoom(server);
  responses.length = 0;
});

afterEach(async () => {
  await server.close();
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
  vi.restoreAllMocks();
});

/** Every call is recorded, so a leak assertion can look at all of them at once. */
async function call<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  token: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const response = await api<T>(server, method, path, {
    token,
    ...(body === undefined ? {} : { body }),
  });
  responses.push(response.body);
  return response;
}

type ProviderBody = { baseUrl: string; model: string; apiKey?: string };

/** A successful PUT. The refusal cases call the route directly, typed as an error. */
async function setProvider(
  token: string,
  roomId: string,
  body: ProviderBody,
): Promise<{ status: number; body: RoomProviderResponse }> {
  return call<RoomProviderResponse>('PUT', `/rooms/${roomId}/provider`, token, body);
}

/** A prototype card plus a loop over it, in the given room. */
async function startLoop(roomId: string, token: string): Promise<{ loopId: string; cardId: string }> {
  const card = expectStatus(
    await call<{ id: string }>('POST', `/rooms/${roomId}/cards`, token, {
      content: racedPrototype,
      x: 100,
      y: 100,
      width: 320,
      height: 240,
      zIndex: 1,
    }),
    201,
  );
  const created = expectStatus(
    await call<CreatedLoopResponse>('POST', `/rooms/${roomId}/loops`, token, {
      objectId: card.id,
      metricName: 'check-pass-rate',
      direction: 'maximize',
      iterationBudget: 4,
    }),
    201,
  );
  return { loopId: created.loop.id, cardId: card.id };
}

async function race(roomId: string, token: string, loopId: string): Promise<RaceResponse> {
  return expectStatus(
    await call<RaceResponse>('POST', `/rooms/${roomId}/loops/${loopId}/race`, token, { count: 1 }),
    201,
  );
}

describe('a provider that belongs to the room', () => {
  it('races two rooms against two endpoints in one process, each scoring its own', async () => {
    const stubA = await startStub('from-alpha', 'document.title = "alpha";');
    const stubB = await startStub('from-beta', 'console.error("beta candidate");');
    stubs.push(stubA, stubB);

    // A second room, so the two races run in one server process.
    const other = expectStatus(
      await call<{
        room: { id: string };
        token: string;
        sponsor: { id: string };
      }>('POST', '/rooms', fixture.ownerToken, {
        name: 'Beta room',
        owner: { displayName: 'Ben', color: '#22aa66', badge: 'ben-1' },
      }),
      201,
    );

    expectStatus(
      await setProvider(fixture.ownerToken, fixture.roomId, {
        baseUrl: stubA.baseUrl,
        model: 'alpha-model',
        apiKey: KEY_A,
      }),
      200,
    );
    expectStatus(
      await setProvider(other.token, other.room.id, {
        baseUrl: stubB.baseUrl,
        model: 'beta-model',
        apiKey: KEY_B,
      }),
      200,
    );

    const alpha = await startLoop(fixture.roomId, fixture.ownerToken);
    const beta = await startLoop(other.room.id, other.token);
    const alphaRace = await race(fixture.roomId, fixture.ownerToken, alpha.loopId);
    const betaRace = await race(other.room.id, other.token, beta.loopId);

    // Each room was answered by its own endpoint, and scored what that endpoint sent:
    // alpha's clean candidate passes both checks, beta's console.error fails one.
    expect(alphaRace.variants[0]?.variant.label).toBe('from-alpha');
    expect(alphaRace.variants[0]?.trial.score).toBe(1);
    expect(alphaRace.keptVariantId).not.toBeNull();

    expect(betaRace.variants[0]?.variant.label).toBe('from-beta');
    expect(betaRace.variants[0]?.trial.score).toBe(0.5);
    expect(betaRace.keptVariantId).toBeNull();

    // One request each, and each carried that room's key and model.
    expect(stubA.requests).toHaveLength(1);
    expect(stubB.requests).toHaveLength(1);
    expect(stubA.authorizations).toEqual([`Bearer ${KEY_A}`]);
    expect(stubB.authorizations).toEqual([`Bearer ${KEY_B}`]);
  });

  it('never returns the key, and never logs or reports it', async () => {
    const stub = await startStub('from-alpha', 'document.title = "alpha";');
    stubs.push(stub);
    const consoleError = vi.spyOn(console, 'error');
    const consoleLog = vi.spyOn(console, 'log');

    const set = expectStatus(
      await setProvider(fixture.ownerToken, fixture.roomId, {
        baseUrl: stub.baseUrl,
        model: 'alpha-model',
        apiKey: KEY_A,
      }),
      200,
    );
    expect(set.keySet).toBe(true);
    expect(JSON.stringify(set)).not.toContain(KEY_A);

    // A second PUT without a key keeps the stored one, and still does not echo it.
    const updated = expectStatus(
      await setProvider(fixture.ownerToken, fixture.roomId, {
        baseUrl: stub.baseUrl,
        model: 'alpha-model-v2',
      }),
      200,
    );
    expect(updated.model).toBe('alpha-model-v2');
    expect(updated.keySet).toBe(true);

    const read = expectStatus(
      await call<RoomProviderResponse>('GET', `/rooms/${fixture.roomId}/provider`, fixture.ownerToken),
      200,
    );
    expect(read.baseUrl).toBe(stub.baseUrl);
    expect(read.keySet).toBe(true);
    expect(JSON.stringify(read)).not.toContain(KEY_A);

    const loop = await startLoop(fixture.roomId, fixture.ownerToken);
    await race(fixture.roomId, fixture.ownerToken, loop.loopId);

    // The key still works after the update that did not carry it.
    expect(stub.authorizations).toEqual([`Bearer ${KEY_A}`]);

    const everything = JSON.stringify(responses);
    expect(everything).not.toContain(KEY_A);
    for (const call of [...consoleError.mock.calls, ...consoleLog.mock.calls]) {
      expect(JSON.stringify(call)).not.toContain(KEY_A);
    }
  });

  it('fails only the room whose endpoint is bad, with a named error and no key', async () => {
    const stub = await startStub('from-alpha', 'document.title = "alpha";');
    stubs.push(stub);
    expectStatus(
      await setProvider(fixture.ownerToken, fixture.roomId, {
        baseUrl: stub.baseUrl,
        model: 'alpha-model',
        apiKey: KEY_A,
      }),
      200,
    );

    // A third room pointed at a port nothing listens on.
    const broken = expectStatus(
      await call<{ room: { id: string }; token: string }>('POST', '/rooms', fixture.ownerToken, {
        name: 'Broken room',
        owner: { displayName: 'Cleo', color: '#6b4dd1', badge: 'cleo-1' },
      }),
      201,
    );
    expectStatus(
      await setProvider(broken.token, broken.room.id, {
        baseUrl: 'http://127.0.0.1:1/v1',
        model: 'nowhere',
        apiKey: KEY_B,
      }),
      200,
    );
    const brokenLoop = await startLoop(broken.room.id, broken.token);
    const failure = await call<ErrorEnvelope>(
      'POST',
      `/rooms/${broken.room.id}/loops/${brokenLoop.loopId}/race`,
      broken.token,
      { count: 1 },
    );
    expect(failure.status).toBe(502);
    expect(failure.body.type).toBe('error');
    expect(JSON.stringify(failure.body)).not.toContain(KEY_B);
    expect(JSON.stringify(failure.body)).not.toContain('127.0.0.1');

    // The working room is untouched by the broken one.
    const loop = await startLoop(fixture.roomId, fixture.ownerToken);
    const healthy = await race(fixture.roomId, fixture.ownerToken, loop.loopId);
    expect(healthy.variants[0]?.variant.label).toBe('from-alpha');
  });

  it('keeps the deterministic sweep for a room with no provider row', async () => {
    const stub = await startStub('from-alpha', 'document.title = "alpha";');
    stubs.push(stub);
    // The fixture room has no provider row, and no other room is configured.
    const loop = await startLoop(fixture.roomId, fixture.ownerToken);
    const raced = await race(fixture.roomId, fixture.ownerToken, loop.loopId);

    expect(raced.variants[0]?.variant.label).toMatch(/^race /);
    expect(stub.requests).toHaveLength(0);
    const read = await call<ErrorEnvelope>('GET', `/rooms/${fixture.roomId}/provider`, fixture.ownerToken);
    expect(read.status).toBe(404);
    expect(asError(read.body).code).toBe('not-found');
  });

  it('is the owner’s setting alone, and needs a key the first time', async () => {
    const stub = await startStub('from-alpha', 'document.title = "alpha";');
    stubs.push(stub);

    const attempt = (token: string, body: ProviderBody) =>
      call<ErrorEnvelope>('PUT', `/rooms/${fixture.roomId}/provider`, token, body);

    const fromMember = await attempt(fixture.memberToken, {
      baseUrl: stub.baseUrl,
      model: 'm',
      apiKey: KEY_A,
    });
    expect(fromMember.status).toBe(403);
    expect(asError(fromMember.body).message).toContain('only the owner');

    const fromAgent = await attempt(fixture.agentToken, {
      baseUrl: stub.baseUrl,
      model: 'm',
      apiKey: KEY_A,
    });
    expect(fromAgent.status).toBe(403);

    const noKey = await attempt(fixture.ownerToken, { baseUrl: stub.baseUrl, model: 'm' });
    expect(noKey.status).toBe(400);
    expect(asError(noKey.body).message).toContain('apiKey');

    const badUrl = await attempt(fixture.ownerToken, {
      baseUrl: 'not-a-url',
      model: 'm',
      apiKey: KEY_A,
    });
    expect(badUrl.status).toBe(400);
    expect(asError(badUrl.body).message).toContain('baseUrl');

    const memberRead = await call<ErrorEnvelope>(
      'GET',
      `/rooms/${fixture.roomId}/provider`,
      fixture.memberToken,
    );
    expect(memberRead.status).toBe(403);
  });
});

function asError(body: unknown): ErrorEnvelope {
  return ErrorEnvelope.parse(body);
}
