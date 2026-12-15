import {
  ErrorEnvelope,
  StaleBaseConflict,
  type AutoresearchLoop,
  type CausalEdge,
  type CherryPickRequest,
  type Decision,
  type Proposal,
  type ReviewRequest,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RoomHistoryResponse } from '../src/schemas.ts';
import {
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
  prototypeContent,
  startServer,
  tasksContent,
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

function asError(body: unknown): ErrorEnvelope {
  return ErrorEnvelope.parse(body);
}

async function snapshot(): Promise<RoomSnapshot> {
  return expectStatus(
    await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
    200,
  );
}

async function history(): Promise<RoomHistoryResponse> {
  return expectStatus(
    await api<RoomHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/history`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

async function landRevision(
  cardId: string,
  payload: unknown,
  baseRevisionId: string,
): Promise<Revision> {
  return expectStatus(
    await api<Revision>(server, 'POST', `/rooms/${fixture.roomId}/cards/${cardId}/revisions`, {
      token: fixture.ownerToken,
      body: { payload, baseRevisionId },
    }),
    201,
  );
}

async function firstRevisionOf(cardId: string): Promise<Revision> {
  const revision = (await history()).revisions.find((entry) => entry.objectId === cardId);
  if (revision === undefined) throw new Error(`card ${cardId} has no revisions`);
  return revision;
}

describe('decisions', () => {
  it('refuses a decision whose base revision was superseded with 409 and the conflict body', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      revision1.revisionId,
    );

    const response = await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
      token: fixture.ownerToken,
      body: {
        objectId: card.id,
        revisionId: revision2.revisionId,
        baseRevisionId: revision1.revisionId,
        kind: 'approve',
        rationale: 'approved against a base that has moved on',
      },
    });

    expect(response.status).toBe(409);
    const conflict = StaleBaseConflict.parse(response.body);
    expect(conflict.type).toBe('conflict');
    expect(conflict.code).toBe('stale-base-revision');
    expect(conflict.objectId).toBe(card.id);
    expect(conflict.baseRevisionId).toBe(revision1.revisionId);
    expect(conflict.currentRevisionId).toBe(revision2.revisionId);
    expect((await history()).decisions).toEqual([]);
  });

  it('records a fresh human approval and exposes it in the snapshot and history', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision = await firstRevisionOf(card.id);

    const decision = expectStatus(
      await api<Decision>(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.ownerToken,
        body: {
          objectId: card.id,
          revisionId: revision.revisionId,
          baseRevisionId: revision.revisionId,
          kind: 'approve',
          rationale: 'checks are green',
        },
      }),
      201,
    );
    expect(decision.decidedBy).toEqual({ kind: 'human', sponsorId: fixture.ownerSponsorId });
    expect(decision.kind).toBe('approve');

    const room = await snapshot();
    expect(room.decisions.map((entry) => entry.id)).toEqual([decision.id]);
    const trail = await history();
    expect(trail.decisions.map((entry) => entry.id)).toEqual([decision.id]);
    expect(trail.revisions).toHaveLength(1);
  });

  it('refuses approve, decline and restore for an agent holding every scope', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision = await firstRevisionOf(card.id);

    for (const kind of ['approve', 'decline', 'restore'] as const) {
      const response = await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.agentToken,
        body: {
          objectId: card.id,
          revisionId: revision.revisionId,
          baseRevisionId: revision.revisionId,
          kind,
          rationale: `agent tries to ${kind}`,
        },
      });
      const error = asError(response.body);
      expect(response.status).toBe(403);
      expect(error.type === 'error' && error.message).toContain('human-only-action');
    }
    expect((await history()).decisions).toEqual([]);
  });

  it('restores a historical revision by appending, never by rewriting the chain', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      revision1.revisionId,
    );

    expectStatus(
      await api<Decision>(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.ownerToken,
        body: {
          objectId: card.id,
          revisionId: revision1.revisionId,
          baseRevisionId: revision2.revisionId,
          kind: 'restore',
          rationale: 'v2 lost the signup constraint',
        },
      }),
      201,
    );

    const revisions = (await history()).revisions;
    expect(revisions.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    const restored = revisions.find((entry) => entry.seq === 3);
    expect(restored?.parentRevisionId).toBe(revision2.revisionId);
    expect(restored?.payload).toEqual(revision1.payload);

    const room = await snapshot();
    const restoredCard = room.cards.find((entry) => entry.id === card.id);
    expect(restoredCard?.type === 'brief' && restoredCard.title).toBe('Onboarding brief');
  });
});

describe('causal staleness', () => {
  it('marks a dependent prototype stale when the brief moves and refuses a stale approval', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const prototype = await createCard(server, fixture, prototypeContent, { x: 500, y: 80, zIndex: 2 });
    const briefRevision1 = await firstRevisionOf(brief.id);
    const prototypeRevision1 = await firstRevisionOf(prototype.id);

    const edge = expectStatus(
      await api<CausalEdge>(server, 'POST', `/rooms/${fixture.roomId}/edges`, {
        token: fixture.ownerToken,
        body: {
          relation: 'drives',
          from: { kind: 'revision', objectId: brief.id, revisionId: briefRevision1.revisionId },
          to: { kind: 'object', objectId: prototype.id },
        },
      }),
      201,
    );
    expect((await snapshot()).stale).toEqual([]);

    const briefRevision2 = await landRevision(
      brief.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      briefRevision1.revisionId,
    );

    const room = await snapshot();
    expect(room.stale).toHaveLength(1);
    const record = room.stale[0];
    expect(record?.edgeId).toBe(edge.id);
    expect(record?.objectId).toBe(prototype.id);
    expect(record?.sourceObjectId).toBe(brief.id);
    expect(record?.staleSinceRevisionId).toBe(briefRevision2.revisionId);

    // Approving the superseded brief revision is refused against the moved base. The
    // approver is the card's own sponsor, because promotion is the owner's act.
    const staleApproval = await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
      token: fixture.ownerToken,
      body: {
        objectId: brief.id,
        revisionId: briefRevision1.revisionId,
        baseRevisionId: briefRevision1.revisionId,
        kind: 'approve',
        rationale: 'approved before the brief moved',
      },
    });
    expect(staleApproval.status).toBe(409);
    const conflict = StaleBaseConflict.parse(staleApproval.body);
    expect(conflict.baseRevisionId).toBe(briefRevision1.revisionId);
    expect(conflict.currentRevisionId).toBe(briefRevision2.revisionId);

    // The dependent card keeps its own base; the stale mark is what says it must move.
    expect(prototypeRevision1.objectId).toBe(prototype.id);
  });
});

describe('cherry-pick merges', () => {
  async function readyMerge(): Promise<CherryPickRequest> {
    const prototype = await createCard(server, fixture, prototypeContent);
    const tasks = await createCard(server, fixture, tasksContent, { x: 500, y: 80, zIndex: 2 });
    const prototypeRevision = await firstRevisionOf(prototype.id);
    const tasksRevision = await firstRevisionOf(tasks.id);
    return expectStatus(
      await api<CherryPickRequest>(server, 'POST', `/rooms/${fixture.roomId}/merges`, {
        token: fixture.ownerToken,
        body: {
          sourceObjectId: prototype.id,
          sourceRevisionId: prototypeRevision.revisionId,
          targetObjectId: tasks.id,
          targetRevisionId: tasksRevision.revisionId,
          parts: [{ selector: '#hero', granularity: 'section', label: 'hero copy' }],
        },
      }),
      201,
    );
  }

  it('refuses an agent acceptance without writing a row', async () => {
    const merge = await readyMerge();
    expect(merge.status).toBe('ready');
    expect(merge.acceptedBy).toBeNull();
    const before = await snapshot();

    const refused = await api(server, 'POST', `/rooms/${fixture.roomId}/merges/${merge.id}/accept`, {
      token: fixture.agentToken,
      body: {},
    });
    const error = asError(refused.body);
    expect(refused.status).toBe(403);
    expect(error.type === 'error' && error.message).toContain('human-only-action');

    const after = await snapshot();
    expect(after.revisions).toEqual(before.revisions);
    const unchanged = (await history()).revisions.filter(
      (entry) => entry.objectId === merge.targetObjectId,
    );
    expect(unchanged).toHaveLength(1);
  });

  it('refuses an acceptance that has no synthesized candidate', async () => {
    const merge = await readyMerge();
    const response = await api(server, 'POST', `/rooms/${fixture.roomId}/merges/${merge.id}/accept`, {
      token: fixture.ownerToken,
      body: {},
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('no synthesized candidate');
  });

  it('refuses an acceptance whose target revision has moved on with 409', async () => {
    const source = await createCard(server, fixture, prototypeContent);
    const target = await createCard(server, fixture, prototypeContent, { x: 520, y: 80, zIndex: 2 });
    const sourceRevision = await firstRevisionOf(source.id);
    const targetRevision = await firstRevisionOf(target.id);
    const loop = expectStatus(
      await api<{ loop: AutoresearchLoop }>(server, 'POST', `/rooms/${fixture.roomId}/loops`, {
        token: fixture.ownerToken,
        body: {
          objectId: target.id,
          metricName: 'check-pass-rate',
          direction: 'maximize',
          iterationBudget: 3,
        },
      }),
      201,
    );
    const merge = expectStatus(
      await api<CherryPickRequest>(server, 'POST', `/rooms/${fixture.roomId}/merges`, {
        token: fixture.ownerToken,
        body: {
          sourceObjectId: source.id,
          sourceRevisionId: sourceRevision.revisionId,
          targetObjectId: target.id,
          targetRevisionId: targetRevision.revisionId,
          parts: [{ selector: '#app', granularity: 'element', label: 'the app shell' }],
        },
      }),
      201,
    );
    const synthesized = expectStatus(
      await api<{ candidateRevisionId: string | null }>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/merges/${merge.id}/synthesize`,
        { token: fixture.ownerToken, body: { loopId: loop.loop.id } },
      ),
      200,
    );
    expect(synthesized.candidateRevisionId).not.toBeNull();

    // Someone lands work of their own on the target after the candidate was composed.
    await landRevision(target.id, { ...prototypeContent, title: 'Moved on' }, synthesized.candidateRevisionId as string);

    const response = await api(server, 'POST', `/rooms/${fixture.roomId}/merges/${merge.id}/accept`, {
      token: fixture.ownerToken,
      body: {},
    });
    expect(response.status).toBe(409);
    const conflict = StaleBaseConflict.parse(response.body);
    expect(conflict.objectId).toBe(merge.targetObjectId);
    expect(conflict.baseRevisionId).toBe(merge.targetRevisionId);
  });
});

