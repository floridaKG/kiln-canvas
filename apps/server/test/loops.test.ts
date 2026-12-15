import {
  Branch,
  type AutoresearchLoop,
  type CheckSuite,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreatedLoopResponse, RoomHistoryResponse, TrialResponse } from '../src/schemas.ts';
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

const loopPrototype = {
  type: 'prototype',
  title: 'Loop mock',
  source: {
    html: '<main id="app"><h1>Welcome</h1><button id="cta">Get started</button></main>',
    css: '#app { width: {{appWidth}}px; }',
    js: 'console.log("ready");',
  },
  viewport: 'desktop',
  checkBar: [
    { kind: 'console-error', checkId: 'chk_loop001', label: 'No console errors', maxErrors: 0 },
    {
      kind: 'overflow',
      checkId: 'chk_loop002',
      label: 'No horizontal scroll at 390px',
      viewportWidth: 390,
      maxHorizontalOverflowPx: 0,
    },
    {
      kind: 'dom-assertion',
      checkId: 'chk_loop003',
      label: 'The call to action is present',
      selector: '#cta',
      assertion: 'exists',
    },
  ],
};

let server: TestServer;
let fixture: RoomFixture;

beforeEach(async () => {
  server = await startServer();
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  await server.close();
});

async function history(): Promise<RoomHistoryResponse> {
  return expectStatus(
    await api<RoomHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/history`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

async function firstRevisionOf(cardId: string): Promise<Revision> {
  const revision = (await history()).revisions.find((entry) => entry.objectId === cardId);
  if (revision === undefined) throw new Error(`card ${cardId} has no revisions`);
  return revision;
}

type LoopFixture = {
  readonly cardId: string;
  readonly baseRevision: Revision;
  readonly branch: Branch;
  readonly loop: AutoresearchLoop;
  readonly suite: CheckSuite;
};

async function startLoop(iterationBudget = 2): Promise<LoopFixture> {
  const card = await createCard(server, fixture, loopPrototype);
  const baseRevision = await firstRevisionOf(card.id);
  const branch = expectStatus(
    await api<Branch>(server, 'POST', `/rooms/${fixture.roomId}/branches`, {
      token: fixture.ownerToken,
      body: { objectId: card.id, name: 'tight-hero', fromRevisionId: baseRevision.revisionId },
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
        iterationBudget,
      },
    }),
    201,
  );
  return {
    cardId: card.id,
    baseRevision,
    branch,
    loop: created.loop,
    suite: created.suite,
  };
}

async function recordTrial(
  target: LoopFixture,
  params: Record<string, string | number | boolean>,
  label = 'variant',
): Promise<TrialResponse> {
  return expectStatus(
    await api<TrialResponse>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/loops/${target.loop.id}/trials`,
      {
        token: fixture.ownerToken,
        body: {
          branchId: target.branch.id,
          revisionId: target.baseRevision.revisionId,
          label,
          params,
        },
      },
    ),
    201,
  );
}

