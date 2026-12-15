import { ErrorEnvelope, RoomSnapshot, type Card } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKilnServer } from '../src/index.ts';
import type { RoomHistoryResponse } from '../src/schemas.ts';
import {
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

describe('room lifecycle', () => {
  it('creates a room with an owner token and serves the authoritative snapshot', async () => {
    const room = await snapshot();
    expect(room.roomId).toBe(fixture.roomId);
    expect(room.room.memberSponsorIds).toHaveLength(2);
    expect(room.sponsors.map((sponsor) => sponsor.displayName)).toEqual(['Alex', 'Maya']);
    expect(room.cards).toEqual([]);
    expect(room.seq).toBeGreaterThanOrEqual(0);
  });
});

describe('authentication and authorization', () => {
  it('rejects an unknown bearer token with 401', async () => {
    const response = await api(server, 'GET', `/rooms/${fixture.roomId}`, {
      token: 'not-a-real-token',
    });
    const error = asError(response.body);
    expect(response.status).toBe(401);
    expect(error.type === 'error' && error.code).toBe('unauthorized');
  });

  it('rejects a token minted for another room with 403', async () => {
    const other = await bootstrapRoom(server, 'Another room');
    const response = await api(server, 'GET', `/rooms/${fixture.roomId}`, {
      token: other.ownerToken,
    });
    const error = asError(response.body);
    expect(response.status).toBe(403);
    expect(error.type === 'error' && error.message).toContain('room-mismatch');
  });

  it('refuses a card move from a sponsor who does not own the card', async () => {
    const card = await createCard(server, fixture, briefContent);
    const response = await api(server, 'PATCH', `/rooms/${fixture.roomId}/cards/${card.id}`, {
      token: fixture.memberToken,
      body: { x: 10, y: 10 },
    });
    const error = asError(response.body);
    expect(response.status).toBe(403);
    expect(error.type === 'error' && error.message).toContain('not-object-owner');
  });
});

describe('request validation', () => {
  it('rejects a schema-invalid body with 400 and the zod issue', async () => {
    const response = await api(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
      token: fixture.ownerToken,
      body: { content: briefContent, x: 'left', y: 0, width: 320, height: 240, zIndex: 1 },
    });
    const error = asError(response.body);
    expect(response.status).toBe(400);
    expect(error.type === 'error' && error.code).toBe('invalid');
    expect(error.type === 'error' && error.message).toContain('x');
  });

  it('rejects a body that tries to claim an author or a sequence', async () => {
    const withAuthor = await api(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
      token: fixture.ownerToken,
      body: {
        content: briefContent,
        x: 1,
        y: 1,
        width: 320,
        height: 240,
        zIndex: 1,
        author: { kind: 'human', sponsorId: fixture.ownerSponsorId },
      },
    });
    expect(withAuthor.status).toBe(400);
    expect(asError(withAuthor.body).type === 'error' && JSON.stringify(withAuthor.body)).toContain(
      'author',
    );

    const card = await createCard(server, fixture, briefContent);
    const withSeq = await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
      token: fixture.ownerToken,
      body: {
        objectId: card.id,
        revisionId: 'rev_00000001',
        baseRevisionId: 'rev_00000001',
        kind: 'approve',
        rationale: 'looks good',
        seq: 12,
      },
    });
    expect(withSeq.status).toBe(400);
    expect(asError(withSeq.body).type === 'error' && JSON.stringify(withSeq.body)).toContain('seq');
  });
});

describe('card lifecycle', () => {
  it('creates a card with a server-assigned id, owner and revision 1', async () => {
    const card = await createCard(server, fixture, briefContent);
    expect(card.id).toMatch(/^obj_[0-9a-z]+$/);
    expect(card.ownerSponsorId).toBe(fixture.ownerSponsorId);
    expect(card.createdAt).toBe(card.updatedAt);

    const revisions = (await history()).revisions;
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.seq).toBe(1);
    expect(revisions[0]?.parentRevisionId).toBeNull();
    expect(revisions[0]?.objectId).toBe(card.id);
    expect(revisions[0]?.author).toEqual({ kind: 'human', sponsorId: fixture.ownerSponsorId });
  });

  it('moves a card for its owner and reflects the move in the snapshot', async () => {
    const card = await createCard(server, fixture, briefContent);
    const moved = expectStatus(
      await api<Card>(server, 'PATCH', `/rooms/${fixture.roomId}/cards/${card.id}`, {
        token: fixture.ownerToken,
        body: { x: 400, y: 300, zIndex: 7 },
      }),
      200,
    );
    expect(moved.x).toBe(400);
    expect(moved.zIndex).toBe(7);
    const room = await snapshot();
    expect(room.cards[0]?.x).toBe(400);
  });

  it('keeps the room sequence monotonic across writes', async () => {
    const before = (await snapshot()).seq;
    const card = await createCard(server, fixture, briefContent);
    const afterCreate = (await snapshot()).seq;
    await api(server, 'PATCH', `/rooms/${fixture.roomId}/cards/${card.id}`, {
      token: fixture.ownerToken,
      body: { x: 42, y: 42 },
    });
    const afterMove = (await snapshot()).seq;
    expect(afterCreate).toBeGreaterThan(before);
    expect(afterMove).toBeGreaterThan(afterCreate);
  });
});

describe('persistence', () => {
  it('reopens the same database, recreates the schema idempotently and serves the room', async () => {
    const card = await createCard(server, fixture, briefContent);
    const reopened = createKilnServer({ databasePath: server.databasePath });
    const bound = await reopened.listen(0);
    try {
      const response = await fetch(`${bound.url}/rooms/${fixture.roomId}`, {
        headers: { authorization: `Bearer ${fixture.ownerToken}` },
      });
      expect(response.status).toBe(200);
      const room = RoomSnapshot.parse(await response.json());
      expect(room.cards.map((entry) => entry.id)).toEqual([card.id]);
      expect(room.revisions).toHaveLength(1);
    } finally {
      await reopened.close();
    }
  });
});