describe('reviews', () => {
  it('records a verdict from the requested reviewer only', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const revision = await firstRevisionOf(card.id);

    const review = expectStatus(
      await api<ReviewRequest>(server, 'POST', `/rooms/${fixture.roomId}/reviews`, {
        token: fixture.agentToken,
        body: {
          objectId: card.id,
          revisionId: revision.revisionId,
          reviewerSponsorId: fixture.memberSponsorId,
        },
      }),
      201,
    );
    expect(review.verdict).toBe('pending');
    expect(review.decidedAt).toBeNull();

    const selfAnswer = await api(
      server,
      'PATCH',
      `/rooms/${fixture.roomId}/reviews/${review.id}`,
      {
        token: fixture.ownerToken,
        body: { verdict: 'approved', findings: [] },
      },
    );
    expect(selfAnswer.status).toBe(403);

    const answered = expectStatus(
      await api<ReviewRequest>(server, 'PATCH', `/rooms/${fixture.roomId}/reviews/${review.id}`, {
        token: fixture.memberToken,
        body: {
          verdict: 'changes_suggested',
          findings: [{ severity: 'blocking', message: 'CTA contrast is below 4.5:1', selector: '#cta' }],
        },
      }),
      200,
    );
    expect(answered.verdict).toBe('changes_suggested');
    expect(answered.decidedAt).not.toBeNull();
    expect(answered.findings).toHaveLength(1);

    const trail = await history();
    expect(trail.reviews.map((entry) => entry.verdict)).toEqual(['changes_suggested']);
  });

  it('refuses an approval from an agent reviewer without writing a verdict', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const revision = await firstRevisionOf(card.id);
    // The owner's agent is the named reviewer, so it may answer: it just cannot approve.
    const review = expectStatus(
      await api<ReviewRequest>(server, 'POST', `/rooms/${fixture.roomId}/reviews`, {
        token: fixture.ownerToken,
        body: {
          objectId: card.id,
          revisionId: revision.revisionId,
          reviewerSponsorId: fixture.ownerSponsorId,
        },
      }),
      201,
    );

    const refused = await api(
      server,
      'PATCH',
      `/rooms/${fixture.roomId}/reviews/${review.id}`,
      { token: fixture.agentToken, body: { verdict: 'approved', findings: [] } },
    );
    const error = asError(refused.body);
    expect(refused.status).toBe(403);
    expect(error.type === 'error' && error.message).toContain('human-only-action');
    // Refused means refused: the review is still pending and no verdict was stored.
    const afterRefusal = (await history()).reviews.find((entry) => entry.id === review.id);
    expect(afterRefusal?.verdict).toBe('pending');
    expect(afterRefusal?.decidedAt).toBeNull();

    // Findings are not promotion: the same agent may record them.
    const findings = expectStatus(
      await api<ReviewRequest>(server, 'PATCH', `/rooms/${fixture.roomId}/reviews/${review.id}`, {
        token: fixture.agentToken,
        body: {
          verdict: 'changes_suggested',
          findings: [{ severity: 'blocking', message: 'CTA contrast is below 4.5:1', selector: '#cta' }],
        },
      }),
      200,
    );
    expect(findings.verdict).toBe('changes_suggested');
    expect(findings.findings).toHaveLength(1);
  });

  it('accepts an approval from a human reviewer', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const revision = await firstRevisionOf(card.id);
    const review = expectStatus(
      await api<ReviewRequest>(server, 'POST', `/rooms/${fixture.roomId}/reviews`, {
        token: fixture.ownerToken,
        body: {
          objectId: card.id,
          revisionId: revision.revisionId,
          reviewerSponsorId: fixture.memberSponsorId,
        },
      }),
      201,
    );

    const approved = expectStatus(
      await api<ReviewRequest>(server, 'PATCH', `/rooms/${fixture.roomId}/reviews/${review.id}`, {
        token: fixture.memberToken,
        body: { verdict: 'approved', findings: [] },
      }),
      200,
    );
    expect(approved.verdict).toBe('approved');
    expect(approved.decidedAt).not.toBeNull();
  });
});

