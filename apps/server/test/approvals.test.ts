import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Card, Proposal, RevisionId, RoomSnapshot } from '@kiln/protocol';
import type {
  AcceptApprovalsResponse,
  ApprovalQueue,
  CardDelegateResponse,
  CardHistoryResponse,
} from '../src/schemas.ts';
import { ALL_SCOPES, api, bootstrapRoom, createCard, expectStatus, startServer, type TestServer } from './helpers.ts';

/**
 * L12c-2: an approval queue that does not stall two teams. The backlog is ordered by
 * what can actually be cleared, a batch accept takes exactly the ready ones in one
 * transaction and names the reason for every other id, and the card owner can hand one
 * card's decisions to another human — never to an agent.
 */

const servers: TestServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function newServer(): Promise<TestServer> {
  const server = await startServer();
  servers.push(server);
  return server;
}

/** A prototype whose single check passes; `failing` makes it log an error instead. */
function prototypeContent(title: string, failing = false) {
  return {
    type: 'prototype',
    title,
    source: {
      html: `<main id="app"><h1>${title}</h1></main>`,
      css: 'body { margin: 0; }',
      js: failing ? 'console.error("the mockup is broken")' : '',
    },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
    ],
  };
}

function briefContent(title: string) {
  return {
    type: 'brief',
    title,
    bodyMarkdown: `# ${title}\n\nA brief with no checks at all.`,
    goals: [],
    constraints: [],
    openQuestions: [],
  };
}

async function propose(
  server: TestServer,
  roomId: string,
  token: string,
  objectId: string,
  baseRevisionId: string,
  payload: unknown,
): Promise<Proposal> {
  return expectStatus(
    await api<Proposal>(server, 'POST', `/rooms/${roomId}/proposals`, {
      token,
      body: { draft: { objectId, baseRevisionId, payload }, origin: { kind: 'direct' } },
    }),
    201,
  );
}

async function headOf(
  server: TestServer,
  roomId: string,
  objectId: string,
  token: string,
): Promise<RevisionId> {
  const history = expectStatus(
    await api<CardHistoryResponse>(server, 'GET', `/rooms/${roomId}/cards/${objectId}/history`, { token }),
    200,
  );
  const head = history.headRevisionId;
  if (head === null) throw new Error(`card ${objectId} has no head revision`);
  return head;
}

function queue(server: TestServer, roomId: string, token: string) {
  return api<ApprovalQueue>(server, 'GET', `/rooms/${roomId}/approvals`, { token });
}

function accept(server: TestServer, roomId: string, token: string, proposalIds: readonly string[]) {
  return api<AcceptApprovalsResponse>(server, 'POST', `/rooms/${roomId}/approvals/accept`, {
    token,
    body: { proposalIds },
  });
}

function decisions(server: TestServer): number {
  const db = new DatabaseSync(server.databasePath, { readOnly: true });
  const row = db.prepare('SELECT COUNT(*) AS count FROM decisions').get() as { count: number };
  db.close();
  return Number(row.count);
}

describe('approval queue: ordered by readiness', () => {
  it('puts passing first, then no checks, then failing, and never presents a stale one as ready', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const prototype = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const brief = await createCard(server, fixture, briefContent('Onboarding brief'), {
      x: 500,
      y: 80,
      zIndex: 2,
    });
    // Move the prototype's head, so a proposal based on revision 1 is genuinely stale.
    const firstHead = await headOf(server, fixture.roomId, prototype.id, fixture.ownerToken);
    expectStatus(
      await api<Card>(server, 'POST', `/rooms/${fixture.roomId}/cards/${prototype.id}/revisions`, {
        token: fixture.ownerToken,
        body: { payload: prototypeContent('Checkout mock v2'), baseRevisionId: firstHead },
      }),
      201,
    );
    const head = await headOf(server, fixture.roomId, prototype.id, fixture.ownerToken);
    expect(head).not.toBe(firstHead);
    const briefHead = await headOf(server, fixture.roomId, brief.id, fixture.ownerToken);

    const passing = await propose(server, fixture.roomId, fixture.memberToken, prototype.id, head, prototypeContent('Passing draft'));
    const failing = await propose(
      server,
      fixture.roomId,
      fixture.memberToken,
      prototype.id,
      head,
      prototypeContent('Failing draft', true),
    );
    const unchecked = await propose(
      server,
      fixture.roomId,
      fixture.memberToken,
      brief.id,
      briefHead,
      briefContent('Onboarding brief, revised'),
    );
    const stale = await propose(server, fixture.roomId, fixture.memberToken, prototype.id, firstHead, prototypeContent('Stale draft'));

    const answer = expectStatus(await queue(server, fixture.roomId, fixture.ownerToken), 200);
    expect(answer.entries.map((entry) => entry.proposal.id)).toEqual([
      passing.id,
      unchecked.id,
      failing.id,
      stale.id,
    ]);
    const byId = new Map(answer.entries.map((entry) => [entry.proposal.id, entry]));
    expect(byId.get(passing.id)?.checks).toEqual({ status: 'passing', passed: 1, total: 1 });
    expect(byId.get(passing.id)?.ready).toBe(true);
    expect(byId.get(passing.id)?.stale).toBe(false);
    expect(byId.get(passing.id)?.baseIsHead).toBe(true);
    expect(byId.get(unchecked.id)?.checks).toEqual({ status: 'none' });
    expect(byId.get(unchecked.id)?.ready).toBe(false);
    expect(byId.get(failing.id)?.checks.status).toBe('failing');
    expect(byId.get(failing.id)?.ready).toBe(false);
    expect(byId.get(stale.id)?.stale).toBe(true);
    expect(byId.get(stale.id)?.baseIsHead).toBe(false);
    expect(byId.get(stale.id)?.ready).toBe(false);
    expect(byId.get(stale.id)?.reason).toContain('re-base');

    // Another sponsor's backlog is not this sponsor's business.
    const outsider = expectStatus(await queue(server, fixture.roomId, fixture.memberToken), 200);
    expect(outsider.entries).toEqual([]);
  });
});

