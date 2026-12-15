import { afterEach, describe, expect, it } from 'vitest';
import type { Card, RoomSnapshot, TaskRow } from '@kiln/protocol';
import type { CardHistoryResponse, IssuedTokenResponse, TaskRowOutcome } from '../src/schemas.ts';
import { ALL_SCOPES, api, bootstrapRoom, createCard, expectStatus, startServer, type TestServer } from './helpers.ts';

/**
 * L12c-1: a tasks card worked by two agents without a collision. Claiming a row or
 * moving its status is a row-scoped proposal, so it changes one row, never goes stale
 * when a sibling row moves, and lands onto the head as it is at decision time.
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

type Row = {
  readonly id: string;
  readonly title: string;
  readonly selfServe?: boolean;
};

function tasksContent(rows: readonly Row[]) {
  return {
    type: 'tasks',
    title: 'Onboarding tasks',
    rows: rows.map((row) => ({
      id: row.id,
      title: row.title,
      owner: null,
      status: 'todo',
      acceptanceCriteria: [],
      ...(row.selfServe === undefined ? {} : { selfServe: row.selfServe }),
    })),
  };
}

const ROWS: readonly Row[] = [
  { id: 'itm_0001', title: 'Write the migration' },
  { id: 'itm_0002', title: 'Wire the empty state' },
];

async function tasksCard(server: TestServer, roomId: string, token: string, rows = ROWS): Promise<Card> {
  return expectStatus(
    await api<Card>(server, 'POST', `/rooms/${roomId}/cards`, {
      token,
      body: { content: tasksContent(rows), x: 80, y: 80, width: 420, height: 320, zIndex: 0 },
    }),
    201,
  );
}

async function agentToken(
  server: TestServer,
  roomId: string,
  ownerToken: string,
  label: string,
): Promise<IssuedTokenResponse> {
  return expectStatus(
    await api<IssuedTokenResponse>(server, 'POST', `/rooms/${roomId}/tokens`, {
      token: ownerToken,
      body: { agentLabel: label, scopes: ALL_SCOPES },
    }),
    201,
  );
}

function claim(server: TestServer, roomId: string, cardId: string, rowId: string, token: string, body: unknown = {}) {
  return api<TaskRowOutcome>(server, 'POST', `/rooms/${roomId}/cards/${cardId}/tasks/${rowId}/claim`, {
    token,
    body,
  });
}

function status(server: TestServer, roomId: string, cardId: string, rowId: string, token: string, value: string) {
  return api<TaskRowOutcome>(server, 'POST', `/rooms/${roomId}/cards/${cardId}/tasks/${rowId}/status`, {
    token,
    body: { status: value },
  });
}

function land(server: TestServer, roomId: string, proposalId: string, token: string) {
  return api<TaskRowOutcome>(server, 'POST', `/rooms/${roomId}/proposals/${proposalId}/land`, { token });
}

function rowsOf(card: Card): readonly TaskRow[] {
  if (card.type !== 'tasks') throw new Error(`expected a tasks card, got ${card.type}`);
  return card.rows;
}

describe('task rows: two agents claim two rows and both land', () => {
  it('lands both claims, each touching only its own row, with no stale base', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await tasksCard(server, fixture.roomId, fixture.ownerToken);
    const first = await agentToken(server, fixture.roomId, fixture.ownerToken, "Alex's Agent");
    const second = await agentToken(server, fixture.roomId, fixture.ownerToken, "Alex's second Agent");

    // Both claims are drafted against the same head revision: that is the collision
    // this slice removes, and neither is refused for it.
    const [claimA, claimB] = await Promise.all([
      claim(server, fixture.roomId, card.id, 'itm_0001', first.token),
      claim(server, fixture.roomId, card.id, 'itm_0002', second.token),
    ]);
    expect(claimA.status).toBe(202);
    expect(claimB.status).toBe(202);
    const proposalA = claimA.body.status === 'proposed' ? claimA.body.proposal : null;
    const proposalB = claimB.body.status === 'proposed' ? claimB.body.proposal : null;
    expect(proposalA?.rowScope).toEqual({ rowId: 'itm_0001', changes: { owner: expect.objectContaining({ kind: 'agent' }) } });
    expect(proposalB?.rowScope?.rowId).toBe('itm_0002');
    // Neither proposal went stale even though both share one base.
    const inbox = expectStatus(
      await api<{ entries: readonly { kind: string }[] }>(server, 'GET', `/rooms/${fixture.roomId}/attention`, {
        token: first.token,
      }),
      200,
    );
    expect(inbox.entries.some((entry) => entry.kind === 'stale-proposal')).toBe(false);

    // The owner accepts both, in either order; the second lands on a head the first
    // already moved, which is exactly the case a whole-card base would refuse.
    const landedA = expectStatus(
      await land(server, fixture.roomId, proposalA?.id ?? '', fixture.ownerToken),
      201,
    );
    expect(landedA.status).toBe('applied');
    const landedB = expectStatus(
      await land(server, fixture.roomId, proposalB?.id ?? '', fixture.ownerToken),
      201,
    );
    expect(landedB.status).toBe('applied');

    const rows = rowsOf(landedB.status === 'applied' ? landedB.card : card);
    const sessionOf = (owner: TaskRow['owner']): string | null =>
      owner !== null && owner.kind === 'agent' ? owner.agentSessionId : null;
    expect(sessionOf(rows[0]?.owner ?? null)).toBe(first.agentSession.id);
    expect(sessionOf(rows[1]?.owner ?? null)).toBe(second.agentSession.id);
    // Nothing else about the rows moved.
    expect(rows[0]?.title).toBe('Write the migration');
    expect(rows[1]?.title).toBe('Wire the empty state');
    expect(rows.map((row) => row.status)).toEqual(['todo', 'todo']);
  });

  it('keeps one head: History shows both row revisions and replay shows the row unclaimed', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await tasksCard(server, fixture.roomId, fixture.ownerToken);
    const atCreation = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
      200,
    );
    const member = await claim(server, fixture.roomId, card.id, 'itm_0001', fixture.memberToken);
    const proposal = member.body.status === 'proposed' ? member.body.proposal : null;
    expectStatus(await land(server, fixture.roomId, proposal?.id ?? '', fixture.ownerToken), 201);
    const second = await claim(server, fixture.roomId, card.id, 'itm_0002', fixture.memberToken);
    const secondProposal = second.body.status === 'proposed' ? second.body.proposal : null;
    expectStatus(await land(server, fixture.roomId, secondProposal?.id ?? '', fixture.ownerToken), 201);

    const history = expectStatus(
      await api<CardHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/cards/${card.id}/history`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(history.revisions.length).toBe(3);
    expect(history.revisions.map((revision) => revision.seq)).toEqual([1, 2, 3]);
    // Each landed revision carries one more claimed row than the one before it.
    const owners = history.revisions.map((revision) => {
      const payload = revision.payload;
      if (payload.type !== 'tasks') throw new Error('expected a tasks payload');
      return payload.rows.map((row) => row.owner?.sponsorId ?? null);
    });
    expect(owners[0]).toEqual([null, null]);
    expect(owners[2]).toEqual([fixture.memberSponsorId, fixture.memberSponsorId]);

    // Replay at the seq the card was created at: the row is unclaimed there.
    const replay = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}/replay?seq=${atCreation.seq}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    const replayed = replay.cards.find((candidate) => candidate.id === card.id);
    expect(replayed === undefined ? null : rowsOf(replayed)[0]?.owner).toBeNull();
  });
});

describe('task rows: a row already held by another sponsor is refused', () => {
  it('refuses the second claim with a named 409 and writes no revision', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await tasksCard(server, fixture.roomId, fixture.ownerToken);

    const held = await claim(server, fixture.roomId, card.id, 'itm_0001', fixture.memberToken);
    const proposal = held.body.status === 'proposed' ? held.body.proposal : null;
    expectStatus(await land(server, fixture.roomId, proposal?.id ?? '', fixture.ownerToken), 201);

    const before = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
      200,
    );
    // Alex's agent tries the row Maya now holds.
    const agent = await agentToken(server, fixture.roomId, fixture.ownerToken, "Alex's Agent");
    const refused = await claim(server, fixture.roomId, card.id, 'itm_0001', agent.token);
    expect(refused.status).toBe(409);
    const error = refused.body as unknown as { code: string; message: string };
    expect(error.code).toBe('conflict');
    expect(error.message).toContain('already claimed by');

    const after = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
      200,
    );
    expect(after.revisions.length).toBe(before.revisions.length);
    expect(after.proposals.length).toBe(before.proposals.length);
  });
});

describe('task rows: self-serve skips the decision, a normal row does not', () => {
  it('applies a self-serve claim at once and still proposes a normal one', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await tasksCard(server, fixture.roomId, fixture.ownerToken, [
      { id: 'itm_0001', title: 'Write the migration', selfServe: true },
      { id: 'itm_0002', title: 'Wire the empty state' },
    ]);

    // The owner loosens one row; the revision records who did it.
    const loosened = expectStatus(
      await api<TaskRowOutcome>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/cards/${card.id}/tasks/itm_0001/self-serve`,
        { token: fixture.ownerToken, body: { selfServe: true } },
      ),
      201,
    );
    expect(loosened.status).toBe('applied');
    if (loosened.status === 'applied') {
      expect(loosened.revision.author.sponsorId).toBe(fixture.ownerSponsorId);
      expect(rowsOf(loosened.card)[0]?.selfServe).toBe(true);
    }

    // A member's claim on the self-serve row lands with no decision at all.
    const selfServed = await claim(server, fixture.roomId, card.id, 'itm_0001', fixture.memberToken);
    expect(selfServed.status).toBe(201);
    if (selfServed.body.status === 'applied') {
      expect(rowsOf(selfServed.body.card)[0]?.owner?.sponsorId).toBe(fixture.memberSponsorId);
    }

    // The normal row still asks, and nothing lands until the owner decides.
    const normal = await claim(server, fixture.roomId, card.id, 'itm_0002', fixture.memberToken);
    expect(normal.status).toBe(202);
    expect(normal.body.status).toBe('proposed');

    // A status move on the self-serve row is self-serve too.
    const moved = await status(server, fixture.roomId, card.id, 'itm_0001', fixture.memberToken, 'done');
    expect(moved.status).toBe(201);
    if (moved.body.status === 'applied') expect(rowsOf(moved.body.card)[0]?.status).toBe('done');
  });
});

describe('task rows: the human gate does not widen', () => {
  it('refuses an agent claiming for another sponsor, and an agent approving a row proposal', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await tasksCard(server, fixture.roomId, fixture.ownerToken);
    const agent = await agentToken(server, fixture.roomId, fixture.ownerToken, "Alex's Agent");

    // (d) an agent may not claim for a sponsor other than its own.
    const foreign = await claim(server, fixture.roomId, card.id, 'itm_0001', agent.token, {
      sponsorId: fixture.memberSponsorId,
    });
    expect(foreign.status).toBe(403);
    expect((foreign.body as unknown as { code: string }).code).toBe('forbidden');

    // A real proposal to decide, then the agent tries to be the approver.
    const claimed = await claim(server, fixture.roomId, card.id, 'itm_0001', fixture.memberToken);
    const proposal = claimed.body.status === 'proposed' ? claimed.body.proposal : null;
    const before = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
      200,
    );
    const refused = await land(server, fixture.roomId, proposal?.id ?? '', agent.token);
    expect(refused.status).toBe(403);
    expect((refused.body as unknown as { code: string }).code).toBe('forbidden');
    const after = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
      200,
    );
    expect(after.revisions.length).toBe(before.revisions.length);
    // The proposal is still open: an agent's refusal does not consume it.
    expect(after.proposals.find((candidate) => candidate.id === proposal?.id)?.status).toBe('open');
  });

  it('refuses a row operation on a card that is not a tasks card', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const brief = await createCard(server, fixture, {
      type: 'brief',
      title: 'A brief',
      bodyMarkdown: 'no rows here',
      goals: [],
      constraints: [],
      openQuestions: [],
    });
    const answer = await claim(server, fixture.roomId, brief.id, 'itm_0001', fixture.memberToken);
    expect(answer.status).toBe(400);
    expect((answer.body as unknown as { message: string }).message).toContain('only a tasks card has rows');
  });
});
