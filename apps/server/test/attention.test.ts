import {
  AttentionReport,
  type CausalEdge,
  type Card,
  type Proposal,
  type ReviewRequest,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeterministicRippleDrafter } from '../src/generation/ripple.ts';
import type { RoomHistoryResponse } from '../src/schemas.ts';
import {
  api,
  bootstrapRoom,
  briefContent,
  expectStatus,
  prototypeContent,
  startServer,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

let server: TestServer;
let fixture: RoomFixture;

beforeEach(async () => {
  server = await startServer({ rippleDrafter: new DeterministicRippleDrafter() });
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  await server.close();
});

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

async function headOf(cardId: string): Promise<Revision> {
  const revisions = (await history()).revisions.filter((entry) => entry.objectId === cardId);
  const head = revisions.at(-1);
  if (head === undefined) throw new Error(`card ${cardId} has no revisions`);
  return head;
}

async function cardAs(token: string, content: unknown, x = 120): Promise<Card> {
  return expectStatus(
    await api<Card>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
      token,
      body: { content, x, y: 80, width: 320, height: 240, zIndex: 1 },
    }),
    201,
  );
}

async function edgeAs(
  token: string,
  from: { objectId: string; revisionId: string },
  toObjectId: string,
): Promise<CausalEdge> {
  return expectStatus(
    await api<CausalEdge>(server, 'POST', `/rooms/${fixture.roomId}/edges`, {
      token,
      body: {
        relation: 'drives',
        from: { kind: 'revision', objectId: from.objectId, revisionId: from.revisionId },
        to: { kind: 'object', objectId: toObjectId },
      },
    }),
    201,
  );
}

async function requestReviewAs(
  token: string,
  objectId: string,
  revisionId: string,
  reviewerSponsorId: string,
): Promise<ReviewRequest> {
  return expectStatus(
    await api<ReviewRequest>(server, 'POST', `/rooms/${fixture.roomId}/reviews`, {
      token,
      body: { objectId, revisionId, reviewerSponsorId },
    }),
    201,
  );
}

async function proposeAs(token: string, card: Card): Promise<Proposal> {
  const head = await headOf(card.id);
  return expectStatus(
    await api<Proposal>(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
      token,
      body: {
        draft: { objectId: card.id, baseRevisionId: head.revisionId, payload: head.payload },
        origin: { kind: 'direct' },
      },
    }),
    201,
  );
}

async function attention(token: string): Promise<AttentionReport> {
  return expectStatus(
    await api<AttentionReport>(server, 'GET', `/rooms/${fixture.roomId}/attention`, { token }),
    200,
  );
}

/**
 * Two sponsors' worth of work in one room. Alex (owner) and Maya (member) each own a
 * brief that drives a prototype, each has a review they were asked to answer, and each
 * has a proposal on one of their own cards. Nothing here is shared, so the two
 * attention answers must not overlap at all.
 */
type SponsorScope = {
  readonly brief: Card;
  readonly prototype: Card;
  readonly briefHead: Revision;
  readonly prototypeHead: Revision;
  readonly staleSince: Revision;
  readonly review: ReviewRequest;
  readonly reviewRevision: Revision;
  readonly proposal: Proposal;
};

async function seed(token: string, sponsorId: string, x: number): Promise<SponsorScope> {
  const brief = await cardAs(token, briefContent, x);
  const prototype = await cardAs(token, prototypeContent, x + 400);
  const briefHead = await headOf(brief.id);
  const prototypeHead = await headOf(prototype.id);
  await edgeAs(token, { objectId: brief.id, revisionId: briefHead.revisionId }, prototype.id);

  // The brief moves, so the prototype this sponsor owns is stale.
  const staleSince = expectStatus(
    await api<Revision>(server, 'POST', `/rooms/${fixture.roomId}/cards/${brief.id}/revisions`, {
      token,
      body: { payload: { ...briefContent, title: 'Moved on' }, baseRevisionId: briefHead.revisionId },
    }),
    201,
  );

  // A review this sponsor was asked to answer, pinned to one exact revision.
  const review = await requestReviewAs(fixture.memberToken === token ? fixture.ownerToken : fixture.memberToken, prototype.id, prototypeHead.revisionId, sponsorId);

  // A proposal on this sponsor's own card, waiting for their decision.
  const proposal = await proposeAs(
    fixture.memberToken === token ? fixture.ownerToken : fixture.memberToken,
    prototype,
  );

  return {
    brief,
    prototype,
    briefHead,
    prototypeHead,
    staleSince,
    review,
    reviewRevision: prototypeHead,
    proposal,
  };
}

