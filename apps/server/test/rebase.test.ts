import {
  AttentionReport,
  type Card,
  type Proposal,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AddedMemberResponse,
  CardHistoryResponse,
  IssuedTokenResponse,
  RebaseResponse,
} from '../src/schemas.ts';
import {
  ALL_SCOPES,
  api,
  type ApiResponse,
  bootstrapRoom,
  expectStatus,
  prototypeContent,
  startServer,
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

/** The prototype the room argues about: two checks and a title both sides can edit. */
const prototype = {
  ...prototypeContent,
  title: 'Onboarding mock',
  source: { html: '<main id="app"><h1>Welcome</h1></main>', css: 'body { margin: 0; }', js: 'document.title = "v1";' },
};

async function card(token = fixture.ownerToken): Promise<Card> {
  return expectStatus(
    await api<Card>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
      token,
      body: { content: prototype, x: 120, y: 80, width: 320, height: 240, zIndex: 1 },
    }),
    201,
  );
}

async function headOf(objectId: string): Promise<Revision> {
  const history = expectStatus(
    await api<CardHistoryResponse>(
      server,
      'GET',
      `/rooms/${fixture.roomId}/cards/${objectId}/history`,
      { token: fixture.ownerToken },
    ),
    200,
  );
  const head = history.revisions.find((revision) => revision.revisionId === history.headRevisionId);
  if (head === undefined) throw new Error(`card ${objectId} has no head revision`);
  return head;
}

async function land(
  objectId: string,
  payload: unknown,
  token = fixture.ownerToken,
): Promise<Revision> {
  return expectStatus(
    await api<Revision>(server, 'POST', `/rooms/${fixture.roomId}/cards/${objectId}/revisions`, {
      token,
      body: { payload },
    }),
    201,
  );
}

async function propose(
  token: string,
  objectId: string,
  baseRevisionId: string,
  payload: unknown,
): Promise<Proposal> {
  return expectStatus(
    await api<Proposal>(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
      token,
      body: { draft: { objectId, baseRevisionId, payload }, origin: { kind: 'direct' } },
    }),
    201,
  );
}

/** The conflict body a genuine three-way conflict answers with. */
type ConflictBody = {
  type: 'rebase-conflict';
  code: string;
  objectId: string;
  baseRevisionId: string;
  headRevisionId: string;
  message: string;
  sections: { path: string; base: unknown; proposal: unknown; head: unknown }[];
};

function rebase(token: string, proposalId: string): Promise<ApiResponse<RebaseResponse | ConflictBody>> {
  return api<RebaseResponse | ConflictBody>(
    server,
    'POST',
    `/rooms/${fixture.roomId}/proposals/${proposalId}/rebase`,
    { token },
  );
}

async function attention(token: string): Promise<AttentionReport> {
  return expectStatus(
    await api<AttentionReport>(server, 'GET', `/rooms/${fixture.roomId}/attention`, { token }),
    200,
  );
}

