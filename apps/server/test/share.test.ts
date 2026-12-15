import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { RoomSnapshot } from '@kiln/protocol';
import type {
  CardPreviewResponse,
  ShareGrantResponse,
  ShareRevocationResponse,
} from '../src/schemas.ts';
import { api, bootstrapRoom, createCard, expectStatus, startServer, type TestServer } from './helpers.ts';

/**
 * L14c-3: a preview link that is safe to share. One token, one card, one act of
 * writing (a pin comment), revocable and expiring, and refused for everything else by
 * the protocol's own capability rule rather than by a route that remembers to check.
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

function prototypeContent(title: string) {
  return {
    type: 'prototype',
    title,
    source: { html: `<main id="app"><h1>${title}</h1></main>`, css: 'body { margin: 0; }', js: '' },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
    ],
  };
}

async function share(
  server: TestServer,
  roomId: string,
  objectId: string,
  token: string,
  body: unknown = { displayName: 'Acme client' },
): Promise<ShareGrantResponse> {
  return expectStatus(
    await api<ShareGrantResponse>(server, 'POST', `/rooms/${roomId}/cards/${objectId}/share`, {
      token,
      body,
    }),
    201,
  );
}

function pinBody(objectId: string, text: string) {
  return {
    anchor: { x: 24, y: 48, objectId, revisionId: null },
    body: text,
    parentCommentId: null,
  };
}

describe('share: one card, read and comment, and nothing else', () => {
  it('reads that card’s head revision and comments, and refuses every other surface', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const other = await createCard(server, fixture, prototypeContent('Other mock'), {
      x: 500,
      y: 80,
      zIndex: 2,
    });

    const granted = await share(server, fixture.roomId, card.id, fixture.ownerToken);
    expect(granted.token.length).toBeGreaterThan(20);
    expect(granted.share.displayName).toBe('Acme client');
    expect(granted.share.objectId).toBe(card.id);
    expect(granted.scopedToken.share?.objectId).toBe(card.id);
    // The token's own shape is the limit, so it carries no more than these two.
    expect([...granted.scopedToken.scopes].sort()).toEqual(['comment:pin', 'object:read']);

    // The preview reads the card, its head revision and its comments.
    const preview = expectStatus(
      await api<CardPreviewResponse>(
        server,
        'GET',
        `/rooms/${fixture.roomId}/cards/${card.id}/preview`,
        { token: granted.token },
      ),
      200,
    );
    expect(preview.card.id).toBe(card.id);
    expect(preview.revision.objectId).toBe(card.id);
    expect(preview.revision.seq).toBe(1);
    expect(preview.comments).toEqual([]);
    // The guest is not a member, so no room-level thing is in the answer.
    expect(JSON.stringify(preview)).not.toContain('Other mock');

    // Every other read is refused, and each refusal is the protocol's own reason.
    const refused: readonly { readonly path: string; readonly what: string }[] = [
      { path: `/rooms/${fixture.roomId}/cards/${other.id}/preview`, what: 'another card' },
      { path: `/rooms/${fixture.roomId}/cards/${card.id}/history`, what: 'the history' },
      { path: `/rooms/${fixture.roomId}/export`, what: 'the export' },
      { path: `/rooms/${fixture.roomId}/state`, what: 'room state' },
      { path: `/rooms/${fixture.roomId}`, what: 'the room snapshot' },
      { path: `/rooms/${fixture.roomId}/replay?seq=1`, what: 'the replay' },
    ];
    for (const { path, what } of refused) {
      const answer = await api<{ code: string; message: string }>(server, 'GET', path, {
        token: granted.token,
      });
      expect(answer.status, `${what} should be refused`).toBe(403);
      expect(answer.body.code).toBe('forbidden');
      expect(answer.body.message).toContain('missing-scope');
    }
  });

  it('refuses a share token that names another room', async () => {
    const server = await newServer();
    const roomA = await bootstrapRoom(server, 'Room A');
    const roomB = await bootstrapRoom(server, 'Room B');
    const cardA = await createCard(server, roomA, prototypeContent('A mock'));
    const granted = await share(server, roomA.roomId, cardA.id, roomA.ownerToken);

    // Same card id, different room in the path: the token's room binding refuses it.
    const answer = await api<{ code: string; message: string }>(
      server,
      'GET',
      `/rooms/${roomB.roomId}/cards/${cardA.id}/preview`,
      { token: granted.token },
    );
    expect(answer.status).toBe(404);
    expect(answer.body.code).toBe('not-found');
  });
});

describe('share: a guest can pin a comment, and the author sees it', () => {
  it('lands the pin on that card under the guest’s display name', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const granted = await share(server, fixture.roomId, card.id, fixture.ownerToken, {
      displayName: 'Acme client',
    });

    const pinned = expectStatus(
      await api<{ id: string; author: { kind: string; sponsorId: string } }>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/comments`,
        { token: granted.token, body: pinBody(card.id, 'The pay button is below the fold on mobile.') },
      ),
      201,
    );
    expect(pinned.author.kind).toBe('human');
    expect(pinned.author.sponsorId).toBe(granted.share.sponsorId);

    // The card's author opens the preview and sees the pin, with the guest's name.
    const preview = expectStatus(
      await api<CardPreviewResponse>(
        server,
        'GET',
        `/rooms/${fixture.roomId}/cards/${card.id}/preview`,
        { token: fixture.ownerToken },
      ),
      200,
    );
    expect(preview.comments.length).toBe(1);
    expect(preview.comments[0]?.body).toContain('below the fold');
    // The page names its authors, so the pin reads as the client who left it.
    const guest = preview.authors.find((sponsor) => sponsor.id === granted.share.sponsorId);
    expect(guest?.displayName).toBe('Acme client');
    // The guest is a sponsor, never a member: the room's presence is unchanged.
    const snapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(snapshot.sponsors.some((sponsor) => sponsor.id === granted.share.sponsorId)).toBe(false);

    // A pin on a different card is refused, and writes nothing.
    const other = await createCard(server, fixture, prototypeContent('Other mock'), {
      x: 500,
      y: 80,
      zIndex: 2,
    });
    const wrongCard = await api<{ code: string; message: string }>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/comments`,
      { token: granted.token, body: pinBody(other.id, 'sneaky') },
    );
    expect(wrongCard.status).toBe(403);
    expect(wrongCard.body.message).toContain('missing-scope');
    const after = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(after.comments.length).toBe(1);
  });
});

describe('share: revocable and expiring', () => {
  it('makes the next call 401 once revoked', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const granted = await share(server, fixture.roomId, card.id, fixture.ownerToken);

    const revoked = expectStatus(
      await api<ShareRevocationResponse>(
        server,
        'DELETE',
        `/rooms/${fixture.roomId}/cards/${card.id}/share/${granted.share.sponsorId === '' ? '' : granted.scopedToken.tokenId}`,
        { token: fixture.ownerToken },
      ),
      200,
    );
    expect(revoked.tokenId).toBe(granted.scopedToken.tokenId);
    expect(revoked.objectId).toBe(card.id);

    const next = await api<{ code: string }>(
      server,
      'GET',
      `/rooms/${fixture.roomId}/cards/${card.id}/preview`,
      { token: granted.token },
    );
    expect(next.status).toBe(401);
    expect(next.body.code).toBe('unauthorized');

    // Revoking again names the missing link rather than pretending it worked.
    const again = await api<{ code: string }>(
      server,
      'DELETE',
      `/rooms/${fixture.roomId}/cards/${card.id}/share/${granted.scopedToken.tokenId}`,
      { token: fixture.ownerToken },
    );
    expect(again.status).toBe(404);
  });

  it('expires on its own, so a link in an email is not a permanent grant', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const granted = await share(server, fixture.roomId, card.id, fixture.ownerToken);

    // The default lifetime is a week, not forever.
    const lifetimeMs =
      Date.parse(granted.share.expiresAt) - Date.parse(granted.scopedToken.issuedAt);
    expect(Math.round(lifetimeMs / 86_400_000)).toBe(7);

    // Force the clock past the expiry: the token is still stored, and still refused.
    const db = new DatabaseSync(server.databasePath);
    db.prepare('UPDATE tokens SET expires_at = ? WHERE token_id = ?').run(
      '2020-01-01T00:00:00.000Z',
      granted.scopedToken.tokenId,
    );
    db.close();

    const expired = await api<{ code: string; message: string }>(
      server,
      'GET',
      `/rooms/${fixture.roomId}/cards/${card.id}/preview`,
      { token: granted.token },
    );
    expect(expired.status).toBe(401);
    expect(expired.body.code).toBe('unauthorized');
    expect(expired.body.message).toContain('expired');
  });
});

describe('share: a share token or an observer can never promote anything', () => {
  it('refuses approval, a proposal and a revision write through a share token, writing no row', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const granted = await share(server, fixture.roomId, card.id, fixture.ownerToken);
    const before = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );

    const attempts: readonly { readonly what: string; readonly path: string; readonly body: unknown }[] = [
      {
        what: 'approve',
        path: `/rooms/${fixture.roomId}/decisions`,
        body: {
          kind: 'approve',
          objectId: card.id,
          revisionId: before.revisions[0]?.revisionId ?? 'rev_0000000000000000',
          baseRevisionId: before.revisions[0]?.revisionId ?? 'rev_0000000000000000',
          rationale: 'a guest should never be able to do this',
        },
      },
      {
        what: 'propose',
        path: `/rooms/${fixture.roomId}/proposals`,
        body: {
          draft: {
            objectId: card.id,
            baseRevisionId: before.revisions[0]?.revisionId ?? 'rev_0000000000000000',
            payload: prototypeContent('Guest rewrite'),
          },
          origin: { kind: 'direct' },
        },
      },
      {
        what: 'write a revision',
        path: `/rooms/${fixture.roomId}/cards/${card.id}/revisions`,
        body: { payload: prototypeContent('Guest rewrite'), baseRevisionId: before.revisions[0]?.revisionId },
      },
      {
        what: 'read state',
        path: `/rooms/${fixture.roomId}/state`,
        body: undefined,
      },
      {
        what: 'write state',
        path: `/rooms/${fixture.roomId}/state`,
        body: { cardId: card.id, patch: { tab: 'billing' } },
      },
    ];

    for (const attempt of attempts) {
      const method = attempt.what === 'read state' ? 'GET' : attempt.what === 'write state' ? 'PUT' : 'POST';
      const answer = await api<{ code: string; message: string }>(server, method, attempt.path, {
        token: granted.token,
        ...(attempt.body === undefined ? {} : { body: attempt.body }),
      });
      expect(answer.status, `${attempt.what} should be refused`).toBe(403);
      expect(answer.body.code).toBe('forbidden');
    }

    const after = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(after.proposals.length).toBe(before.proposals.length);
    expect(after.decisions.length).toBe(before.decisions.length);
    expect(after.revisions.length).toBe(before.revisions.length);
    expect(after.cards.length).toBe(before.cards.length);
  });

  it('refuses an observer the same acts, and refuses to mint a link for someone else’s card', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const card = await createCard(server, fixture, prototypeContent('Owner mock'));
    // The helper always authenticates as the owner, so a card the member owns is
    // created with the member's own token.
    const memberCard = expectStatus(
      await api<{ id: string }>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
        token: fixture.memberToken,
        body: {
          content: prototypeContent('Member mock'),
          x: 500,
          y: 80,
          width: 320,
          height: 240,
          zIndex: 2,
        },
      }),
      201,
    );

    // An observer: the read-only role, joined through a real invite.
    const invite = expectStatus(
      await api<{ code: string }>(server, 'POST', `/rooms/${fixture.roomId}/invites`, {
        token: fixture.ownerToken,
        body: { role: 'observer' },
      }),
      201,
    );
    const joined = expectStatus(
      await api<{ token: string }>(server, 'POST', `/invites/${invite.code}/join`, {
        body: { displayName: 'Sam Observer' },
      }),
      201,
    );
    const observerApproval = await api<{ code: string }>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/decisions`,
      {
        token: joined.token,
        body: {
          kind: 'approve',
          objectId: card.id,
          revisionId: 'rev_0000000000000000',
          baseRevisionId: 'rev_0000000000000000',
          rationale: 'an observer should never be able to do this',
        },
      },
    );
    expect(observerApprovalCode(observerApproval)).toBe('forbidden');
    const observerProposal = await api<{ code: string }>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/proposals`,
      {
        token: joined.token,
        body: {
          draft: {
            objectId: card.id,
            baseRevisionId: 'rev_0000000000000000',
            payload: prototypeContent('Observer rewrite'),
          },
          origin: { kind: 'direct' },
        },
      },
    );
    expect(observerProposal.status).toBe(403);
    const observerState = await api<{ code: string }>(server, 'GET', `/rooms/${fixture.roomId}/state`, {
      token: joined.token,
    });
    expect(observerState.status).toBe(403);

    // The member cannot mint a link for a card that is not theirs and that they did
    // not author: sharing is the owner's or the author's act.
    const refused = await api<{ code: string }>(
      server,
      'POST',
      `/rooms/${fixture.roomId}/cards/${card.id}/share`,
      { token: fixture.memberToken, body: {} },
    );
    expect(refused.status).toBe(403);

    // The member may share the card they own.
    const own = await share(server, fixture.roomId, memberCard.id, fixture.memberToken, {});
    expect(own.share.displayName).toBe('Preview guest');
  });
});

/** Small helper so the approval assertion reads the same way as the others. */
function observerApprovalCode(answer: { status: number; body: { code: string } }): string {
  expect(answer.status).toBe(403);
  return answer.body.code;
}