describe('attention query', () => {
  it('returns exactly the caller sponsor items, every one naming its revision, and never another sponsor', async () => {
    const alex = await seed(fixture.ownerToken, fixture.ownerSponsorId, 120);
    const maya = await seed(fixture.memberToken, fixture.memberSponsorId, 1600);

    const alexReport = await attention(fixture.ownerToken);
    const mayaReport = await attention(fixture.memberToken);

    expect(alexReport.sponsorId).toBe(fixture.ownerSponsorId);
    expect(mayaReport.sponsorId).toBe(fixture.memberSponsorId);

    // Three kinds each: the stale card, the review they must answer, the proposal they
    // must decide.
    expect(alexReport.entries.map((entry) => entry.kind).sort()).toEqual([
      'proposal-awaiting-human-decision',
      'review-awaiting-verdict',
      'stale-card',
    ]);
    expect(mayaReport.entries.map((entry) => entry.kind).sort()).toEqual([
      'proposal-awaiting-human-decision',
      'review-awaiting-verdict',
      'stale-card',
    ]);

    const staleOf = (report: AttentionReport, objectId: string) =>
      report.entries.find((entry) => entry.kind === 'stale-card' && entry.objectId === objectId);
    const reviewOf = (report: AttentionReport, reviewId: string) =>
      report.entries.find(
        (entry) => entry.kind === 'review-awaiting-verdict' && entry.reviewId === reviewId,
      );
    const proposalOf = (report: AttentionReport, proposalId: string) =>
      report.entries.find(
        (entry) => entry.kind === 'proposal-awaiting-human-decision' && entry.proposalId === proposalId,
      );

    // Alex sees Alex's items, each naming the exact revision it is about.
    const alexStale = staleOf(alexReport, alex.prototype.id);
    if (alexStale === undefined || alexStale.kind !== 'stale-card') {
      throw new Error("Alex's stale card is missing");
    }
    expect(alexStale.revisionId).toBe(alex.prototypeHead.revisionId);
    expect(alexStale.staleSinceRevisionId).toBe(alex.staleSince.revisionId);
    expect(alexStale.sourceObjectId).toBe(alex.brief.id);

    const alexReview = reviewOf(alexReport, alex.review.id);
    if (alexReview === undefined || alexReview.kind !== 'review-awaiting-verdict') {
      throw new Error("Alex's review is missing");
    }
    expect(alexReview.revisionId).toBe(alex.reviewRevision.revisionId);
    expect(alexReview.verdict).toBe('pending');

    const alexProposal = proposalOf(alexReport, alex.proposal.id);
    if (alexProposal === undefined || alexProposal.kind !== 'proposal-awaiting-human-decision') {
      throw new Error("Alex's proposal is missing");
    }
    expect(alexProposal.revisionId).toBe(alex.proposal.baseRevisionId);
    expect(alexProposal.objectId).toBe(alex.prototype.id);

    // And the same for Maya.
    const mayaStale = staleOf(mayaReport, maya.prototype.id);
    if (mayaStale === undefined || mayaStale.kind !== 'stale-card') {
      throw new Error("Maya's stale card is missing");
    }
    expect(mayaStale.staleSinceRevisionId).toBe(maya.staleSince.revisionId);
    const mayaReview = reviewOf(mayaReport, maya.review.id);
    if (mayaReview === undefined || mayaReview.kind !== 'review-awaiting-verdict') {
      throw new Error("Maya's review is missing");
    }
    expect(mayaReview.revisionId).toBe(maya.reviewRevision.revisionId);
    const mayaProposal = proposalOf(mayaReport, maya.proposal.id);
    if (mayaProposal === undefined || mayaProposal.kind !== 'proposal-awaiting-human-decision') {
      throw new Error("Maya's proposal is missing");
    }
    expect(mayaProposal.revisionId).toBe(maya.proposal.baseRevisionId);

    // Nothing crosses the sponsor boundary.
    expect(alexReport.entries).toHaveLength(3);
    expect(mayaReport.entries).toHaveLength(3);
    const keys = (report: AttentionReport) =>
      report.entries.map((entry) => {
        switch (entry.kind) {
          case 'stale-card':
            return `stale:${entry.objectId}:${entry.revisionId}`;
          case 'review-awaiting-verdict':
            return `review:${entry.reviewId}:${entry.revisionId}`;
          case 'proposal-awaiting-human-decision':
            return `proposal:${entry.proposalId}:${entry.revisionId}`;
        }
      });
    const alexKeys = new Set(keys(alexReport));
    const mayaKeys = keys(mayaReport);
    for (const key of mayaKeys) expect(alexKeys.has(key)).toBe(false);
    // The two answers are disjoint, and each names only its own cards.
    const alexObjects = new Set(alexReport.entries.map((entry) => entry.objectId));
    expect(alexObjects.has(maya.prototype.id)).toBe(false);
    expect(alexObjects.has(maya.brief.id)).toBe(false);

    // Every entry names a revision that exists in this room, exactly.
    const revisionIds = new Set((await history()).revisions.map((entry) => entry.revisionId));
    for (const entry of [...alexReport.entries, ...mayaReport.entries]) {
      expect(revisionIds.has(entry.revisionId)).toBe(true);
    }
  });

  it('reports a changes_suggested review to its reviewer and drops a decided approval', async () => {
    const card = await cardAs(fixture.ownerToken, prototypeContent);
    const head = await headOf(card.id);
    const review = await requestReviewAs(
      fixture.memberToken,
      card.id,
      head.revisionId,
      fixture.ownerSponsorId,
    );

    // The reviewer answers with findings, which still leaves work with them.
    expectStatus(
      await api<ReviewRequest>(server, 'PATCH', `/rooms/${fixture.roomId}/reviews/${review.id}`, {
        token: fixture.ownerToken,
        body: {
          verdict: 'changes_suggested',
          findings: [{ severity: 'major', message: 'The price is below the fold', selector: '#cta' }],
        },
      }),
      200,
    );
    const withFindings = await attention(fixture.ownerToken);
    const entry = withFindings.entries.find(
      (candidate) => candidate.kind === 'review-awaiting-verdict',
    );
    if (entry === undefined || entry.kind !== 'review-awaiting-verdict') {
      throw new Error('a changes_suggested review still needs its reviewer');
    }
    expect(entry.verdict).toBe('changes_suggested');
    expect(entry.revisionId).toBe(head.revisionId);

    // An approval is answered: it leaves the inbox.
    expectStatus(
      await api<ReviewRequest>(server, 'PATCH', `/rooms/${fixture.roomId}/reviews/${review.id}`, {
        token: fixture.ownerToken,
        body: { verdict: 'approved', findings: [] },
      }),
      200,
    );
    const approved = await attention(fixture.ownerToken);
    expect(approved.entries.filter((candidate) => candidate.kind === 'review-awaiting-verdict')).toEqual(
      [],
    );
  });

  it("scopes an agent token to its sponsor's inbox, naming the human act in the entry kind", async () => {
    const alex = await seed(fixture.ownerToken, fixture.ownerSponsorId, 120);
    await seed(fixture.memberToken, fixture.memberSponsorId, 1600);

    const human = await attention(fixture.ownerToken);
    const agent = await attention(fixture.agentToken);

    expect(agent.sponsorId).toBe(fixture.ownerSponsorId);
    expect(agent.actor).toEqual({
      kind: 'agent',
      sponsorId: fixture.ownerSponsorId,
      agentSessionId: expect.stringMatching(/^ags_[0-9a-z]+$/) as unknown,
    });
    // The agent reads the same sponsor scope, and the decide entry is not omitted: its
    // kind says the act is a human one.
    expect(agent.entries.map((entry) => entry.kind).sort()).toEqual(
      human.entries.map((entry) => entry.kind).sort(),
    );
    const decide = agent.entries.find(
      (entry) => entry.kind === 'proposal-awaiting-human-decision',
    );
    if (decide === undefined || decide.kind !== 'proposal-awaiting-human-decision') {
      throw new Error('the agent must see the proposal it cannot decide');
    }
    expect(decide.proposalId).toBe(alex.proposal.id);
    expect(decide.revisionId).toBe(alex.proposal.baseRevisionId);
  });

  it('is empty for a sponsor with nothing pending', async () => {
    const report = await attention(fixture.memberToken);
    expect(report.entries).toEqual([]);
    expect(report.sponsorId).toBe(fixture.memberSponsorId);
    // And the room itself is untouched by a read.
    expect((await snapshot()).proposals).toEqual([]);
  });
});
