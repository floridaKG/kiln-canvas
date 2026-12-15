import { DatabaseSync } from 'node:sqlite';
import { ErrorEnvelope, type Revision, type RoomSnapshot } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InviteResponse, JoinedInviteResponse } from '../src/schemas.ts';
import {
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
  startServer,
  type ApiResponse,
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

async function invite(role: 'member' | 'observer', token = fixture.ownerToken): Promise<InviteResponse> {
  return expectStatus(
    await api<InviteResponse>(server, 'POST', `/rooms/${fixture.roomId}/invites`, {
      token,
      body: { role },
    }),
    201,
  );
}

function join<T = unknown>(code: string, displayName: string): Promise<ApiResponse<T>> {
  return api<T>(server, 'POST', `/invites/${code}/join`, { body: { displayName } });
}

function countRows(sql: string, ...params: string[]): number {
  const db = new DatabaseSync(server.databasePath, { readOnly: true });
  try {
    const row = db.prepare(sql).get(...params);
    return Number(Object.values(row ?? {})[0] ?? -1);
  } finally {
    db.close();
  }
}

/** Time travel for the expiry case, which is the one thing a test cannot wait for. */
function expireInvite(code: string): void {
  const db = new DatabaseSync(server.databasePath);
  try {
    db.prepare('UPDATE invites SET expires_at = ? WHERE code = ?').run(
      '2020-01-01T00:00:00.000Z',
      code,
    );
  } finally {
    db.close();
  }
}

async function headRevisionOf(objectId: string): Promise<Revision> {
  const history = expectStatus(
    await api<{ revisions: Revision[]; headRevisionId: string | null }>(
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

describe('invite links', () => {
  it('hands the joiner their own identity and the invite role, never the owner token', async () => {
    const code = await invite('observer');
    const response = await join<JoinedInviteResponse>(code.code, 'Dev Okafor');
    const joined = expectStatus<JoinedInviteResponse>(response, 201);

    expect(joined.sponsor.id).not.toBe(fixture.ownerSponsorId);
    expect(joined.sponsor.id).not.toBe(fixture.memberSponsorId);
    expect(joined.sponsor.badge).toBe('dev-okafor');
    expect(joined.membership.role).toBe('observer');
    expect(joined.membership.roomId).toBe(fixture.roomId);
    // The role decides the scopes: an observer joins read-only.
    expect(joined.scopedToken.scopes).toEqual(['room:read', 'object:read']);
    expect(joined.token).not.toBe(fixture.ownerToken);

    // Neither answer may carry the owner's token: the room names its owner, which is
    // public structure, but the secret that acts as the owner is never in an answer.
    for (const body of [code, joined]) {
      expect(JSON.stringify(body)).not.toContain(fixture.ownerToken);
    }

    // The joiner reads the room as themselves, and cannot write it.
    const snapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: joined.token }),
      200,
    );
    expect(snapshot.room.memberSponsorIds).toContain(joined.sponsor.id);

    const write = await api(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
      token: joined.token,
      body: { content: briefContent, x: 0, y: 0, width: 320, height: 240, zIndex: 1 },
    });
    expect(write.status).toBe(403);
    expect(asError(write.body).code).toBe('forbidden');
  });

  it('burns the code on first use and refuses a second join', async () => {
    const code = await invite('member');
    expectStatus(await join<JoinedInviteResponse>(code.code, 'Ana Ruiz'), 201);
    const sponsorsAfterFirst = countRows(
      'SELECT COUNT(*) FROM room_members WHERE room_id = ?',
      fixture.roomId,
    );

    const second = await join(code.code, 'Someone Else');
    expect(second.status).toBe(409);
    expect(asError(second.body).code).toBe('conflict');
    expect(asError(second.body).message).toContain('already used');

    // A refused second use writes nothing: no sponsor, no membership, no token.
    expect(
      countRows('SELECT COUNT(*) FROM room_members WHERE room_id = ?', fixture.roomId),
    ).toBe(sponsorsAfterFirst);
    expect(countRows('SELECT COUNT(*) FROM sponsors WHERE display_name = ?', 'Someone Else')).toBe(0);
  });

  it('lets exactly one of two concurrent joins win the code', async () => {
    const code = await invite('member');
    const membersBefore = countRows('SELECT COUNT(*) FROM room_members WHERE room_id = ?', fixture.roomId);
    const outcomes = await Promise.all([
      join<JoinedInviteResponse>(code.code, 'Ana Ruiz'),
      join<JoinedInviteResponse>(code.code, 'Ben Ito'),
    ]);
    const statuses = outcomes.map((outcome) => outcome.status).sort();
    expect(statuses).toEqual([201, 409]);
    // One sponsor, one membership: the loser wrote nothing.
    expect(
      countRows('SELECT COUNT(*) FROM room_members WHERE room_id = ?', fixture.roomId),
    ).toBe(membersBefore + 1);
    expect(countRows('SELECT COUNT(*) FROM sponsors WHERE display_name = ?', 'Ben Ito') +
      countRows('SELECT COUNT(*) FROM sponsors WHERE display_name = ?', 'Ana Ruiz')).toBe(1);
  });

  it("revokes a leaked code before anyone redeems it, and says why it cannot be used", async () => {
    const code = await invite('member');
    const revoked = expectStatus(
      await api<{ code: string; revokedAt: string }>(
        server,
        'DELETE',
        `/rooms/${fixture.roomId}/invites/${code.code}`,
        { token: fixture.ownerToken },
      ),
      200,
    );
    expect(revoked.code).toBe(code.code);

    const late = await join(code.code, 'Too Late');
    expect(late.status).toBe(409);
    expect(asError(late.body).message).toContain('revoked');
    expect(countRows('SELECT COUNT(*) FROM sponsors WHERE display_name = ?', 'Too Late')).toBe(0);

    // Only the owner may revoke, and revoking twice is not an error.
    const second = await invite('observer');
    expectStatus(
      await api(server, 'DELETE', `/rooms/${fixture.roomId}/invites/${second.code}`, {
        token: fixture.memberToken,
      }),
      403,
    );
    expectStatus(
      await api(server, 'DELETE', `/rooms/${fixture.roomId}/invites/${second.code}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
  });

  it('refuses an unknown code and an expired code by name', async () => {
    const unknown = await join('inv_does_not_exist', 'Nobody');
    expect(unknown.status).toBe(404);
    expect(asError(unknown.body).code).toBe('not-found');

    const expired = await invite('member');
    expireInvite(expired.code);
    const late = await join(expired.code, 'Too Late');
    expect(late.status).toBe(409);
    expect(asError(late.body).code).toBe('conflict');
    expect(asError(late.body).message).toContain('expired');
    expect(countRows('SELECT COUNT(*) FROM sponsors WHERE display_name = ?', 'Too Late')).toBe(0);
  });

  it('refuses an invite minted by anyone but the owner', async () => {
    const memberInvite = await api(server, 'POST', `/rooms/${fixture.roomId}/invites`, {
      token: fixture.memberToken,
      body: { role: 'member' },
    });
    expect(memberInvite.status).toBe(403);
    expect(asError(memberInvite.body).message).toContain('only the owner');

    const agentInvite = await api(server, 'POST', `/rooms/${fixture.roomId}/invites`, {
      token: fixture.agentToken,
      body: { role: 'member' },
    });
    expect(agentInvite.status).toBe(403);
  });

  it("refuses a joined member approving the owner's card", async () => {
    const code = await invite('member');
    const joined = expectStatus<JoinedInviteResponse>(await join<JoinedInviteResponse>(code.code, 'Ana Ruiz'), 201);
    expect(joined.scopedToken.scopes).toContain('revision:approve');

    const brief = await createCard(server, fixture, briefContent);
    const head = await headRevisionOf(brief.id);

    const approval = await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
      token: joined.token,
      body: {
        objectId: brief.id,
        revisionId: head.revisionId,
        baseRevisionId: head.revisionId,
        kind: 'approve',
        rationale: 'a joined member trying to promote the owner card',
      },
    });
    expect(approval.status).toBe(403);
    const error = asError(approval.body);
    expect(error.code).toBe('forbidden');
    expect(error.message).toContain('not-object-owner');

    // The owner still approves their own card.
    expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.ownerToken,
        body: {
          objectId: brief.id,
          revisionId: head.revisionId,
          baseRevisionId: head.revisionId,
          kind: 'approve',
          rationale: 'the owner promotes their own card',
        },
      }),
      201,
    );
  });
});