describe('approval queue: batch accept takes exactly the ready subset', () => {
  it('accepts the passing one, names the reasons for the other two, and writes one decision', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const firstHead = await headOf(server, fixture.roomId, card.id, fixture.ownerToken);
    expectStatus(
      await api<Card>(server, 'POST', `/rooms/${fixture.roomId}/cards/${card.id}/revisions`, {
        token: fixture.ownerToken,
        body: { payload: prototypeContent('Checkout mock v2'), baseRevisionId: firstHead },
      }),
      201,
    );
    const head = await headOf(server, fixture.roomId, card.id, fixture.ownerToken);
    const passing = await propose(server, fixture.roomId, fixture.memberToken, card.id, head, prototypeContent('Passing draft'));
    const failing = await propose(
      server,
      fixture.roomId,
      fixture.memberToken,
      card.id,
      head,
      prototypeContent('Failing draft', true),
    );
    const stale = await propose(server, fixture.roomId, fixture.memberToken, card.id, firstHead, prototypeContent('Stale draft'));

    const decisionsBefore = decisions(server);
    const answer = expectStatus(
      await accept(server, fixture.roomId, fixture.ownerToken, [passing.id, failing.id, stale.id]),
      200,
    );
    expect(answer.accepted.map((entry) => entry.proposalId)).toEqual([passing.id]);
    expect(answer.accepted[0]?.decision.kind).toBe('approve');
    expect(answer.accepted[0]?.decision.decidedBy.sponsorId).toBe(fixture.ownerSponsorId);
    const refused = new Map(answer.refused.map((entry) => [entry.proposalId, entry]));
    expect(refused.get(failing.id)?.code).toBe('checks-failing');
    expect(refused.get(failing.id)?.reason).toContain('No console errors');
    expect(refused.get(stale.id)?.code).toBe('stale-base');
    expect(refused.get(stale.id)?.reason).toContain('head is now');

    // One decision, one revision, and the two refused proposals are untouched.
    expect(decisions(server)).toBe(decisionsBefore + 1);
    const state = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
      200,
    );
    const status = new Map(state.proposals.map((proposal) => [proposal.id, proposal.status]));
    expect(status.get(passing.id)).toBe('accepted');
    expect(status.get(failing.id)).toBe('open');
    expect(status.get(stale.id)).toBe('open');
    // The accepted draft is the card's head now, through the ordinary append-only path.
    const history = expectStatus(
      await api<CardHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/cards/${card.id}/history`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(history.headRevisionId).toBe(answer.accepted[0]?.revision.revisionId);
    expect(history.revisions.map((revision) => revision.seq)).toEqual([1, 2, 3]);
  });

  it('refuses an agent before it reads an id, and writes no decision', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const head = await headOf(server, fixture.roomId, card.id, fixture.ownerToken);
    const passing = await propose(server, fixture.roomId, fixture.memberToken, card.id, head, prototypeContent('Passing draft'));
    const decisionsBefore = decisions(server);

    const refused = await accept(server, fixture.roomId, fixture.agentToken, [passing.id]);
    expect(refused.status).toBe(403);
    expect((refused.body as unknown as { code: string }).code).toBe('forbidden');
    expect(decisions(server)).toBe(decisionsBefore);

    // The proposal is still open, so nothing was consumed by the attempt.
    const state = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
      200,
    );
    expect(state.proposals.find((proposal) => proposal.id === passing.id)?.status).toBe('open');
  });
});

describe('approval queue: a delegate is a human, and only a human', () => {
  it('lets the named human decide that card, and only that card', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const delegated = await createCard(server, fixture, prototypeContent('Delegated mock'));
    const kept = await createCard(server, fixture, prototypeContent('Kept mock'), {
      x: 500,
      y: 80,
      zIndex: 2,
    });
    const delegatedHead = await headOf(server, fixture.roomId, delegated.id, fixture.ownerToken);
    const keptHead = await headOf(server, fixture.roomId, kept.id, fixture.ownerToken);
    const ready = await propose(server, fixture.roomId, fixture.memberToken, delegated.id, delegatedHead, prototypeContent('Ready draft'));
    const otherReady = await propose(server, fixture.roomId, fixture.memberToken, kept.id, keptHead, prototypeContent('Other draft'));

    const named = expectStatus(
      await api<CardDelegateResponse>(server, 'PUT', `/rooms/${fixture.roomId}/cards/${delegated.id}/delegate`, {
        token: fixture.ownerToken,
        body: { sponsorId: fixture.memberSponsorId },
      }),
      200,
    );
    expect(named.delegate?.id).toBe(fixture.memberSponsorId);
    expect(named.setBy).toBe(fixture.ownerSponsorId);

    // The delegate's queue is now the card they were given, and nothing else.
    const delegateQueue = expectStatus(await queue(server, fixture.roomId, fixture.memberToken), 200);
    expect(delegateQueue.entries.map((entry) => entry.proposal.id)).toEqual([ready.id]);

    // They may accept it, and may not accept the card they were not given.
    const accepted = expectStatus(await accept(server, fixture.roomId, fixture.memberToken, [ready.id]), 200);
    expect(accepted.accepted.map((entry) => entry.proposalId)).toEqual([ready.id]);
    expect(accepted.accepted[0]?.decision.decidedBy.sponsorId).toBe(fixture.memberSponsorId);
    const refused = expectStatus(
      await accept(server, fixture.roomId, fixture.memberToken, [otherReady.id]),
      200,
    );
    expect(refused.accepted).toEqual([]);
    expect(refused.refused[0]?.code).toBe('not-yours-to-decide');

    // Clearing the delegation appends a row and takes the card back.
    const cleared = expectStatus(
      await api<CardDelegateResponse>(server, 'PUT', `/rooms/${fixture.roomId}/cards/${delegated.id}/delegate`, {
        token: fixture.ownerToken,
        body: { sponsorId: null },
      }),
      200,
    );
    expect(cleared.delegate).toBeNull();
    const afterClear = expectStatus(await queue(server, fixture.roomId, fixture.memberToken), 200);
    expect(afterClear.entries).toEqual([]);

    // The hand-over log is append-only: two rows, oldest first, nothing rewritten.
    const db = new DatabaseSync(server.databasePath, { readOnly: true });
    const rows = db
      .prepare('SELECT sponsor_id FROM card_delegates WHERE object_id = ? ORDER BY created_at, id')
      .all(delegated.id) as { sponsor_id: string | null }[];
    db.close();
    expect(rows.map((row) => row.sponsor_id)).toEqual([fixture.memberSponsorId, null]);
  });

  it('refuses an agent as the caller and refuses a sponsor that is not a member', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Checkout mock'));

    // (e) an agent token can never name a delegate.
    const byAgent = await api<{ code: string }>(
      server,
      'PUT',
      `/rooms/${fixture.roomId}/cards/${card.id}/delegate`,
      { token: fixture.agentToken, body: { sponsorId: fixture.memberSponsorId } },
    );
    expect(byAgent.status).toBe(403);
    expect(byAgent.body.code).toBe('forbidden');

    // An agent session is not a sponsor at all, so its id cannot even be expressed:
    // the body schema refuses `ags_...` before any lookup happens.
    const agentSession = expectStatus(
      await api<{ agentSession: { id: string } }>(server, 'POST', `/rooms/${fixture.roomId}/tokens`, {
        token: fixture.ownerToken,
        body: { agentLabel: "Alex's Agent", scopes: ALL_SCOPES },
      }),
      201,
    );
    const bySessionId = await api<{ code: string; message: string }>(
      server,
      'PUT',
      `/rooms/${fixture.roomId}/cards/${card.id}/delegate`,
      { token: fixture.ownerToken, body: { sponsorId: agentSession.agentSession.id } },
    );
    expect(bySessionId.status).toBe(400);
    expect(bySessionId.body.message).toContain('expected spn_');

    // A well-formed sponsor id that names nobody is refused by name too.
    const unknownSponsor = await api<{ code: string; message: string }>(
      server,
      'PUT',
      `/rooms/${fixture.roomId}/cards/${card.id}/delegate`,
      { token: fixture.ownerToken, body: { sponsorId: 'spn_0000000000000000' } },
    );
    expect(unknownSponsor.status).toBe(400);
    expect(unknownSponsor.body.message).toContain('only a human member can be a delegate');

    // A member cannot name a delegate on someone else's card either.
    const byMember = await api<{ code: string }>(
      server,
      'PUT',
      `/rooms/${fixture.roomId}/cards/${card.id}/delegate`,
      { token: fixture.memberToken, body: { sponsorId: fixture.memberSponsorId } },
    );
    expect(byMember.status).toBe(403);
  });
});
