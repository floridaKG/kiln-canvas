import { DatabaseSync } from 'node:sqlite';
import {
  ErrorEnvelope,
  RoomId,
  ScopedToken,
  SponsorId,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authorize, requireRoleAllows, type Session } from '../src/auth.ts';
import type { AddedMemberResponse, CardHistoryResponse } from '../src/schemas.ts';
import {
  ALL_SCOPES,
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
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
   * The role is room state, not a token property: an observer token that somehow
   * carries a write scope is still refused, which is what makes the role
   * enforcement independent of how a token was minted.
   */
  it('refuses a write for an observer whose token carries the scope', () => {
    const sponsorId = SponsorId.parse(fixture.memberSponsorId);
    const roomId = RoomId.parse(fixture.roomId);
    const observerSession: Session = {
      token: ScopedToken.parse({
        tokenId: 'tok_0001',
        sponsorId,
        roomId,
        scopes: [...ALL_SCOPES],
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      actor: { kind: 'human', sponsorId },
      sponsor: {
        id: sponsorId,
        displayName: 'Dev',
        color: '#22aa66',
        badge: 'dev-1',
      },
    };

    // The token half of the gate passes: the scopes are all there, so what refuses
    // the write below is the role and nothing about the token.
    expect(() =>
      authorize(observerSession, 'object.write', { roomId, ownerSponsorId: sponsorId }),
    ).not.toThrow();

    expect(() =>
      requireRoleAllows(observerSession, 'object.write', 'observer'),
    ).toThrow(/role-read-only/);

    // The same session with a contributor role passes the gate, so the refusal is
    // the role and not something else about the token.
    expect(() =>
      requireRoleAllows(observerSession, 'object.write', 'member'),
    ).not.toThrow();
  });
});
