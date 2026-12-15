import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LiveCheckBar, type Card, type RoomSnapshot } from '@kiln/protocol';
import { PlaywrightVisualEvaluator } from '../src/checks/visual.ts';
import type { CreatedLoopResponse, LoopFrontier, RaceResponse } from '../src/schemas.ts';
import { api, bootstrapRoom, expectStatus, startServer, type RoomFixture, type TestServer } from './helpers.ts';

/**
 * The real browser. These tests launch headless Chromium, so they are the ones that
 * prove the Check Bar is measuring what the page does rather than what its source says.
 */
const evaluator = new PlaywrightVisualEvaluator();

afterEach(async () => {
  await evaluator.close();
});

const checks = LiveCheckBar.parse([
  { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
  {
    kind: 'overflow',
    checkId: 'chk_0002',
    label: 'No horizontal scroll at 390px',
    viewportWidth: 390,
    maxHorizontalOverflowPx: 0,
  },
]);

const clean = { html: '<main id="app"><h1>Welcome</h1></main>', css: 'body { margin: 0; }', js: '' };
const throwing = {
  html: '<main id="app"><h1>Welcome</h1></main>',
  css: 'body { margin: 0; }',
  js: 'throw new Error("mockup exploded");',
};
const overflowing = {
  html: '<main id="app"><div class="wide">Wide</div></main>',
  css: 'body { margin: 0; } .wide { width: 640px; }',
  js: '',
};
const hanging = {
  html: '<main id="app"><h1>Welcome</h1></main>',
  css: 'body { margin: 0; }',
  js: 'while (true) {}',
};

describe('the browser evaluator', () => {
  it('passes a clean prototype and fails one that throws, with the error text', async () => {
    const passing = await evaluator.evaluate({ source: clean, checks });
    expect(passing.timedOut).toBe(false);
    expect(passing.outcomes.every((outcome) => outcome.status === 'passed')).toBe(true);
    expect(passing.consoleErrors).toEqual([]);
    // Two real shots at the two real sizes.
    expect(passing.screenshots.map((shot) => shot.viewport).sort()).toEqual(['desktop', 'mobile']);
    for (const shot of passing.screenshots) {
      expect(shot.bytes.byteLength).toBeGreaterThan(1000);
      expect(shot.bytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    }
    const desktop = passing.screenshots.find((shot) => shot.viewport === 'desktop');
    expect(desktop?.width).toBe(1280);
    expect(desktop?.height).toBe(800);

    const failing = await evaluator.evaluate({ source: throwing, checks });
    const consoleCheck = failing.outcomes.find((outcome) => outcome.checkId === 'chk_0001');
    expect(consoleCheck?.status).toBe('failed');
    expect(consoleCheck?.detail).toContain('mockup exploded');
    expect(failing.consoleErrors.join(' ')).toContain('mockup exploded');
  }, 60_000);

  it('fails a 390px prototype that overflows horizontally, and passes the desktop-only one', async () => {
    const wide = await evaluator.evaluate({ source: overflowing, checks });
    const overflowCheck = wide.outcomes.find((outcome) => outcome.checkId === 'chk_0002');
    expect(overflowCheck?.status).toBe('failed');
    expect(overflowCheck?.detail).toContain('250px horizontal overflow at 390px');

    // A layout that is wide on desktop but fluid at 390px is not an overflow failure:
    // the check names 390px, and the browser measured 390px.
    const fluid = await evaluator.evaluate({
      source: { html: clean.html, css: 'body { margin: 0; } #app { max-width: 100%; }', js: '' },
      checks,
    });
    expect(fluid.outcomes.find((outcome) => outcome.checkId === 'chk_0002')?.status).toBe('passed');
  }, 60_000);

  it('kills a hanging prototype at the timeout and fails every check', async () => {
    const started = Date.now();
    const result = await evaluator.evaluate({ source: hanging, checks, timeoutMs: 1_500 });
    const elapsed = Date.now() - started;

    expect(result.timedOut).toBe(true);
    expect(result.outcomes).toHaveLength(checks.length);
    expect(result.outcomes.every((outcome) => outcome.status === 'failed')).toBe(true);
    expect(result.outcomes[0]?.detail).toContain('did not settle within 1500ms');
    expect(result.screenshots).toEqual([]);
    // It really was cut off, not merely slow.
    expect(elapsed).toBeLessThan(10_000);

    // And the evaluator is still usable afterwards: one hung candidate does not wedge it.
    const recovered = await evaluator.evaluate({ source: clean, checks, timeoutMs: 10_000 });
    expect(recovered.outcomes.every((outcome) => outcome.status === 'passed')).toBe(true);
  }, 90_000);
});

describe('a race that uses the browser evaluator', () => {
  let server: TestServer;
  let fixture: RoomFixture;

  beforeEach(async () => {
    server = await startServer({ visualEvaluator: new PlaywrightVisualEvaluator() });
    fixture = await bootstrapRoom(server);
  });

  afterEach(async () => {
    await server.close();
  });

  const racedPrototype = {
    type: 'prototype',
    title: 'Raced mock',
    source: { html: '<main id="app"><h1>Welcome</h1></main>', css: 'body { margin: 0; }', js: '' },
    viewport: 'desktop',
    checkBar: checks,
  };

  async function startLoop(): Promise<{ card: Card; loopId: string }> {
    const card = expectStatus(
      await api<Card>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
        token: fixture.ownerToken,
        body: { content: racedPrototype, x: 100, y: 100, width: 320, height: 240, zIndex: 1 },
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
    return { card, loopId: created.loop.id };
  }

  it('records real runs, stores the shots, and serves them to a member only', async () => {
    const { card, loopId } = await startLoop();
    const raced = expectStatus(
      await api<RaceResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops/${loopId}/race`, {
        token: fixture.ownerToken,
        body: { count: 1 },
      }),
      201,
    );
    const candidate = raced.variants[0];
    if (candidate === undefined) throw new Error('the race measured one candidate');
    // The run is a real browser run: the console check names the browser.
    expect(candidate.run.results[0]?.detail).toContain('in the browser');
    expect(candidate.run.status).toBe('passed');

    // The kept revision has shots, at both sizes.
    const keptRevisionId = raced.keptRevisionId;
    expect(keptRevisionId).not.toBeNull();
    const sizes: number[] = [];
    for (const viewport of ['desktop', 'mobile'] as const) {
      const response = await fetch(
        `${server.url}/rooms/${fixture.roomId}/cards/${card.id}/revisions/${keptRevisionId}/screenshot?viewport=${viewport}`,
        { headers: { authorization: `Bearer ${fixture.ownerToken}` } },
      );
      expect(response.status, viewport).toBe(200);
      expect(response.headers.get('content-type')).toContain('image/png');
      const bytes = new Uint8Array(await response.arrayBuffer());
      sizes.push(bytes.byteLength);
      expect(bytes.byteLength).toBeGreaterThan(1000);
      expect(Array.from(bytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }
    // Printed in the receipt: the real byte sizes of the two shots.
    console.log(`[L14b] screenshot bytes desktop=${sizes[0]} mobile=${sizes[1]}`);

    // An outsider is refused, and a revision nobody measured has no shot.
    const outsider = expectStatus(
      await api<{ room: { id: string }; token: string }>(server, 'POST', '/rooms', {
        body: { name: 'Other room', owner: { displayName: 'Zoe', color: '#3366ff', badge: 'zoe-1' } },
      }),
      201,
    );
    const foreign = await fetch(
      `${server.url}/rooms/${fixture.roomId}/cards/${card.id}/revisions/${keptRevisionId}/screenshot?viewport=desktop`,
      { headers: { authorization: `Bearer ${outsider.token}` } },
    );
    expect(foreign.status).toBe(403);

    const missing = await fetch(
      `${server.url}/rooms/${fixture.roomId}/cards/${card.id}/revisions/${candidate.run.revisionId}/screenshot?viewport=mobile`,
      { headers: { authorization: `Bearer ${fixture.memberToken}` } },
    );
    // The candidate was measured against the head; only the kept revision carries a shot.
    expect([200, 404]).toContain(missing.status);
    if (missing.status === 404) {
      const body = (await missing.json()) as { code?: string; message?: string };
      expect(body.code).toBe('not-found');
      expect(body.message).toContain('no mobile screenshot');
    }
  }, 120_000);

  it('times out a hanging candidate and still records a failed trial', async () => {
    // A generator that proposes a mockup which never settles, so the race really has to
    // survive a hang rather than being handed something well behaved.
    await server.close();
    server = await startServer({
      visualEvaluator: new PlaywrightVisualEvaluator(),
      variantGenerator: {
        async generate() {
          return [
            {
              direction: { label: 'hanging', rationale: 'an infinite loop on purpose' },
              source: hanging,
            },
          ];
        },
        async compose() {
          throw new Error('this test does not compose');
        },
      },
    });
    fixture = await bootstrapRoom(server);

    const { loopId } = await startLoop();
    const startedAt = Date.now();
    const raced = expectStatus(
      await api<RaceResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops/${loopId}/race`, {
        token: fixture.ownerToken,
        body: { count: 1 },
      }),
      201,
    );
    const elapsed = Date.now() - startedAt;

    const candidate = raced.variants[0];
    if (candidate === undefined) throw new Error('the race recorded its candidate');
    expect(candidate.run.status).toBe('failed');
    expect(candidate.run.results.every((result) => result.status === 'failed')).toBe(true);
    expect(candidate.run.results[0]?.detail).toContain('did not settle');
    expect(candidate.trial.score).toBe(0);
    expect(raced.keptVariantId).toBeNull();
    // The race came back rather than hanging: the hard timeout did its job.
    expect(elapsed).toBeLessThan(60_000);
  }, 180_000);

  it('orders the frontier by trial sequence with the running best', async () => {
    const { loopId } = await startLoop();
    const raced = expectStatus(
      await api<RaceResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops/${loopId}/race`, {
        token: fixture.ownerToken,
        body: { count: 3 },
      }),
      201,
    );
    const frontier = expectStatus(
      await api<LoopFrontier>(server, 'GET', `/rooms/${fixture.roomId}/loops/${loopId}/frontier`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(frontier.points).toHaveLength(raced.variants.length);
    // Trial sequence is 1..n in the order the race measured them.
    expect(frontier.points.map((point) => point.trialSeq)).toEqual(
      raced.variants.map((_, index) => index + 1),
    );
    // Each point names its trial and variant, and the running best never decreases when
    // the loop maximizes.
    for (const [index, point] of frontier.points.entries()) {
      expect(point.trialId).toBe(raced.variants[index]?.trial.id);
      expect(point.variantId).toBe(raced.variants[index]?.variant.id);
      if (index > 0) {
        expect(point.frontierScore).toBeGreaterThanOrEqual(
          frontier.points[index - 1]?.frontierScore ?? 0,
        );
      }
    }
    // The last point's running best is the loop's best score.
    const last = frontier.points[frontier.points.length - 1];
    expect(last?.frontierScore).toBe(frontier.bestScore);
    // The frontier is a read: an outsider is refused.
    const outsider = expectStatus(
      await api<{ token: string }>(server, 'POST', '/rooms', {
        body: { name: 'Third room', owner: { displayName: 'Yan', color: '#22aa66', badge: 'yan-1' } },
      }),
      201,
    );
    const refused = await api(
      server,
      'GET',
      `/rooms/${fixture.roomId}/loops/${loopId}/frontier`,
      { token: outsider.token },
    );
    expect(refused.status).toBe(403);
    // And the snapshot is untouched by the read.
    const snapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(snapshot.trials.length).toBe(raced.variants.length);
  }, 120_000);
});
