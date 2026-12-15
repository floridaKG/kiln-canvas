import { DatabaseSync } from 'node:sqlite';
import { ErrorEnvelope, type Revision, type RoomSnapshot } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashTokenSecret } from '../src/auth.ts';
import type { AddedMemberResponse, CardHistoryResponse } from '../src/schemas.ts';
import {
  ALL_SCOPES,
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
  startServer,
  TestSocket,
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

/** The sponsor is a real member with the role the test asks for, added by the owner. */
async function addMember(
  role: 'member' | 'observer',
  displayName = role === 'observer' ? 'Dev' : 'Ana',
): Promise<AddedMemberResponse> {
  return expectStatus(
    await api<AddedMemberResponse>(server, 'POST', `/rooms/${fixture.roomId}/members`, {
      token: fixture.ownerToken,
      body: {
        displayName,
        color: role === 'observer' ? '#22aa66' : '#aa2266',
        badge: role === 'observer' ? 'dev-1' : 'ana-1',
        role,
      },
    }),
    201,
  );
}

async function headRevisionOf(objectId: string): Promise<Revision> {
  const history = expectStatus(
    await api<CardHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/cards/${objectId}/history`, {
      token: fixture.ownerToken,
    }),
    200,
  );
  const head = history.revisions.find((revision) => revision.revisionId === history.headRevisionId);
  if (head === undefined) throw new Error(`card ${objectId} has no head revision`);
  return head;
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

describe('role-scoped tokens', () => {
  it('gives an observer read scopes only and refuses it on every write route', async () => {
    const observer = await addMember('observer');
    expect(observer.scopedToken.scopes).toEqual(['room:read', 'object:read']);

    // Reads are what the role is for, so they still work.
    const snapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: observer.token }),
      200,
    );
    expect(snapshot.roomId).toBe(fixture.roomId);

    const brief = await createCard(server, fixture, briefContent);
    const head = await headRevisionOf(brief.id);
    const roomId = fixture.roomId;

    const attempts: readonly { readonly label: string; readonly method: 'POST' | 'PATCH'; readonly path: string; readonly body: unknown }[] = [
      {
        label: 'place a card',
        method: 'POST',
        path: `/rooms/${roomId}/cards`,
        body: { content: briefContent, x: 0, y: 0, width: 320, height: 240, zIndex: 1 },
      },
      {
        label: 'move a card',
        method: 'PATCH',
        path: `/rooms/${roomId}/cards/${brief.id}`,
        body: { x: 40 },
      },
      {
        label: 'land a revision',
        method: 'POST',
        path: `/rooms/${roomId}/cards/${brief.id}/revisions`,
        body: { payload: briefContent },
      },
      {
        label: 'propose a revision',
        method: 'POST',
        path: `/rooms/${roomId}/proposals`,
        body: {
          draft: { objectId: brief.id, baseRevisionId: head.revisionId, payload: briefContent },
          origin: { kind: 'direct' },
        },
      },
      {
        label: 'approve a revision',
        method: 'POST',
        path: `/rooms/${roomId}/decisions`,
        body: {
          objectId: brief.id,
          revisionId: head.revisionId,
          baseRevisionId: head.revisionId,
          kind: 'approve',
          rationale: 'observer should never reach this',
        },
      },
      {
        label: 'pin a comment',
        method: 'POST',
        path: `/rooms/${roomId}/comments`,
        body: {
          anchor: { objectId: brief.id, revisionId: head.revisionId, x: 1, y: 1 },
          body: 'observer should never reach this',
          parentCommentId: null,
        },
      },
    ];

    for (const attempt of attempts) {
      const response = await api(server, attempt.method, attempt.path, {
        token: observer.token,
        body: attempt.body,
      });
      expect(response.status, `${attempt.label} must be refused`).toBe(403);
      expect(asError(response.body).code, attempt.label).toBe('forbidden');
    }
  });

  it("refuses an observer's agent token asking for a write scope and writes no token", async () => {
    const observer = await addMember('observer');
    const tokensBefore = countRows('SELECT COUNT(*) FROM tokens WHERE sponsor_id = ?', observer.sponsor.id);
    expect(tokensBefore).toBe(1);

    for (const overreach of [['revision:propose'], ['object:write'], ['revision:approve'], ALL_SCOPES]) {
      const refused = await api(server, 'POST', `/rooms/${fixture.roomId}/tokens`, {
        token: observer.token,
        body: { agentLabel: "Dev's Agent", scopes: overreach },
      });
      expect(refused.status, `scopes ${overreach.join(',')} must be refused`).toBe(403);
      const error = asError(refused.body);
      expect(error.code).toBe('forbidden');
      expect(error.message).toContain('role-scope-ceiling');
      const firstWrite = overreach.find((scope) => scope !== 'room:read' && scope !== 'object:read');
      expect(error.message, overreach.join(',')).toContain(firstWrite ?? 'role-scope-ceiling');
    }

    expect(countRows('SELECT COUNT(*) FROM tokens WHERE sponsor_id = ?', observer.sponsor.id)).toBe(
      tokensBefore,
    );
    expect(
      countRows('SELECT COUNT(*) FROM agent_sessions WHERE sponsor_id = ?', observer.sponsor.id),
    ).toBe(0);

    // The read-only agent the role does allow is issued, and it still cannot write.
    const readAgent = expectStatus(
      await api<{ token: string }>(server, 'POST', `/rooms/${fixture.roomId}/tokens`, {
        token: observer.token,
        body: { agentLabel: "Dev's Agent", scopes: ['room:read', 'object:read'] },
      }),
      201,
    );
    const write = await api(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
      token: readAgent.token,
      body: { content: briefContent, x: 0, y: 0, width: 320, height: 240, zIndex: 1 },
    });
    expect(write.status).toBe(403);
    expect(asError(write.body).code).toBe('forbidden');
  });

  it("refuses a member landing a revision straight onto the owner's card", async () => {
    const member = await addMember('member');
    const brief = await createCard(server, fixture, briefContent);
    const head = await headRevisionOf(brief.id);

    const land = await api(server, 'POST', `/rooms/${fixture.roomId}/cards/${brief.id}/revisions`, {
      token: member.token,
      body: {
        payload: { ...briefContent, title: 'a member rewrote the owner card' },
        baseRevisionId: head.revisionId,
      },
    });
    expect(land.status).toBe(403);
    expect(asError(land.body).message).toContain('not-object-owner');
    // Nothing moved: the head is still the owner's revision.
    expect((await headRevisionOf(brief.id)).revisionId).toBe(head.revisionId);

    // The same member lands a revision on a card they own, so the write path is open
    // to an owner and closed to everyone else.
    const ownCard = expectStatus(
      await api<{ id: string }>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
        token: member.token,
        body: { content: briefContent, x: 40, y: 40, width: 320, height: 240, zIndex: 2 },
      }),
      201,
    );
    expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/cards/${ownCard.id}/revisions`, {
        token: member.token,
        body: { payload: { ...briefContent, title: 'my own card, moved on' } },
      }),
      201,
    );
  });

  it('keeps the owner and member write path', async () => {
    const member = await addMember('member');
    expect(member.scopedToken.scopes).toEqual([...ALL_SCOPES]);

    // A member contributes to another sponsor's card by proposing a revision.
    const brief = await createCard(server, fixture, briefContent);
    const head = await headRevisionOf(brief.id);
    const proposal = expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
        token: member.token,
        body: {
          draft: {
            objectId: brief.id,
            baseRevisionId: head.revisionId,
            payload: { ...briefContent, title: 'Onboarding brief, member draft' },
          },
          origin: { kind: 'direct' },
        },
      }),
      201,
    );
    expect((proposal as { author: { sponsorId: string } }).author.sponsorId).toBe(member.sponsor.id);

    // The owner still approves it.
    expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.ownerToken,
        body: {
          objectId: brief.id,
          revisionId: head.revisionId,
          baseRevisionId: head.revisionId,
          kind: 'approve',
          rationale: 'approved by the owner',
        },
      }),
      201,
    );

    // A member writes the cards it owns directly.
    const ownCard = expectStatus(
      await api<{ ownerSponsorId: string }>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
        token: member.token,
        body: {
          content: briefContent,
          x: 40,
          y: 40,
          width: 320,
          height: 240,
          zIndex: 2,
        },
      }),
      201,
    );
    expect(ownCard.ownerSponsorId).toBe(member.sponsor.id);
  });
});

