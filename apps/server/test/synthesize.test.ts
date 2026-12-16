import type {
  AutoresearchLoop,
  CherryPickRequest,
  MergePart,
  Revision,
  RoomSnapshot,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreatedLoopResponse, SynthesizeResponse } from '../src/schemas.ts';
import {
  TestSocket,
  api,
  bootstrapRoom,
  createCard,
  expectStatus,
  startServer,
  tasksContent,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

/**
 * The target mock: 320px wide, so it clears the 390px overflow check. The `#cta`
 * assertion is what a fused section must not disturb.
 */
const targetPrototype = {
  type: 'prototype',
  title: 'Merge target',
  source: {
    html: '<main id="app"><h1>Welcome</h1><button id="cta">Get started</button></main>',
    css: '#app { width: 320px; }',
    js: 'console.log("ready");',
  },
  viewport: 'desktop',
  checkBar: [
    { kind: 'console-error', checkId: 'chk_mrg001', label: 'No console errors', maxErrors: 0 },
    {
      kind: 'overflow',
      checkId: 'chk_mrg002',
      label: 'No horizontal scroll at 390px',
      viewportWidth: 390,
      maxHorizontalOverflowPx: 0,
    },
    {
      kind: 'dom-assertion',
      checkId: 'chk_mrg003',
      label: 'The call to action is present',
      selector: '#cta',
      assertion: 'exists',
    },
  ],
};

/** A clean source branch: one new section the target has never had. */
const cleanSource = {
  ...targetPrototype,
  title: 'Clean source',
  source: {
    html: '<main id="app"><h1>Welcome</h1><section id="proof"><h2>Proof</h2></section></main>',
    css: '#app { width: 320px; }\n#proof { color: #111111; }',
    js: 'console.log("ready");',
  },
};

/** A regressing source branch: the same section, 900px wide. */
const wideSource = {
  ...targetPrototype,
  title: 'Wide source',
  source: {
    html: '<main id="app"><h1>Welcome</h1><button id="cta">Get started</button></main>',
    css: '#app { width: 900px; }',
    js: 'console.log("ready");',
  },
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

type MergeFixture = {
  readonly targetId: string;
  readonly targetRevision: Revision;
  readonly loop: AutoresearchLoop;
  readonly cleanRevision: Revision;
  readonly wideRevision: Revision;
};

async function firstRevisionOf(cardId: string): Promise<Revision> {
  const snapshot = await room();
  const revision = snapshot.revisions.find((entry) => entry.objectId === cardId);
  if (revision === undefined) throw new Error(`card ${cardId} has no revisions`);
  return revision;
}

async function room(): Promise<RoomSnapshot> {
  return expectStatus(
    await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

async function mergeFixture(): Promise<MergeFixture> {
  const target = await createCard(server, fixture, targetPrototype);
  const clean = await createCard(server, fixture, cleanSource, { x: 520, y: 80, zIndex: 2 });
  const wide = await createCard(server, fixture, wideSource, { x: 920, y: 80, zIndex: 3 });
  const targetRevision = await firstRevisionOf(target.id);
  const created = expectStatus(
    await api<CreatedLoopResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops`, {
      token: fixture.ownerToken,
      body: {
        objectId: target.id,
        metricName: 'check-pass-rate',
        direction: 'maximize',
        iterationBudget: 4,
      },
    }),
    201,
  );
  return {
    targetId: target.id,
    targetRevision,
    loop: created.loop,
    cleanRevision: await firstRevisionOf(clean.id),
    wideRevision: await firstRevisionOf(wide.id),
  };
}

async function openMerge(
  merge: MergeFixture,
  source: 'clean' | 'wide',
  parts: readonly MergePart[],
): Promise<CherryPickRequest> {
  const sourceRevision = source === 'clean' ? merge.cleanRevision : merge.wideRevision;
  return expectStatus(
    await api<CherryPickRequest>(server, 'POST', `/rooms/${fixture.roomId}/merges`, {
      token: fixture.ownerToken,
      body: {
        sourceObjectId: sourceRevision.objectId,
        sourceRevisionId: sourceRevision.revisionId,
        targetObjectId: merge.targetId,
        targetRevisionId: merge.targetRevision.revisionId,
        parts,
      },
    }),
    201,
  );
}

async function synthesize(
  merge: CherryPickRequest,
  token = fixture.ownerToken,
): Promise<SynthesizeResponse> {
  return expectStatus(
    await api<SynthesizeResponse>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/merges/${merge.id}/synthesize`,
      { token, body: {} },
    ),
    200,
  );
}

const proofPart: MergePart = { selector: '#proof', granularity: 'element', label: 'proof section' };
const appSectionPart: MergePart = { selector: '#app', granularity: 'section', label: 'the hero' };

describe('cherry-pick synthesize', () => {
  it('fuses a passing part into a candidate revision and records the check run', async () => {
    const merge = await mergeFixture();
    const live = await TestSocket.open(server, fixture.roomId, fixture.ownerToken);
    const request = await openMerge(merge, 'clean', [proofPart]);

    const result = await synthesize(request);
    expect(result.run.status).toBe('passed');
    expect(result.run.results.map((entry) => entry.status)).toEqual(['passed', 'passed', 'passed']);
    expect(result.run.suiteId).toBe(merge.loop.suiteId);
    expect(result.run.objectId).toBe(merge.targetId);
    expect(result.candidateRevisionId).toBe(result.revision.revisionId);
    expect(result.merge.candidateRevisionId).toBe(result.revision.revisionId);
    expect(result.merge.conflict).toBe('none');
    // A stored candidate is distinguishable from a merely proposed merge.
    expect(result.merge.status).toBe('synthesized');
    expect(result.merge.status).not.toBe('accepted');
    expect(result.merge.acceptedBy).toBeNull();

    if (result.revision.payload.type !== 'prototype') {
      throw new Error('the candidate should carry prototype source');
    }
    expect(result.revision.payload.source.html).toContain('id="proof"');
    // Composed server-side from both branches: it equals neither input revision.
    const before = await room();
    const sourceInput = before.revisions.find(
      (entry) => entry.revisionId === merge.cleanRevision.revisionId,
    );
    const targetInput = before.revisions.find(
      (entry) => entry.revisionId === merge.targetRevision.revisionId,
    );
    expect(result.revision.payload).not.toEqual(sourceInput?.payload);
    expect(result.revision.payload).not.toEqual(targetInput?.payload);
    expect(result.revision.payload.source?.css).toContain('320px');
    expect(result.revision.parentRevisionId).toBe(merge.targetRevision.revisionId);
    expect(result.branch.objectId).toBe(merge.targetId);
    expect(result.branch.headRevisionId).toBe(result.revision.revisionId);
    expect(result.branch.parentRevisionId).toBe(merge.targetRevision.revisionId);

    // The card itself has not moved: a candidate is not a promotion.
    const card = before.cards.find((entry) => entry.id === merge.targetId);
    if (card?.type !== 'prototype') throw new Error('the target should be a prototype');
    expect(card.source.html).not.toContain('id="proof"');

    const runEvent = await live.next('server.checkRunRecorded');
    expect(runEvent.run.id).toBe(result.run.id);
    expect(runEvent.run.status).toBe('passed');
    const revisionEvent = await live.next('server.revisionLanded');
    expect(revisionEvent.revision.revisionId).toBe(result.revision.revisionId);
    expect(revisionEvent.seq).toBeGreaterThan(runEvent.seq);
    await live.close();
  });

  it('records a failing synthesis as a conflict and never names it as a candidate', async () => {
    const merge = await mergeFixture();
    const request = await openMerge(merge, 'wide', [appSectionPart]);

    const result = await synthesize(request);
    expect(result.run.status).toBe('failed');
    const overflow = result.run.results.find((entry) => entry.checkId === 'chk_mrg002');
    expect(overflow?.status).toBe('failed');
    expect(overflow?.detail).toContain('510px horizontal overflow');
    expect(result.candidateRevisionId).toBeNull();
    expect(result.merge.candidateRevisionId).toBeNull();
    expect(result.merge.conflict).toBe('conflicted');
    // A red attempt stores no candidate, so it is not synthesized.
    expect(result.merge.status).toBe('ready');
    expect(result.merge.status).not.toBe('accepted');

    // The red attempt is still immutable history, and the card has not moved.
    const after = await room();
    expect(after.revisions.some((entry) => entry.revisionId === result.revision.revisionId)).toBe(true);
    const card = after.cards.find((entry) => entry.id === merge.targetId);
    if (card?.type !== 'prototype') throw new Error('the target should be a prototype');
    expect(card.source.css).not.toContain('900px');
  });

  it('keeps each merge\'s synthesis state to itself', async () => {
    const merge = await mergeFixture();
    const green = await openMerge(merge, 'clean', [proofPart]);
    const first = await synthesize(green);
    expect(first.merge.candidateRevisionId).not.toBeNull();

    const red = await openMerge(merge, 'wide', [appSectionPart]);
    const second = await synthesize(red);
    expect(second.merge.candidateRevisionId).toBeNull();
    expect(second.merge.conflict).toBe('conflicted');

    // A red attempt on one merge cannot clear, or borrow, another merge's candidate.
    const trail = await room();
    expect(
      trail.revisions.some((entry) => entry.revisionId === first.merge.candidateRevisionId),
    ).toBe(true);
    expect(
      trail.revisions.some((entry) => entry.revisionId === second.revision.revisionId),
    ).toBe(true);
    expect(first.merge.candidateRevisionId).not.toBe(second.revision.revisionId);
  });

  it('lets an agent build the candidate but only a human promote it', async () => {
    const merge = await mergeFixture();
    const request = await openMerge(merge, 'clean', [proofPart]);
    // An agent may propose: it builds and measures the candidate on the same branch.
    const firstAttempt = await synthesize(request, fixture.agentToken);
    const secondAttempt = await synthesize(request, fixture.agentToken);
    expect(secondAttempt.branch.id).toBe(firstAttempt.branch.id);
    expect(secondAttempt.branch.headRevisionId).toBe(secondAttempt.revision.revisionId);
    expect(secondAttempt.merge.candidateRevisionId).toBe(secondAttempt.revision.revisionId);
    expect(firstAttempt.merge.candidateRevisionId).not.toBe(
      secondAttempt.merge.candidateRevisionId,
    );
    const synthesized = secondAttempt;
    if (synthesized.revision.payload.type !== 'prototype') {
      throw new Error('the candidate should carry prototype source');
    }
    expect(synthesized.revision.author).toEqual({
      kind: 'agent',
      sponsorId: fixture.ownerSponsorId,
      agentSessionId: expect.any(String),
    });

    const beforeRefusal = await room();
    const refused = await api(server, 'POST', `/rooms/${fixture.roomId}/merges/${request.id}/accept`, {
      token: fixture.agentToken,
      body: {},
    });
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain('human-only-action');
    // Refused means refused: no revision, no acceptance, no move.
    const afterRefusal = await room();
    expect(afterRefusal.revisions).toEqual(beforeRefusal.revisions);

    const accepted = expectStatus(
      await api<CherryPickRequest>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/merges/${request.id}/accept`,
        { token: fixture.ownerToken, body: {} },
      ),
      200,
    );
    expect(accepted.status).toBe('accepted');
    expect(accepted.acceptedBy).toEqual({ kind: 'human', sponsorId: fixture.ownerSponsorId });
    expect(accepted.candidateRevisionId).not.toBeNull();
    // The accepted revision is the human's, and its parent is the server-composed
    // candidate: the client supplied nothing.
    expect(accepted.candidateRevisionId).not.toBe(synthesized.revision.revisionId);

    const after = await room();
    const card = after.cards.find((entry) => entry.id === merge.targetId);
    if (card?.type !== 'prototype') throw new Error('the target should be a prototype');
    expect(card.source.html).toContain('id="proof"');
    const promoted = after.revisions.find(
      (entry) => entry.revisionId === accepted.candidateRevisionId,
    );
    expect(promoted?.author).toEqual({ kind: 'human', sponsorId: fixture.ownerSponsorId });
    expect(promoted?.parentRevisionId).toBe(synthesized.revision.revisionId);
    expect(promoted?.payload).toEqual(synthesized.revision.payload);
  });

  it('refuses a body that tries to supply the candidate itself', async () => {
    const merge = await mergeFixture();
    const request = await openMerge(merge, 'clean', [proofPart]);
    const synthesized = await synthesize(request);
    const response = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/merges/${request.id}/accept`,
      { token: fixture.memberToken, body: { candidate: synthesized.revision.payload } },
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('candidate');
  });

  it('refuses a part the source revision does not contain', async () => {
    const merge = await mergeFixture();
    const request = await openMerge(merge, 'clean', [
      { selector: '#does-not-exist', granularity: 'element' },
    ]);
    const response = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/merges/${request.id}/synthesize`,
      { token: fixture.ownerToken, body: {} },
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('#does-not-exist');
  });

  it('resolves the race loop from the fork card when the merge target has none', async () => {
    const target = await createCard(server, fixture, targetPrototype);
    const fork = await createCard(server, fixture, cleanSource, { x: 520, y: 80, zIndex: 2 });
    const targetRevision = await firstRevisionOf(target.id);
    const forkRevision = await firstRevisionOf(fork.id);
    // The race loop lives on the fork card: the canvas forks a sibling prototype,
    // races it, then merges the fork's kept revision back into the target card.
    const created = expectStatus(
      await api<CreatedLoopResponse>(server, 'POST', `/rooms/${fixture.roomId}/loops`, {
        token: fixture.ownerToken,
        body: {
          objectId: fork.id,
          metricName: 'check-pass-rate',
          direction: 'maximize',
          iterationBudget: 4,
        },
      }),
      201,
    );
    const request = expectStatus(
      await api<CherryPickRequest>(server, 'POST', `/rooms/${fixture.roomId}/merges`, {
        token: fixture.ownerToken,
        body: {
          sourceObjectId: fork.id,
          sourceRevisionId: forkRevision.revisionId,
          targetObjectId: target.id,
          targetRevisionId: targetRevision.revisionId,
          parts: [proofPart],
        },
      }),
      201,
    );

    const result = await synthesize(request);
    expect(result.run.status).toBe('passed');
    // The suite came from the fork card's race loop, not from the loopless target.
    expect(result.run.suiteId).toBe(created.loop.suiteId);
    expect(result.candidateRevisionId).toBe(result.revision.revisionId);
    expect(result.merge.candidateRevisionId).toBe(result.revision.revisionId);
    expect(result.merge.status).toBe('synthesized');
    expect(result.merge.conflict).toBe('none');
    if (result.revision.payload.type !== 'prototype') {
      throw new Error('the candidate should carry prototype source');
    }
    expect(result.revision.payload.source.html).toContain('id="proof"');
  });

  it('refuses to fuse a merge whose target is not a prototype', async () => {
    const merge = await mergeFixture();
    const tasks = await createCard(server, fixture, tasksContent, { x: 300, y: 400, zIndex: 4 });
    const tasksRevision = await firstRevisionOf(tasks.id);
    const request = expectStatus(
      await api<CherryPickRequest>(server, 'POST', `/rooms/${fixture.roomId}/merges`, {
        token: fixture.ownerToken,
        body: {
          sourceObjectId: merge.cleanRevision.objectId,
          sourceRevisionId: merge.cleanRevision.revisionId,
          targetObjectId: tasks.id,
          targetRevisionId: tasksRevision.revisionId,
          parts: [proofPart],
        },
      }),
      201,
    );
    const response = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/merges/${request.id}/synthesize`,
      { token: fixture.ownerToken, body: {} },
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('has nothing to fuse');
  });
});
