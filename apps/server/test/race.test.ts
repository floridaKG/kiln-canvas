import {
  CheckSuite,
  LiveCheckBar,
  PrototypeCard,
  RevisionId,
  type LiveCheck,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeterministicVariantGenerator } from '../src/generation/deterministic.ts';
import { OpenAiCompatibleVariantGenerator } from '../src/generation/openai-compatible.ts';
import {
  DEFAULT_VARIANT_BASE_URL,
  DEFAULT_VARIANT_MODEL,
  resolveVariantProvider,
} from '../src/generation/provider.ts';
import { selectGeneratorKind, variantGeneratorFromEnv } from '../src/generation/select.ts';
import { VariantGenerationError } from '../src/generation/seam.ts';
import type { CreatedLoopResponse, LoopTreeResponse, RaceResponse } from '../src/schemas.ts';
import {
  TestSocket,
  api,
  bootstrapRoom,
  createCard,
  expectStatus,
  startServer,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

/**
 * The raced prototype. One placeholder the sweep can move, and three assertions that
 * can each be degraded on their own, so the offline generator produces a real spread:
 * 1, 2/3 and 1/3, with exactly one clean candidate.
 */
const checkBar = LiveCheckBar.parse([
  { kind: 'console-error', checkId: 'chk_race001', label: 'No console errors', maxErrors: 0 },
  {
    kind: 'overflow',
    checkId: 'chk_race002',
    label: 'No horizontal scroll at 390px',
    viewportWidth: 390,
    maxHorizontalOverflowPx: 0,
  },
  {
    kind: 'dom-assertion',
    checkId: 'chk_race003',
    label: 'The call to action is present',
    selector: '#cta',
    assertion: 'exists',
  },
]);

const racedPrototype = {
  type: 'prototype',
  title: 'Race mock',
  source: {
    html: '<main id="app"><h1>Welcome</h1><button id="cta">Get started</button></main>',
    css: '#app { width: {{appWidth}}px; }',
    js: 'console.log("ready");',
  },
  viewport: 'desktop',
  checkBar,
};

// Assembled at runtime on purpose: the hygiene gate rejects any committed string
// that looks like a provider key, and this sentinel must never be one. It only
// has to be long and distinctive enough that a leak would be unmistakable.
const SENTINEL_KEY = ['fw', 'sentinel', 'key', 'never', 'leak', '9f2c'].join('_');
const REV_BASE = RevisionId.parse('rev_0000000000000001');
const REV_OTHER = RevisionId.parse('rev_0000000000000002');
const ENV_NAMES = [
  'KILN_VARIANT_GENERATOR',
  'KILN_VARIANT_BASE_URL',
  'KILN_VARIANT_API_KEY',
  'KILN_VARIANT_MODEL',
  'FIREWORKS_API_KEY',
  'FIREWORKS_BASE_URL',
  'FIREWORKS_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_MODEL',
] as const;

let server: TestServer;
let fixture: RoomFixture;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  // No key, no override: every server in this file is offline by default.
  for (const name of ENV_NAMES) {
    savedEnv[name] = process.env[name];
    delete process.env[name];
  }
  server = await startServer({ variantGenerator: new DeterministicVariantGenerator() });
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  await server.close();
  for (const name of ENV_NAMES) {
    const value = savedEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function cardOf(source: PrototypeCard['source'] = racedPrototype.source): PrototypeCard {
  return PrototypeCard.parse({
    type: 'prototype',
    id: 'obj_0000000000000001',
    roomId: 'room_000000000000001',
    ownerSponsorId: 'spn_000000000000001',
    title: racedPrototype.title,
    source,
    viewport: 'desktop',
    checkBar,
    x: 120,
    y: 80,
    width: 320,
    height: 240,
    zIndex: 1,
    lastCheckRunId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
}

function suiteOf(checks: readonly LiveCheck[] = checkBar): CheckSuite {
  return CheckSuite.parse({
    id: 'sut_0000000000000001',
    roomId: 'room_000000000000001',
    objectId: 'obj_0000000000000001',
    name: 'race suite',
    checks,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
}

type RaceFixture = {
  readonly cardId: string;
  readonly baseRevision: Revision;
  readonly loop: CreatedLoopResponse['loop'];
  readonly suite: CheckSuite;
};

async function startLoop(iterationBudget = 6): Promise<RaceFixture> {
  const card = await createCard(server, fixture, racedPrototype);
  const created = expectStatus(
    await api<CreatedLoopResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops`, {
      token: fixture.ownerToken,
      body: {
        objectId: card.id,
        metricName: 'check-pass-rate',
        direction: 'maximize',
        iterationBudget,
      },
    }),
    201,
  );
  const snapshot = await room();
  const baseRevision = snapshot.revisions.find((entry) => entry.objectId === card.id);
  if (baseRevision === undefined) throw new Error(`card ${card.id} has no revisions`);
  return { cardId: card.id, baseRevision, loop: created.loop, suite: created.suite };
}

async function room(): Promise<RoomSnapshot> {
  return expectStatus(
    await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
    200,
  );
}

async function raceRequest(race: RaceFixture, body: unknown): Promise<RaceResponse> {
  return expectStatus(
    await api<RaceResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops/${race.loop.id}/race`, {
      token: fixture.ownerToken,
      body,
    }),
    201,
  );
}

async function tree(race: RaceFixture): Promise<LoopTreeResponse> {
  return expectStatus(
    await api<LoopTreeResponse>(server, 'GET', `/rooms/${fixture.roomId}/loops/${race.loop.id}`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

describe('deterministic variant generator', () => {
  it('sweeps the placeholder into distinct sources with exactly one clean candidate', async () => {
    const generator = new DeterministicVariantGenerator();
    const proposed = await generator.generate({
      card: cardOf(),
      baseRevision: { revisionId: REV_BASE, source: racedPrototype.source },
      suite: suiteOf(),
      count: 3,
      direction: { label: 'tight-hero', rationale: 'shave the hero until it fits' },
    });

    expect(proposed).toHaveLength(3);
    const css = proposed.map((entry) => entry.source.css);
    expect(new Set(css).size).toBe(3);
    expect(css[0]).toContain('320px');
    expect(css[1]).toContain('280px');
    expect(css[2]).toContain('240px');
    // Candidate 1 is clean, candidate 2 adds a console error, candidate 3 adds the
    // overflow probe as well: one degraded assertion each, in suite order.
    expect(proposed[0]?.source.js).not.toContain('console.error');
    expect(proposed[1]?.source.js).toContain('console.error');
    expect(proposed[2]?.source.css).toContain('kiln-race-probe-2');
    expect(proposed[0]?.direction.label).toBe('tight-hero 1');
    expect(proposed[0]?.direction.rationale).toContain('shave the hero until it fits');
    expect(proposed[0]?.direction.rationale).toContain('appWidth = 320');
  });

  it('composes through the same seam and reports a part the source does not have', async () => {
    const generator = new DeterministicVariantGenerator();
    const source = {
      html: '<main id="app"><section id="proof">Proof</section></main>',
      css: '#app { width: 320px; }',
      js: '',
    };
    const target = { html: '<main id="app"><h1>Hi</h1></main>', css: '#app { width: 900px; }', js: '' };
    const base = {
      card: cardOf(),
      sourceRevision: { revisionId: REV_BASE, source },
      targetRevision: { revisionId: REV_OTHER, source: target },
      suite: suiteOf(),
    };

    const composed = await generator.compose({
      ...base,
      parts: [{ selector: '#proof', granularity: 'element' }],
    });
    expect(composed.source.html).toContain('id="proof"');
    expect(composed.source.css).toBe('#app { width: 900px; }');
    expect(composed.direction.label).toBe('fused 1 part(s)');

    const missing = await generator
      .compose({ ...base, parts: [{ selector: '#missing', granularity: 'element' }] })
      .catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(VariantGenerationError);
    expect((missing as VariantGenerationError).failure).toBe('missing-parts');
  });
});

describe('race fan-out', () => {
  it('measures every candidate, keeps exactly the best passing one, and records the deltas', async () => {
    const race = await startLoop(6);
    const live = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);

    const result = await raceRequest(race, { count: 3, direction: { label: 'tight-hero' } });

    expect(result.variants).toHaveLength(3);
    const scores = result.variants.map((entry) => entry.trial.score);
    expect(new Set(scores).size).toBe(3);
    expect(scores[0]).toBe(1);
    expect(scores[1]).toBeCloseTo(2 / 3, 6);
    expect(scores[2]).toBeCloseTo(1 / 3, 6);
    // The loop baseline is 0 before its first trial, so each delta is its own score.
    expect(result.variants.map((entry) => entry.trial.scoreDelta)).toEqual(scores);

    const kept = result.variants.filter((entry) => entry.trial.outcome.outcome === 'keep');
    expect(kept).toHaveLength(1);
    expect(result.keptVariantId).toBe(result.variants[0]?.variant.id);
    expect(kept[0]?.trial.outcome).toEqual({
      outcome: 'keep',
      producedRevisionId: result.keptRevisionId,
    });
    expect(result.variants[1]?.trial.outcome).toEqual({ outcome: 'discard' });
    expect(result.variants[2]?.trial.outcome).toEqual({ outcome: 'discard' });
    // The loop itself carries where it stands: no parallel score shape.
    expect(result.loop.bestScore).toBe(1);
    expect(result.loop.bestVariantId).toBe(result.variants[0]?.variant.id);
    expect(result.loop.iterationsUsed).toBe(3);
    expect(result.branch.name).toBe(`race ${race.loop.id}`);
    expect(result.branch.headRevisionId).toBe(result.keptRevisionId);
    expect(result.variants.map((entry) => entry.variant.direction.label)).toEqual([
      'tight-hero 1',
      'tight-hero 2',
      'tight-hero 3',
    ]);
    // Every raced direction is a tree root that records why it was tried.
    expect(result.variants.map((entry) => entry.variant.parentVariantId)).toEqual([null, null, null]);
    expect(result.variants[0]?.variant.direction.rationale).toContain('deterministic sweep 1');

    const read = await tree(race);
    expect(read.variants.map((entry) => entry.state)).toEqual(['kept', 'discarded', 'discarded']);
    expect(read.variants[0]?.source?.css).toContain('320px');
    expect(read.variants[1]?.source?.js).toContain('console.error');
    expect(read.loop.bestScore).toBe(result.loop.bestScore);
    expect(read.loop.bestVariantId).toBe(result.loop.bestVariantId);

    // The kept candidate is what landed, on the race branch and on the card.
    const snapshot = await room();
    const landed = snapshot.revisions.find((entry) => entry.revisionId === result.keptRevisionId);
    if (landed?.payload.type !== 'prototype') throw new Error('the kept revision is not a prototype');
    expect(landed.payload.source).toEqual(result.variants[0]?.source);
    const card = snapshot.cards.find((entry) => entry.id === race.cardId);
    if (card?.type !== 'prototype') throw new Error('the raced card is not a prototype');
    expect(card.source).toEqual(result.variants[0]?.source);

    // Every candidate reaches a live socket as its own variant event, and the run that
    // measured it is persisted and broadcast before its trial. The loop update lands
    // last, carrying the best score and the delta of the trial that just arrived.
    let previousTrialSeq = 0;
    for (let index = 0; index < 3; index += 1) {
      const variantEvent = await live.next('server.variantCreated');
      expect(variantEvent.variant.loopId).toBe(race.loop.id);
      const runEvent = await live.next('server.checkRunRecorded');
      expect(runEvent.run.objectId).toBe(race.cardId);
      const trialEvent = await live.next('server.trialRecorded');
      expect(trialEvent.trial.loopId).toBe(race.loop.id);
      expect(variantEvent.seq).toBeLessThan(runEvent.seq);
      expect(trialEvent.seq).toBeGreaterThan(runEvent.seq);
      expect(trialEvent.seq).toBeGreaterThan(previousTrialSeq);
      previousTrialSeq = trialEvent.seq;
    }
    const loopEvent = await live.next('server.loopUpdated');
    expect(loopEvent.loopId).toBe(race.loop.id);
    expect(loopEvent.bestScore).toBe(1);
    expect(loopEvent.bestVariantId).toBe(result.variants[0]?.variant.id);
    // The delta of the last trial the race recorded (1/3 against a 0 baseline).
    expect(loopEvent.scoreDelta).toBeCloseTo(1 / 3, 6);
    expect(loopEvent.iterationsUsed).toBe(3);
    const revisionEvent = await live.next('server.revisionLanded');
    expect(revisionEvent.revision.revisionId).toBe(result.keptRevisionId);
    expect(revisionEvent.seq).toBeGreaterThan(loopEvent.seq);
    await live.close();
  });

  it('keeps the best passing candidate and breaks a tie by the earliest one', async () => {
    // A stub generator with a known spread: the best score arrives second and ties
    // with the third, so "best, then earliest" and "last passing" differ.
    const clean = {
      html: '<main id="app"><h1>Welcome</h1><button id="cta">Get started</button></main>',
      css: '#app { width: 320px; }',
      js: 'console.log("ready");',
    };
    const stub = {
      async generate(): Promise<
        readonly { direction: { label: string; rationale: string }; source: typeof clean }[]
      > {
        return [
          {
            direction: { label: 'wide', rationale: 'overflows' },
            source: { ...clean, css: '#app { width: 900px; }' },
          },
          { direction: { label: 'tight', rationale: 'fits' }, source: clean },
          {
            direction: { label: 'tighter', rationale: 'also fits' },
            source: { ...clean, css: '#app { width: 300px; }' },
          },
        ];
      },
      async compose(): Promise<{ direction: { label: string; rationale: string }; source: typeof clean }> {
        throw new Error('this stub only races');
      },
    };
    await server.close();
    server = await startServer({ variantGenerator: stub });
    fixture = await bootstrapRoom(server);
    const race = await startLoop(3);

    const result = await raceRequest(race, { count: 3 });
    expect(result.variants.map((entry) => entry.trial.score)).toEqual([2 / 3, 1, 1]);
    expect(result.keptVariantId).toBe(result.variants[1]?.variant.id);
    expect(result.variants[0]?.trial.outcome).toEqual({ outcome: 'discard' });
    expect(result.variants[1]?.trial.outcome.outcome).toBe('keep');
    expect(result.variants[2]?.trial.outcome).toEqual({ outcome: 'discard' });
    expect(result.loop.bestScore).toBe(1);
    expect(result.loop.bestVariantId).toBe(result.variants[1]?.variant.id);
  });

  it('reuses one race branch and converges when the budget is spent', async () => {
    const race = await startLoop(6);
    const first = await raceRequest(race, { count: 3 });
    const second = await raceRequest(race, { count: 3 });

    expect(second.branch.id).toBe(first.branch.id);
    expect(second.branch.parentRevisionId).toBe(first.branch.parentRevisionId);
    expect(second.branch.headRevisionId).toBe(second.keptRevisionId);
    expect(second.loop.iterationsUsed).toBe(6);
    expect(second.loop.status).toBe('converged');
    // Both races are in the tree: six directions, two of them kept.
    const read = await tree(race);
    expect(read.variants).toHaveLength(6);
    expect(read.variants.filter((entry) => entry.state === 'kept')).toHaveLength(2);

    const third = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/loops/${race.loop.id}/race`,
      { token: fixture.ownerToken, body: { count: 1 } },
    );
    expect(third.status).toBe(400);
    expect(JSON.stringify(third.body)).toContain('converged');
  });

  it('refuses a race that asks for more iterations than the loop has left', async () => {
    const race = await startLoop(2);
    const response = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/loops/${race.loop.id}/race`,
      { token: fixture.ownerToken, body: { count: 3 } },
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('iteration(s) left');
  });
});

function stubFetch(replies: readonly unknown[]): {
  readonly fetchImpl: typeof fetch;
  readonly calls: { readonly url: string; readonly init: RequestInit }[];
} {
  const queue = [...replies];
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    calls.push({ url: String(input), init: init ?? {} });
    const reply = queue.shift();
    if (reply === undefined) throw new Error('the stub ran out of replies');
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function chatReply(content: unknown): unknown {
  return { choices: [{ message: { content: JSON.stringify(content) } }] };
}

const proposedSource = {
  html: '<main id="app"><h1>Welcome</h1><button id="cta">Go</button></main>',
  css: '#app { width: 320px; }',
  js: 'console.log("ready");',
};

describe('openai-compatible provider generator', () => {
  it('asks the configured endpoint and model for variants and parses the reply strictly', async () => {
    const { fetchImpl, calls } = stubFetch([
      chatReply({
        variants: [
          { direction: { label: 'tight', rationale: 'fits 390' }, source: proposedSource },
          {
            direction: { label: 'tighter', rationale: 'fits 320' },
            source: { ...proposedSource, css: '#app { width: 300px; }' },
          },
        ],
      }),
    ]);
    const generator = new OpenAiCompatibleVariantGenerator({
      apiKey: SENTINEL_KEY,
      baseUrl: 'https://byo.example/v1/',
      model: 'house-model',
      fetchImpl,
    });

    const proposed = await generator.generate({
      card: cardOf(),
      baseRevision: { revisionId: REV_BASE, source: racedPrototype.source },
      suite: suiteOf(),
      count: 2,
      direction: { label: 'tight-hero', rationale: 'shave the hero' },
    });

    expect(proposed).toHaveLength(2);
    expect(proposed[0]?.direction.label).toBe('tight');
    expect(calls[0]?.url).toBe('https://byo.example/v1/chat/completions');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe(`Bearer ${SENTINEL_KEY}`);
    const body = JSON.parse(String(calls[0]?.init.body)) as {
      model: string;
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe('house-model');
    expect(body.messages).toHaveLength(2);
    expect(body.messages[1]?.content).toContain('shave the hero');
    expect(body.messages[1]?.content).toContain('chk_race002');
  });

  it('composes one candidate and rejects a reply that is not a candidate', async () => {
    const { fetchImpl } = stubFetch([
      chatReply({ direction: { label: 'fused', rationale: 'took the hero' }, source: proposedSource }),
      chatReply({ direction: { label: 'fused' } }),
    ]);
    const generator = new OpenAiCompatibleVariantGenerator({
      apiKey: SENTINEL_KEY,
      baseUrl: 'https://byo.example/v1',
      model: DEFAULT_VARIANT_MODEL,
      fetchImpl,
    });
    const base = {
      card: cardOf(),
      sourceRevision: { revisionId: REV_BASE, source: proposedSource },
      targetRevision: { revisionId: REV_OTHER, source: proposedSource },
      parts: [{ selector: '#app', granularity: 'element' as const }],
      suite: suiteOf(),
    };

    const composed = await generator.compose(base);
    expect(composed.source).toEqual(proposedSource);
    expect(composed.direction.rationale).toBe('took the hero');

    const malformed = await generator.compose(base).catch((error: unknown) => error);
    expect(malformed).toBeInstanceOf(VariantGenerationError);
    expect((malformed as VariantGenerationError).failure).toBe('malformed-reply');
    expect((malformed as VariantGenerationError).message).toContain('source');
    // The reason never quotes the prompt that produced the reply.
    expect((malformed as VariantGenerationError).message).not.toContain('Get started');
  });

  it('reports an unreachable provider and an empty reply as typed failures', async () => {
    const offline = new OpenAiCompatibleVariantGenerator({
      apiKey: SENTINEL_KEY,
      baseUrl: 'https://byo.example/v1',
      model: DEFAULT_VARIANT_MODEL,
      fetchImpl: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    const request = {
      card: cardOf(),
      baseRevision: { revisionId: REV_BASE, source: racedPrototype.source },
      suite: suiteOf(),
      count: 1,
    };
    const unreachable = await offline.generate(request).catch((error: unknown) => error);
    expect(unreachable).toBeInstanceOf(VariantGenerationError);
    expect((unreachable as VariantGenerationError).failure).toBe('upstream');
    expect((unreachable as VariantGenerationError).message).toContain('provider request failed');
    expect((unreachable as VariantGenerationError).message).not.toContain(SENTINEL_KEY);

    const { fetchImpl } = stubFetch([{ id: 'no-choices' }]);
    const empty = new OpenAiCompatibleVariantGenerator({
      apiKey: SENTINEL_KEY,
      baseUrl: 'https://byo.example/v1',
      model: DEFAULT_VARIANT_MODEL,
      fetchImpl,
    });
    const noContent = await empty.generate(request).catch((error: unknown) => error);
    expect((noContent as VariantGenerationError).failure).toBe('malformed-reply');
    expect((noContent as VariantGenerationError).message).toContain('no message content');
  });
});

describe('provider configuration', () => {
  /** Built at runtime so no credential-shaped literal reaches the tree. */
  const fakeKey = (vendor: string): string => [vendor, 'fake', 'key', 'for', 'tests'].join('-');

  it('resolves the defaults, and a generic variable beats a vendor-specific one', () => {
    // No key at all: no provider, and the room still races on the sweep.
    expect(resolveVariantProvider({})).toBeNull();

    const fireworks = resolveVariantProvider({ FIREWORKS_API_KEY: SENTINEL_KEY });
    expect(fireworks).toEqual({
      baseUrl: DEFAULT_VARIANT_BASE_URL,
      apiKey: SENTINEL_KEY,
      model: DEFAULT_VARIANT_MODEL,
    });

    // The Kiln name wins over the historical vendor name, which wins over the BYO name.
    expect(
      resolveVariantProvider({
        KILN_VARIANT_API_KEY: fakeKey('kiln'),
        FIREWORKS_API_KEY: fakeKey('fireworks'),
        OPENAI_API_KEY: fakeKey('openai'),
        KILN_VARIANT_BASE_URL: 'https://kiln.example/v1',
        FIREWORKS_BASE_URL: 'https://fw.example/v1',
        OPENAI_BASE_URL: 'https://oa.example/v1',
        KILN_VARIANT_MODEL: 'kiln-model',
        FIREWORKS_MODEL: 'fw-model',
        OPENAI_MODEL: 'oa-model',
      }),
    ).toEqual({
      baseUrl: 'https://kiln.example/v1',
      apiKey: fakeKey('kiln'),
      model: 'kiln-model',
    });
    expect(
      resolveVariantProvider({
        FIREWORKS_API_KEY: fakeKey('fireworks'),
        OPENAI_API_KEY: fakeKey('openai'),
        FIREWORKS_BASE_URL: 'https://fw.example/v1',
        OPENAI_BASE_URL: 'https://oa.example/v1',
        FIREWORKS_MODEL: 'fw-model',
        OPENAI_MODEL: 'oa-model',
      }),
    ).toEqual({
      baseUrl: 'https://fw.example/v1',
      apiKey: fakeKey('fireworks'),
      model: 'fw-model',
    });

    // A BYO endpoint works with the names an OpenAI-compatible setup already has.
    expect(
      resolveVariantProvider({
        OPENAI_API_KEY: fakeKey('openai'),
        OPENAI_BASE_URL: 'https://byo.example/v1',
        OPENAI_MODEL: 'byo-model',
      }),
    ).toEqual({
      baseUrl: 'https://byo.example/v1',
      apiKey: fakeKey('openai'),
      model: 'byo-model',
    });

    // An empty value is not a configured value.
    expect(resolveVariantProvider({ KILN_VARIANT_API_KEY: '   ' })).toBeNull();
  });

  it('sends a BYO base URL from the environment to the provider client', async () => {
    const { fetchImpl, calls } = stubFetch([
      chatReply({
        variants: [{ direction: { label: 'byo', rationale: 'local' }, source: proposedSource }],
      }),
    ]);
    const provider = resolveVariantProvider({
      OPENAI_API_KEY: SENTINEL_KEY,
      OPENAI_BASE_URL: 'https://byo.example/v1',
      OPENAI_MODEL: 'byo-model',
    });
    if (provider === null) throw new Error('the BYO environment should resolve a provider');
    const generator = new OpenAiCompatibleVariantGenerator({ ...provider, fetchImpl });

    const proposed = await generator.generate({
      card: cardOf(),
      baseRevision: { revisionId: REV_BASE, source: racedPrototype.source },
      suite: suiteOf(),
      count: 1,
    });
    expect(proposed).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://byo.example/v1/chat/completions');
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ model: 'byo-model' });
  });
});

describe('vendor neutrality', () => {
  /**
   * Structural guard: the provider client must hold no hostname, so no room can be
   * locked into one vendor by the module that talks HTTP. The only module allowed a
   * default endpoint is `provider.ts`, which is configuration rather than transport.
   */
  it('keeps every hostname out of the generator client modules', () => {
    const directory = fileURLToPath(new URL('../src/generation/', import.meta.url));
    const files = readdirSync(directory).filter((name) => name.endsWith('.ts'));
    const withHostname = files.filter((name) =>
      /https?:\/\/|fireworks\.ai|api\.openai\.com/.test(
        readFileSync(join(directory, name), 'utf8'),
      ),
    );
    expect(withHostname).toEqual(['provider.ts']);

    const client = readFileSync(join(directory, 'openai-compatible.ts'), 'utf8');
    expect(client).not.toContain('fireworks.ai');
    expect(client).not.toMatch(/https?:\/\//);
    // The default lives in the config module, where a UI switcher can override it.
    const config = readFileSync(join(directory, 'provider.ts'), 'utf8');
    expect(config).toContain(DEFAULT_VARIANT_BASE_URL);
  });
});

describe('generator selection', () => {
  it('defaults to the offline sweep and only reaches for a provider when told to', () => {
    expect(selectGeneratorKind({})).toBe('deterministic');
    expect(selectGeneratorKind({ FIREWORKS_API_KEY: SENTINEL_KEY })).toBe('provider');
    expect(selectGeneratorKind({ OPENAI_API_KEY: SENTINEL_KEY })).toBe('provider');
    expect(selectGeneratorKind({ KILN: '' })).toBe('deterministic');
    expect(
      selectGeneratorKind({ KILN_VARIANT_GENERATOR: 'deterministic', FIREWORKS_API_KEY: SENTINEL_KEY }),
    ).toBe('deterministic');
    expect(selectGeneratorKind({ KILN_VARIANT_GENERATOR: 'provider' })).toBe('provider');
    // The historical name still selects the same provider client.
    expect(selectGeneratorKind({ KILN_VARIANT_GENERATOR: 'nexus' })).toBe('provider');
    expect(() => selectGeneratorKind({ KILN_VARIANT_GENERATOR: 'gpt' })).toThrow(
      /provider or deterministic/,
    );
    expect(() => variantGeneratorFromEnv({ KILN_VARIANT_GENERATOR: 'provider' })).toThrow(
      /KILN_VARIANT_API_KEY/,
    );
    expect(variantGeneratorFromEnv({})).toBeInstanceOf(DeterministicVariantGenerator);
    expect(variantGeneratorFromEnv({ FIREWORKS_API_KEY: SENTINEL_KEY })).toBeInstanceOf(
      OpenAiCompatibleVariantGenerator,
    );
  });
});

describe('key hygiene', () => {
  it('never leaks the key when the provider path fails, in any body, message or log', async () => {
    process.env['KILN_VARIANT_API_KEY'] = SENTINEL_KEY;
    const captured: string[] = [];
    const capture = (...args: unknown[]): void => {
      captured.push(args.map((argument) => String(argument)).join(' '));
    };
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(capture);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(capture);
    try {
      const failing = new OpenAiCompatibleVariantGenerator({
        apiKey: process.env['KILN_VARIANT_API_KEY'] ?? '',
        baseUrl: 'https://byo.invalid/v1',
        model: DEFAULT_VARIANT_MODEL,
        fetchImpl: (async () => {
          throw new TypeError('connect ECONNREFUSED');
        }) as typeof fetch,
      });
      await server.close();
      server = await startServer({ variantGenerator: failing });
      fixture = await bootstrapRoom(server);
      const race = await startLoop(2);

      const response = await api(
        server,
        'POST',
        `/rooms/${fixture.roomId}/loops/${race.loop.id}/race`,
        { token: fixture.ownerToken, body: { count: 2 } },
      );
      expect(response.status).toBe(502);
      const body = JSON.stringify(response.body);
      expect(body).toContain('provider request failed');
      expect(body).not.toContain(SENTINEL_KEY);
      expect(body.toLowerCase()).not.toContain('authorization');
      expect(body).not.toContain('Bearer');

      // The thrown reason is clean too, not just the envelope built from it.
      const thrown = await failing
        .generate({
          card: cardOf(),
          baseRevision: {
            revisionId: REV_BASE,
            source: racedPrototype.source,
          },
          suite: suiteOf(),
          count: 1,
        })
        .catch((error: unknown) => error);
      expect(thrown).toBeInstanceOf(VariantGenerationError);
      const reason = thrown instanceof Error ? thrown.message : String(thrown);
      expect(reason).not.toContain(SENTINEL_KEY);
      expect(reason).not.toContain('Bearer');

      expect(captured.join('\n')).not.toContain(SENTINEL_KEY);
      // A failed race writes nothing: no variant, no trial, no revision.
      const after = await room();
      expect(after.revisions).toHaveLength(1);
      const read = await tree(race);
      expect(read.variants).toEqual([]);
      expect(read.loop.iterationsUsed).toBe(0);
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
      delete process.env['KILN_VARIANT_API_KEY'];
    }
  });
});
