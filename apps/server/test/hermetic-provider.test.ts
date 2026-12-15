import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreatedLoopResponse, RaceResponse } from '../src/schemas.ts';
import {
  api,
  bootstrapRoom,
  expectStatus,
  startServer,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

/**
 * A judge's shell carries a provider key (OPENAI_API_KEY, FIREWORKS_API_KEY or
 * KILN_VARIANT_API_KEY) with KILN_VARIANT_GENERATOR unset. The suite must stay
 * offline in that shell: the default test server never resolves the live provider,
 * and a race completes on the deterministic sweep instead of calling out.
 *
 * The sentinel is assembled at runtime so the hygiene gate does not read it as a
 * committed key. The base URL points at a closed local port, so any outbound call
 * would fail the race loudly rather than silently succeed.
 */
const SENTINEL_KEY = ['fw', 'judge', 'shell', 'key', 'never', 'leak', '7d'].join('_');
const UNREACHABLE_BASE_URL = 'http://127.0.0.1:9';

const ENV_NAMES = [
  'KILN_VARIANT_GENERATOR',
  'KILN_VARIANT_API_KEY',
  'KILN_VARIANT_BASE_URL',
  'FIREWORKS_API_KEY',
  'FIREWORKS_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
] as const;

const racedPrototype = {
  type: 'prototype',
  title: 'Hermetic race mock',
  source: {
    html: '<main id="app"><h1>Welcome</h1></main>',
    css: '#app { width: {{appWidth}}px; }',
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

let server: TestServer;
let fixture: RoomFixture;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const name of ENV_NAMES) {
    savedEnv[name] = process.env[name];
    delete process.env[name];
  }
  // The judge's shell: a provider key is present, the selector override is not.
  process.env['OPENAI_API_KEY'] = SENTINEL_KEY;
  process.env['OPENAI_BASE_URL'] = UNREACHABLE_BASE_URL;
  // No generator injected: this is the default server construction path.
  server = await startServer();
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

describe('hermetic default server', () => {
  it('races on the deterministic sweep when a provider key is set and no override is configured', async () => {
    const card = expectStatus(
      await api<{ id: string }>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
        token: fixture.ownerToken,
        body: { content: racedPrototype, x: 120, y: 80, width: 320, height: 240, zIndex: 1 },
      }),
      201,
    );
    const created = expectStatus(
      await api<CreatedLoopResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops`, {
        token: fixture.ownerToken,
        body: {
          objectId: card.id,
          metricName: 'check-pass-rate',
          direction: 'maximize',
          iterationBudget: 4,
        },
      }),
      201,
    );

    const raced = expectStatus(
      await api<RaceResponse>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/loops/${created.loop.id}/race`,
        { token: fixture.ownerToken, body: { count: 3, direction: { label: 'tight-hero' } } },
      ),
      201,
    );

    // Deterministic sweep: one clean candidate and two degraded ones, no network.
    expect(raced.variants.map((entry) => entry.variant.direction.label)).toEqual([
      'tight-hero 1',
      'tight-hero 2',
      'tight-hero 3',
    ]);
    expect(raced.variants[0]?.variant.direction.rationale).toContain('deterministic sweep 1');
    expect(raced.variants[0]?.trial.score).toBe(1);
    expect(raced.keptVariantId).toBe(raced.variants[0]?.variant.id);
  });
});