describe('the capability gate', () => {
  /**
   * The role is room state, not a token property. A token row that carries every scope
   * for an observer sponsor is exactly what a minting bug would leave behind, so it is
   * written here and driven through the real route: the gate must refuse it anyway.
   */
  it('refuses a write for an observer whose token carries the scope', async () => {
    const observer = await addMember('observer');
    const secret = 'observer-token-that-should-never-write';
    const db = new DatabaseSync(server.databasePath);
    try {
      db.prepare(
        `INSERT INTO tokens (token_hash, token_id, sponsor_id, room_id, scopes_json, actor_kind,
                             agent_session_id, issued_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'human', NULL, ?, ?)`,
      ).run(
        hashTokenSecret(secret),
        'tok_0000000000000001',
        observer.sponsor.id,
        fixture.roomId,
        JSON.stringify(ALL_SCOPES),
        new Date().toISOString(),
        new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      );
    } finally {
      db.close();
    }

    const brief = await createCard(server, fixture, briefContent);
    const head = await headRevisionOf(brief.id);
    // The token itself is fine: it reads, and the token half of the gate passes for a
    // proposal (which is not owner-scoped), so only the role can refuse it.
    expectStatus(
      await api(server, 'GET', `/rooms/${fixture.roomId}`, { token: secret }),
      200,
    );
    const write = await api(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
      token: secret,
      body: {
        draft: { objectId: brief.id, baseRevisionId: head.revisionId, payload: briefContent },
        origin: { kind: 'direct' },
      },
    });
    expect(write.status).toBe(403);
    expect(asError(write.body).message).toContain('role-read-only');
  });

  it('refuses an observer write intent on the socket as well as over REST', async () => {
    const observer = await addMember('observer');
    const brief = await createCard(server, fixture, briefContent);
    const socket = await TestSocket.open(server, fixture.roomId, observer.token);
    await socket.next('server.snapshot');

    socket.send({ type: 'client.moveCard', objectId: brief.id, x: 900, y: 900, zIndex: 9 });
    const event = await socket.next('server.error');
    expect(asError(event.error).status).toBe(403);
    expect(asError(event.error).code).toBe('forbidden');

    // The card did not move.
    const snapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    const card = snapshot.cards.find((entry) => entry.id === brief.id);
    expect(card?.x).toBe(120);
    await socket.close();
  });
});