describe('a stale proposal is not a dead end', () => {
  it('surfaces in the author’s attention, re-bases in one call, and can then be accepted', async () => {
    const card1 = await card();
    const base = await headOf(card1.id);
    // Maya drafts a title change on the revision she read.
    const proposal = await propose(fixture.memberToken, card1.id, base.revisionId, {
      ...prototype,
      title: 'Maya onboarding mock',
    });

    // Alex's own work lands first, on a different field, so the merge is clean.
    const head = await land(card1.id, {
      ...prototype,
      source: { ...prototype.source, js: 'document.title = "v2";' },
    });

    // (a1) The stale proposal is in its author's inbox, with both revisions and a reason.
    const inbox = await attention(fixture.memberToken);
    const stale = inbox.entries.find(
      (entry) => entry.kind === 'stale-proposal' && entry.proposalId === proposal.id,
    );
    if (stale === undefined || stale.kind !== 'stale-proposal') {
      throw new Error('the stale proposal should be in its author’s attention');
    }
    expect(stale.objectId).toBe(card1.id);
    expect(stale.baseRevisionId).toBe(base.revisionId);
    expect(stale.revisionId).toBe(base.revisionId);
    expect(stale.headRevisionId).toBe(head.revisionId);
    expect(stale.author).toEqual({ kind: 'human', sponsorId: fixture.memberSponsorId });
    expect(stale.reason).toContain(base.revisionId);
    expect(stale.reason).toContain(head.revisionId);
    expect(stale.reason).toContain('re-based');

    // The owner is not the author, so it is not in the owner's inbox as a stale proposal.
    const ownerInbox = await attention(fixture.ownerToken);
    expect(
      ownerInbox.entries.some(
        (entry) => entry.kind === 'stale-proposal' && entry.proposalId === proposal.id,
      ),
    ).toBe(false);

    // (a2) One call re-bases it: same id, same author, new base, and its checks re-run.
    const boundary = (await expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    )).seq;

    const rebased = expectStatus(await rebase(fixture.memberToken, proposal.id), 200);
    if ('type' in rebased) throw new Error('the re-base should have succeeded');
    expect(rebased.status).toBe('rebased');
    expect(rebased.proposal.id).toBe(proposal.id);
    expect(rebased.proposal.author).toEqual(proposal.author);
    expect(rebased.proposal.createdAt).toBe(proposal.createdAt);
    expect(rebased.previousBaseRevisionId).toBe(base.revisionId);
    expect(rebased.proposal.baseRevisionId).toBe(head.revisionId);
    expect(rebased.headRevisionId).toBe(head.revisionId);
    // The merged draft keeps the author's title and takes the head's source.
    if (rebased.proposal.payload.type !== 'prototype') throw new Error('a prototype was drafted');
    expect(rebased.proposal.payload.title).toBe('Maya onboarding mock');
    expect(rebased.proposal.payload.source.js).toBe('document.title = "v2";');
    // The re-run checks pass, and the diff says what the draft changes against the head.
    expect(rebased.run).not.toBeNull();
    expect(rebased.run?.status).toBe('passed');
    expect(rebased.run?.objectId).toBe(card1.id);
    expect(rebased.diff.entries.map((entry) => entry.path)).toContain('title');

    // The stale entry is gone now that the proposal is current again.
    const after = await attention(fixture.memberToken);
    expect(
      after.entries.some(
        (entry) => entry.kind === 'stale-proposal' && entry.proposalId === proposal.id,
      ),
    ).toBe(false);

    // (a3) The owner can accept the re-based proposal against the head it now names.
    expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.ownerToken,
        body: {
          objectId: card1.id,
          revisionId: head.revisionId,
          baseRevisionId: head.revisionId,
          kind: 'approve',
          rationale: 're-based and green',
          proposalId: proposal.id,
        },
      }),
      201,
    );

    // (a4) The re-base is in the immutable log: replay before it shows the draft as it was.
    const before = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}/replay?seq=${boundary}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    const thenProposal = before.proposals.find((row) => row.id === proposal.id);
    expect(thenProposal?.baseRevisionId).toBe(base.revisionId);
    const headSnapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    const replayedHead = expectStatus(
      await api<RoomSnapshot>(
        server,
        'GET',
        `/rooms/${fixture.roomId}/replay?seq=${headSnapshot.seq}`,
        { token: fixture.ownerToken },
      ),
      200,
    );
    expect(
      replayedHead.proposals.find((row) => row.id === proposal.id)?.baseRevisionId,
    ).toBe(head.revisionId);
  });

  it('answers a genuine conflict with both sides and writes nothing', async () => {
    const card1 = await card();
    const base = await headOf(card1.id);
    const proposal = await propose(fixture.memberToken, card1.id, base.revisionId, {
      ...prototype,
      title: 'Maya title',
    });
    // The owner edits the same field the draft edits.
    const head = await land(card1.id, { ...prototype, title: 'Alex title' });

    const response = await rebase(fixture.memberToken, proposal.id);
    expect(response.status).toBe(409);
    const body = response.body as ConflictBody;
    expect(body.type).toBe('rebase-conflict');
    expect(body.code).toBe('rebase-conflict');
    expect(body.baseRevisionId).toBe(base.revisionId);
    expect(body.headRevisionId).toBe(head.revisionId);
    expect(body.message).toContain('conflict');
    expect(body.sections).toEqual([
      { path: 'title', base: 'Onboarding mock', proposal: 'Maya title', head: 'Alex title' },
    ]);

    // Nothing was written: the head, the card and the proposal are all as they were.
    expect((await headOf(card1.id)).revisionId).toBe(head.revisionId);
    const snapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    const current = snapshot.cards.find((row) => row.id === card1.id);
    if (current === undefined || current.type !== 'prototype') throw new Error('the card is a prototype');
    expect(current.title).toBe('Alex title');
    expect(snapshot.revisions.filter((row) => row.objectId === card1.id)).toHaveLength(2);
    const stillOpen = snapshot.proposals.find((row) => row.id === proposal.id);
    expect(stillOpen?.status).toBe('open');
    expect(stillOpen?.baseRevisionId).toBe(base.revisionId);
  });

  it('lets an agent re-base its own proposal and refuses anyone else’s', async () => {
    // Ana is a third sponsor: neither the card's owner nor the proposal's author.
    const ana = expectStatus(
      await api<AddedMemberResponse>(server, 'POST', `/rooms/${fixture.roomId}/members`, {
        token: fixture.ownerToken,
        body: { displayName: 'Ana', color: '#6b4dd1', badge: 'ana-1', role: 'member' },
      }),
      201,
    );
    const anaAgent = expectStatus(
      await api<IssuedTokenResponse>(server, 'POST', `/rooms/${fixture.roomId}/tokens`, {
        token: ana.token,
        body: { agentLabel: "Ana's Agent", scopes: ALL_SCOPES },
      }),
      201,
    );
    const ownerAgent = expectStatus(
      await api<IssuedTokenResponse>(server, 'POST', `/rooms/${fixture.roomId}/tokens`, {
        token: fixture.ownerToken,
        body: { agentLabel: "Alex's Agent", scopes: ALL_SCOPES },
      }),
      201,
    );

    // Maya's card, so neither Alex nor Alex's agent owns it.
    const mayaCard = await card(fixture.memberToken);
    const base = await headOf(mayaCard.id);
    const proposal = await propose(ownerAgent.token, mayaCard.id, base.revisionId, {
      ...prototype,
      title: 'drafted by Alex’s agent',
    });
    await land(
      mayaCard.id,
      { ...prototype, source: { ...prototype.source, js: 'document.title = "maya v2";' } },
      fixture.memberToken,
    );

    // Another sponsor's agent is refused.
    const refused = await rebase(anaAgent.token, proposal.id);
    expect(refused.status).toBe(403);
    expect((refused.body as { message?: string }).message).toContain('only the proposal');

    // Its own agent re-bases it.
    const own = expectStatus(await rebase(ownerAgent.token, proposal.id), 200);
    if ('type' in own) throw new Error('the re-base should have succeeded');
    expect(own.proposal.author).toEqual({ kind: 'agent', sponsorId: fixture.ownerSponsorId, agentSessionId: expect.any(String) });
    expect(own.run?.status).toBe('passed');
  });

  it('refuses a proposal that is already on the head, by name', async () => {
    const card1 = await card();
    const base = await headOf(card1.id);
    const proposal = await propose(fixture.memberToken, card1.id, base.revisionId, {
      ...prototype,
      title: 'current already',
    });

    const response = await rebase(fixture.memberToken, proposal.id);
    expect(response.status).toBe(409);
    const body = response.body as { code?: string; message?: string };
    expect(body.code).toBe('conflict');
    expect(body.message).toContain('already based on the head revision');
  });
});