describe('proposals', () => {
  it('accepts a forward ripple over a real edge and refuses an invented one', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const prototype = await createCard(server, fixture, prototypeContent, { x: 500, y: 80, zIndex: 2 });
    const briefRevision1 = await firstRevisionOf(brief.id);
    const prototypeRevision1 = await firstRevisionOf(prototype.id);

    const edge = expectStatus(
      await api<CausalEdge>(server, 'POST', `/rooms/${fixture.roomId}/edges`, {
        token: fixture.ownerToken,
        body: {
          relation: 'drives',
          from: { kind: 'revision', objectId: brief.id, revisionId: briefRevision1.revisionId },
          to: { kind: 'object', objectId: prototype.id },
        },
      }),
      201,
    );
    const briefRevision2 = await landRevision(
      brief.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      briefRevision1.revisionId,
    );

    const proposal = expectStatus(
      await api<Proposal>(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
        token: fixture.agentToken,
        body: {
          draft: {
            objectId: prototype.id,
            baseRevisionId: prototypeRevision1.revisionId,
            payload: prototypeContent,
          },
          origin: {
            kind: 'forward-ripple',
            sourceObjectId: brief.id,
            sourceRevisionId: briefRevision2.revisionId,
            edgeId: edge.id,
          },
        },
      }),
      201,
    );
    expect(proposal.author).toEqual({
      kind: 'agent',
      sponsorId: fixture.ownerSponsorId,
      agentSessionId: expect.stringMatching(/^ags_[0-9a-z]+$/) as unknown,
    });
    expect(proposal.origin.kind).toBe('forward-ripple');
    expect(proposal.status).toBe('open');

    const room = await snapshot();
    expect(room.proposals.map((entry) => entry.id)).toEqual([proposal.id]);

    const invented = await api(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
      token: fixture.agentToken,
      body: {
        draft: {
          objectId: prototype.id,
          baseRevisionId: prototypeRevision1.revisionId,
          payload: prototypeContent,
        },
        origin: {
          kind: 'forward-ripple',
          sourceObjectId: brief.id,
          sourceRevisionId: briefRevision2.revisionId,
          edgeId: 'edg_00000001',
        },
      },
    });
    expect(invented.status).toBe(400);
    expect(asError(invented.body).type === 'error' && JSON.stringify(invented.body)).toContain(
      'edg_00000001',
    );
  });
});