describe('nexus loop runner', () => {
  it('snapshots the check bar into a suite when the loop is created', async () => {
    const target = await startLoop();
    expect(target.suite.objectId).toBe(target.cardId);
    expect(target.suite.checks).toHaveLength(3);
    expect(target.loop.suiteId).toBe(target.suite.id);
    expect(target.loop.iterationsUsed).toBe(0);
    expect(target.loop.status).toBe('running');
  });

  it('discards a failing variant and keeps a passing one with its produced revision', async () => {
    const target = await startLoop(2);

    const failing = await recordTrial(target, { appWidth: 900 }, 'wide-hero');
    expect(failing.run.status).toBe('failed');
    expect(failing.trial.score).toBeCloseTo(2 / 3, 5);
    expect(failing.trial.outcome).toEqual({ outcome: 'discard' });
    expect(failing.loop.iterationsUsed).toBe(1);
    expect(failing.loop.status).toBe('running');
    expect(failing.variant.params).toEqual({ appWidth: 900 });
    expect(failing.run.results).toHaveLength(3);
    expect(failing.run.results[1]?.status).toBe('failed');
    expect(failing.run.results[1]?.exitCode).toBe(1);

    const passing = await recordTrial(target, { appWidth: 320 }, 'tight-hero');
    expect(passing.run.status).toBe('passed');
    expect(passing.trial.score).toBe(1);
    expect(passing.loop.iterationsUsed).toBe(2);
    expect(passing.loop.status).toBe('converged');
    if (passing.trial.outcome.outcome !== 'keep') throw new Error('expected a keep outcome');
    const producedRevisionId = passing.trial.outcome.producedRevisionId;

    const trail = await history();
    expect(trail.trials).toHaveLength(2);
    expect(trail.variants).toHaveLength(2);
    expect(trail.checkRuns).toHaveLength(2);
    expect(trail.loops).toHaveLength(1);
    expect(trail.branches).toHaveLength(1);
    expect(trail.branches[0]?.headRevisionId).toBe(producedRevisionId);

    const produced = trail.revisions.find((entry) => entry.revisionId === producedRevisionId);
    if (produced?.payload.type !== 'prototype') throw new Error('the kept revision should carry source');
    expect(produced.payload.source.css).toContain('320px');
    expect(produced.parentRevisionId).toBe(target.baseRevision.revisionId);

    const room = await snapshot();
    const card = room.cards.find((entry) => entry.id === target.cardId);
    if (card?.type !== 'prototype') throw new Error('the loop target should be a prototype');
    expect(card.source.css).toContain('320px');
  });

  async function snapshot(): Promise<RoomSnapshot> {
    return expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
  }

  it('refuses a trial once the iteration budget is spent', async () => {
    const target = await startLoop(1);
    await recordTrial(target, { appWidth: 320 }, 'first');
    const response = await api(server, 'POST', `/rooms/${fixture.roomId}/loops/${target.loop.id}/trials`, {
      token: fixture.ownerToken,
      body: {
        branchId: target.branch.id,
        revisionId: target.baseRevision.revisionId,
        label: 'second',
        params: { appWidth: 320 },
      },
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('converged');
  });

  it('refuses a loop over a card that is not a prototype', async () => {
    const brief = await createCard(server, fixture, {
      type: 'brief',
      title: 'Not a mock',
      bodyMarkdown: '',
      goals: [],
      constraints: [],
      openQuestions: [],
    });
    const response = await api(server, 'POST', `/rooms/${fixture.roomId}/loops`, {
      token: fixture.ownerToken,
      body: {
        objectId: brief.id,
        metricName: 'check-pass-rate',
        direction: 'maximize',
        iterationBudget: 2,
      },
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('measures a prototype');
  });

  it('refuses a trial on a branch of another card', async () => {
    const target = await startLoop(2);
    const other = await createCard(server, fixture, loopPrototype, { x: 700, y: 80, zIndex: 4 });
    const otherRevision = await firstRevisionOf(other.id);
    const otherBranch = expectStatus(
      await api<Branch>(server, 'POST', `/rooms/${fixture.roomId}/branches`, {
        token: fixture.ownerToken,
        body: { objectId: other.id, name: 'other', fromRevisionId: otherRevision.revisionId },
      }),
      201,
    );
    const response = await api(server, 'POST', `/rooms/${fixture.roomId}/loops/${target.loop.id}/trials`, {
      token: fixture.ownerToken,
      body: {
        branchId: otherBranch.id,
        revisionId: target.baseRevision.revisionId,
        label: 'wrong-branch',
        params: { appWidth: 320 },
      },
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('is not a branch of');
  });

  it('broadcasts the run, the trial and the kept revision to connected clients', async () => {
    const target = await startLoop(2);
    const socket = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    await socket.next('server.snapshot');

    const kept = await recordTrial(target, { appWidth: 320 }, 'tight-hero');
    const run = await socket.next('server.checkRunRecorded');
    expect(run.run.id).toBe(kept.run.id);
    const trial = await socket.next('server.trialRecorded');
    expect(trial.trial.id).toBe(kept.trial.id);
    const landed = await socket.next('server.revisionLanded');
    if (kept.trial.outcome.outcome !== 'keep') throw new Error('expected a keep outcome');
    expect(landed.revision.revisionId).toBe(kept.trial.outcome.producedRevisionId);
    await socket.close();
  });
});
