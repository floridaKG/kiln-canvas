import type { AutoresearchLoop, Branch, CheckSuite, Revision } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  CreatedLoopResponse,
  CreatedVariantResponse,
  LoopTreeResponse,
  RoomHistoryResponse,
  TrialResponse,
} from '../src/schemas.ts';
import {
  TestSocket,
  api,
  bootstrapRoom,
  createCard,
  expectStatus,
  startServer,
  tempDatabasePath,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

/**
 * A prototype whose width is the raced parameter. At 390px the overflow check is the
 * one that can fail, so a wide direction scores 2/3 and a tight one scores 1.
 */
const racedPrototype = {
  type: 'prototype',
  title: 'Race mock',
  source: {
    html: '<main id="app"><h1>Welcome</h1><button id="cta">Get started</button></main>',
    css: '#app { width: {{appWidth}}px; }',
    js: 'console.log("ready");',
  },
  viewport: 'desktop',
  checkBar: [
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

type RaceFixture = {
  readonly cardId: string;
  readonly baseRevision: Revision;
  readonly leftBranch: Branch;
  readonly rightBranch: Branch;
  readonly loop: AutoresearchLoop;
  readonly suite: CheckSuite;
};

async function firstRevisionOf(cardId: string): Promise<Revision> {
  const trail = await history();
  const revision = trail.revisions.find((entry) => entry.objectId === cardId);
  if (revision === undefined) throw new Error(`card ${cardId} has no revisions`);
  return revision;
}

async function history(): Promise<RoomHistoryResponse> {
  return expectStatus(
    await api<RoomHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/history`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

async function startRace(iterationBudget = 5): Promise<RaceFixture> {
  const card = await createCard(server, fixture, racedPrototype);
  const baseRevision = await firstRevisionOf(card.id);
  const fork = async (name: string): Promise<Branch> =>
    expectStatus(
      await api<Branch>(server, 'POST', `/rooms/${fixture.roomId}/branches`, {
        token: fixture.ownerToken,
        body: { objectId: card.id, name, fromRevisionId: baseRevision.revisionId },
      }),
      201,
    );
  const leftBranch = await fork('tight-hero');
  const rightBranch = await fork('wide-hero');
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
    leftBranch,
    rightBranch,
    loop: created.loop,
    suite: created.suite,
  };
}

async function enterVariant(
  race: RaceFixture,
  input: {
    readonly branchId: string;
    readonly revisionId: string;
    readonly label: string;
    readonly rationale?: string;
    readonly params: Record<string, string | number | boolean>;
    readonly parentVariantId?: string;
  },
): Promise<CreatedVariantResponse> {
  return expectStatus(
    await api<CreatedVariantResponse>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/loops/${race.loop.id}/variants`,
      {
        token: fixture.ownerToken,
        body: {
          branchId: input.branchId,
          revisionId: input.revisionId,
          direction: {
            label: input.label,
            ...(input.rationale === undefined ? {} : { rationale: input.rationale }),
          },
          params: input.params,
          ...(input.parentVariantId === undefined
            ? {}
            : { parentVariantId: input.parentVariantId }),
        },
      },
    ),
    201,
  );
}

async function measure(
  race: RaceFixture,
  variant: CreatedVariantResponse,
  label = 'measured',
): Promise<TrialResponse> {
  return expectStatus(
    await api<TrialResponse>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/loops/${race.loop.id}/trials`,
      {
        token: fixture.ownerToken,
        body: {
          branchId: variant.variant.branchId,
          revisionId: variant.variant.revisionId,
          label,
          params: variant.variant.params,
          variantId: variant.variant.id,
        },
      },
    ),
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

describe('race directions', () => {
  it('enters two directions as tree roots bound to their branch and revision', async () => {
    const race = await startRace();
    const tight = await enterVariant(race, {
      branchId: race.leftBranch.id,
      revisionId: race.baseRevision.revisionId,
      label: 'tight-hero',
      rationale: 'the hero at 320px clears the 390px viewport',
      params: { appWidth: 320 },
    });
    const wide = await enterVariant(race, {
      branchId: race.rightBranch.id,
      revisionId: race.baseRevision.revisionId,
      label: 'wide-hero',
      params: { appWidth: 900 },
    });

    expect(tight.variant.direction.label).toBe('tight-hero');
    expect(tight.variant.direction.rationale).toBe('the hero at 320px clears the 390px viewport');
    expect(tight.variant.parentVariantId).toBeNull();
    expect(tight.variant.branchId).toBe(race.leftBranch.id);
    expect(tight.variant.revisionId).toBe(race.baseRevision.revisionId);
    expect(tight.variant.params).toEqual({ appWidth: 320 });
    // A loop that has measured nothing is honestly null, not zero.
    expect(tight.variant.loopId).toBe(race.loop.id);

    const read = await tree(race);
    expect(read.roots).toEqual([tight.variant.id, wide.variant.id]);
    expect(read.variants).toHaveLength(2);
    expect(read.variants.map((node) => node.state)).toEqual(['pending', 'pending']);
    expect(read.variants.map((node) => node.bestScore)).toEqual([null, null]);
    expect(read.variants[0]?.branch.id).toBe(race.leftBranch.id);
    expect(read.variants[0]?.revision.revisionId).toBe(race.baseRevision.revisionId);
    expect(read.variants[0]?.trials).toEqual([]);
    expect(read.variants[0]?.childVariantIds).toEqual([]);
    expect(read.suite.id).toBe(race.suite.id);
    expect(read.loop.bestScore).toBeNull();
    expect(read.loop.bestVariantId).toBeNull();
  });

  it('races two directions where one improves and one regresses, with deltas and outcomes', async () => {
    const race = await startRace();
    const tight = await enterVariant(race, {
      branchId: race.leftBranch.id,
      revisionId: race.baseRevision.revisionId,
      label: 'tight-hero',
      params: { appWidth: 320 },
    });
    const wide = await enterVariant(race, {
      branchId: race.rightBranch.id,
      revisionId: race.baseRevision.revisionId,
      label: 'wide-hero',
      params: { appWidth: 900 },
    });

    const improving = await measure(race, tight, 'tight-hero');
    expect(improving.run.status).toBe('passed');
    expect(improving.trial.score).toBe(1);
    expect(improving.trial.outcome.outcome).toBe('keep');
    // The first trial is the loop baseline, so its delta is measured against 0.
    expect(improving.trial.scoreDelta).toBe(1);
    expect(improving.loop.bestScore).toBe(1);
    expect(improving.loop.bestVariantId).toBe(tight.variant.id);
    expect(improving.loop.iterationsUsed).toBe(1);

    const regressing = await measure(race, wide, 'wide-hero');
    expect(regressing.run.status).toBe('failed');
    expect(regressing.trial.score).toBeCloseTo(2 / 3, 6);
    expect(regressing.trial.outcome).toEqual({ outcome: 'discard' });
    // 900px overflows the 390px viewport, so the delta is against the baseline of 1.
    expect(regressing.trial.scoreDelta).toBeCloseTo(2 / 3 - 1, 6);
    expect(regressing.loop.bestScore).toBe(1);
    expect(regressing.loop.bestVariantId).toBe(tight.variant.id);

    const read = await tree(race);
    const kept = read.variants.find((node) => node.variant.id === tight.variant.id);
    const discarded = read.variants.find((node) => node.variant.id === wide.variant.id);
    expect(kept?.state).toBe('kept');
    expect(kept?.bestScore).toBe(1);
    expect(kept?.trials[0]?.scoreDelta).toBe(1);
    expect(discarded?.state).toBe('discarded');
    expect(discarded?.bestScore).toBeCloseTo(2 / 3, 6);
    expect(discarded?.trials[0]?.scoreDelta).toBeCloseTo(2 / 3 - 1, 6);
    expect(read.loop.bestScore).toBe(1);
    expect(read.loop.bestVariantId).toBe(tight.variant.id);

    // History carries the protocol shapes themselves: no parallel score or direction list.
    const trail = await history();
    expect(trail.trials.map((trial) => trial.id)).toEqual([
      improving.trial.id,
      regressing.trial.id,
    ]);
    expect(trail.loops.map((loop) => ({ bestScore: loop.bestScore, bestVariantId: loop.bestVariantId })))
      .toEqual([{ bestScore: 1, bestVariantId: tight.variant.id }]);
    expect(trail.variants.map((entry) => entry.id)).toEqual([tight.variant.id, wide.variant.id]);
    expect(trail.variants.map((entry) => entry.direction.label)).toEqual(['tight-hero', 'wide-hero']);
  });

  it("records a child direction's delta against its parent variant's best", async () => {
    const race = await startRace();
    const parent = await enterVariant(race, {
      branchId: race.leftBranch.id,
      revisionId: race.baseRevision.revisionId,
      label: 'tight-hero',
      params: { appWidth: 320 },
    });
    const parentTrial = await measure(race, parent);
    if (parentTrial.trial.outcome.outcome !== 'keep') throw new Error('the parent should be kept');
    // The kept trial landed a revision on the left branch, so the child is bound to it.
    const afterParent = await tree(race);
    const landed = afterParent.variants.find((node) => node.variant.id === parent.variant.id);
    const branchHead = landed?.branch.headRevisionId;
    if (branchHead === undefined) throw new Error('the left branch should have a head');

    const child = await enterVariant(race, {
      branchId: race.leftBranch.id,
      revisionId: branchHead,
      label: 'tighter-hero',
      rationale: 'one step narrower than the kept direction',
      params: { appWidth: 340 },
      parentVariantId: parent.variant.id,
    });
    const childTrial = await measure(race, child, 'tighter-hero');
    expect(childTrial.trial.score).toBe(1);
    // The parent's best is 1, so a child that only matches it has a zero delta.
    expect(childTrial.trial.scoreDelta).toBe(0);

    const read = await tree(race);
    expect(read.roots).toEqual([parent.variant.id]);
    const parentNode = read.variants.find((node) => node.variant.id === parent.variant.id);
    const childNode = read.variants.find((node) => node.variant.id === child.variant.id);
    expect(parentNode?.childVariantIds).toEqual([child.variant.id]);
    expect(childNode?.variant.parentVariantId).toBe(parent.variant.id);
    expect(childNode?.variant.direction.rationale).toBe('one step narrower than the kept direction');
    expect(childNode?.state).toBe('kept');
    expect(childNode?.trials[0]?.scoreDelta).toBe(0);
  });

  it('refuses a direction bound to a revision the branch never had', async () => {
    const race = await startRace();
    const other = await createCard(server, fixture, racedPrototype, { x: 700, y: 80, zIndex: 3 });
    const foreign = await firstRevisionOf(other.id);
    const response = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/loops/${race.loop.id}/variants`,
      {
        token: fixture.ownerToken,
        body: {
          branchId: race.leftBranch.id,
          revisionId: foreign.revisionId,
          direction: { label: 'elsewhere' },
          params: { appWidth: 320 },
        },
      },
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('does not belong to');
  });

  it('refuses a parent variant that belongs to another loop', async () => {
    const race = await startRace();
    const otherCard = await createCard(server, fixture, racedPrototype, { x: 700, y: 80, zIndex: 3 });
    const otherRevision = await firstRevisionOf(otherCard.id);
    const otherBranch = expectStatus(
      await api<Branch>(server, 'POST', `/rooms/${fixture.roomId}/branches`, {
        token: fixture.ownerToken,
        body: { objectId: otherCard.id, name: 'other', fromRevisionId: otherRevision.revisionId },
      }),
      201,
    );
    const otherLoop = expectStatus(
      await api<CreatedLoopResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops`, {
        token: fixture.ownerToken,
        body: {
          objectId: otherCard.id,
          metricName: 'check-pass-rate',
          direction: 'maximize',
          iterationBudget: 2,
        },
      }),
      201,
    );
    const foreign = expectStatus(
      await api<CreatedVariantResponse>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/loops/${otherLoop.loop.id}/variants`,
        {
          token: fixture.ownerToken,
          body: {
            branchId: otherBranch.id,
            revisionId: otherRevision.revisionId,
            direction: { label: 'foreign' },
            params: { appWidth: 320 },
          },
        },
      ),
      201,
    );
    const response = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/loops/${race.loop.id}/variants`,
      {
        token: fixture.ownerToken,
        body: {
          branchId: race.leftBranch.id,
          revisionId: race.baseRevision.revisionId,
          direction: { label: 'borrowed parent' },
          params: { appWidth: 320 },
          parentVariantId: foreign.variant.id,
        },
      },
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('is not a variant of loop');
  });

  it('broadcasts each direction and its loop state, and rebuilds the tree from a reconnect snapshot', async () => {
    const temp = tempDatabasePath();
    await server.close();
    server = await startServer({ databasePath: temp.databasePath });
    fixture = await bootstrapRoom(server);

    const race = await startRace();
    const live = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    const tight = await enterVariant(race, {
      branchId: race.leftBranch.id,
      revisionId: race.baseRevision.revisionId,
      label: 'tight-hero',
      rationale: 'the hero at 320px clears the 390px viewport',
      params: { appWidth: 320 },
    });
    const wide = await enterVariant(race, {
      branchId: race.rightBranch.id,
      revisionId: race.baseRevision.revisionId,
      label: 'wide-hero',
      params: { appWidth: 900 },
    });
    // Entering a direction is a protocol event now: one `server.variantCreated` per
    // variant, each followed by the loop update, and no snapshot fallback.
    const firstVariant = await live.next('server.variantCreated');
    const firstLoop = await live.next('server.loopUpdated');
    const secondVariant = await live.next('server.variantCreated');
    const secondLoop = await live.next('server.loopUpdated');
    expect([firstVariant.variant.id, secondVariant.variant.id]).toEqual([
      tight.variant.id,
      wide.variant.id,
    ]);
    expect(firstVariant.variant.parentVariantId).toBeNull();
    expect(firstVariant.variant.direction.rationale).toBe(
      'the hero at 320px clears the 390px viewport',
    );
    expect(firstLoop.scoreDelta).toBeNull();
    expect(firstLoop.bestScore).toBeNull();
    expect(firstLoop.iterationsUsed).toBe(0);
    expect(secondVariant.seq).toBeGreaterThan(firstLoop.seq);
    expect(secondLoop.seq).toBeGreaterThan(secondVariant.seq);

    await measure(race, tight, 'tight-hero');
    await measure(race, wide, 'wide-hero');

    const firstTrial = await live.next('server.trialRecorded');
    const secondTrial = await live.next('server.trialRecorded');
    const firstRun = await live.next('server.checkRunRecorded');
    const secondRun = await live.next('server.checkRunRecorded');
    expect([firstTrial.trial.variantId, secondTrial.trial.variantId]).toEqual([
      tight.variant.id,
      wide.variant.id,
    ]);
    expect(firstTrial.trial.outcome.outcome).toBe('keep');
    expect(secondTrial.trial.outcome.outcome).toBe('discard');
    // The kept trial's delta is measured against the loop baseline of 0.
    expect(firstTrial.trial.scoreDelta).toBe(1);
    expect(secondTrial.trial.scoreDelta).toBeCloseTo(2 / 3 - 1, 6);
    expect(firstRun.run.status).toBe('passed');
    expect(secondRun.run.status).toBe('failed');
    // Persist-before-broadcast: every event carries a strictly newer room sequence.
    expect(secondTrial.seq).toBeGreaterThan(firstTrial.seq);
    expect(secondRun.seq).toBeGreaterThan(firstRun.seq);
    const measureUpdate = await live.next('server.loopUpdated');
    expect(measureUpdate.bestScore).toBe(1);
    expect(measureUpdate.bestVariantId).toBe(tight.variant.id);
    expect(measureUpdate.scoreDelta).toBe(1);
    const landed = await live.next('server.revisionLanded');
    expect(landed.revision.objectId).toBe(race.cardId);

    const before = await tree(race);
    const lastSeq = measureUpdate.seq;
    await live.close();
    await server.close();

    // A restart is a reconnect at the process level: same SQLite file, new sockets.
    server = await startServer({ databasePath: temp.databasePath });
    const reconnected = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    reconnected.send({ type: 'client.join', roomId: fixture.roomId });
    const session = await reconnected.next('server.session');
    expect(session.actor).toEqual({ kind: 'human', sponsorId: fixture.ownerSponsorId });
    const snapshot = await reconnected.next('server.snapshot');
    expect(snapshot.seq).toBeGreaterThanOrEqual(lastSeq);
    expect(snapshot.snapshot.roomId).toBe(fixture.roomId);
    expect(snapshot.snapshot.revisions.length).toBeGreaterThan(0);

    // The snapshot alone rebuilds the variant tree: loops with their best, variants
    // with their directions and parents, trials with their deltas.
    expect(snapshot.snapshot.loops.map((entry) => entry.id)).toEqual([race.loop.id]);
    expect(snapshot.snapshot.loops[0]?.bestScore).toBe(1);
    expect(snapshot.snapshot.loops[0]?.bestVariantId).toBe(tight.variant.id);
    expect(snapshot.snapshot.loops[0]?.iterationsUsed).toBe(2);
    expect(snapshot.snapshot.variants.map((entry) => entry.id)).toEqual([
      tight.variant.id,
      wide.variant.id,
    ]);
    expect(snapshot.snapshot.variants.map((entry) => entry.direction.label)).toEqual([
      'tight-hero',
      'wide-hero',
    ]);
    expect(snapshot.snapshot.variants.map((entry) => entry.parentVariantId)).toEqual([null, null]);
    expect(snapshot.snapshot.trials.map((entry) => entry.variantId)).toEqual([
      tight.variant.id,
      wide.variant.id,
    ]);
    expect(snapshot.snapshot.trials[0]?.scoreDelta).toBe(1);
    expect(snapshot.snapshot.trials[1]?.scoreDelta).toBeCloseTo(2 / 3 - 1, 6);

    const after = await tree(race);
    expect(after).toEqual(before);
    expect(after.roots).toEqual([tight.variant.id, wide.variant.id]);
    expect(after.loop.bestScore).toBe(1);
    expect(after.loop.bestVariantId).toBe(tight.variant.id);
    expect(after.variants.map((node) => node.state)).toEqual(['kept', 'discarded']);

    await reconnected.close();
    temp.cleanup();
  });
});
