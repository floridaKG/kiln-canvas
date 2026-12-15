import { ErrorEnvelope, type RoomSnapshot } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  api,
  bootstrapRoom,
  briefContent,
  createCard,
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

function asError(body: unknown): ErrorEnvelope {
  return ErrorEnvelope.parse(body);
}

async function live(): Promise<RoomSnapshot> {
  return expectStatus(
    await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

async function replay(seq: number, token = fixture.ownerToken): Promise<RoomSnapshot> {
  return expectStatus(
    await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}/replay?seq=${seq}`, { token }),
    200,
  );
}

/**
 * `stale[].detectedAt` is the moment the read happened, so it differs between two
 * reads of the same state by design. Every other field must match exactly, which is
 * what the comparison below asserts.
 */
function withoutDetectionTimes(snapshot: RoomSnapshot): unknown {
  return {
    ...snapshot,
    stale: snapshot.stale.map((record) => ({ ...record, detectedAt: 'normalized' })),
  };
}

describe('replay over the immutable log', () => {
  it('replays the current head as the live snapshot', async () => {
    await createCard(server, fixture, briefContent);
    await createCard(server, fixture, prototypeContent, { x: 500, y: 80, zIndex: 2 });
    const head = (await live()).seq;
    expect(head).toBeGreaterThan(0);

    const replayed = await replay(head);
    expect(replayed.seq).toBe(head);
    expect(withoutDetectionTimes(replayed)).toEqual(withoutDetectionTimes(await live()));
  });

  it('replays an earlier sequence as the room was then', async () => {
    const first = await createCard(server, fixture, briefContent);
    const boundary = (await live()).seq;
    const second = await createCard(server, fixture, prototypeContent, {
      x: 500,
      y: 80,
      zIndex: 2,
    });
    expect((await live()).seq).toBeGreaterThan(boundary);

    const then = await replay(boundary);
    expect(then.seq).toBe(boundary);
    expect(then.cards.map((card) => card.id)).toEqual([first.id]);
    expect(then.cards.some((card) => card.id === second.id)).toBe(false);
    // One card, one revision, and the content it had at that point.
    expect(then.revisions).toHaveLength(1);
    expect(then.revisions[0]?.objectId).toBe(first.id);

    // Replaying the head again brings the second card back.
    const head = await replay((await live()).seq);
    expect(head.cards.map((card) => card.id).sort()).toEqual([first.id, second.id].sort());
  });

  it('replays the card content of the revision that was head then', async () => {
    const card = await createCard(server, fixture, briefContent);
    const boundary = (await live()).seq;
    expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/cards/${card.id}/revisions`, {
        token: fixture.ownerToken,
        body: { payload: { ...briefContent, title: 'Moved on after the boundary' } },
      }),
      201,
    );

    const then = await replay(boundary);
    const replayed = then.cards[0];
    if (replayed === undefined || replayed.type !== 'brief') {
      throw new Error('the card should replay as a brief');
    }
    expect(replayed.title).toBe(briefContent.title);
    expect(then.revisions).toHaveLength(1);

    const now = await replay((await live()).seq);
    const current = now.cards[0];
    if (current === undefined || current.type !== 'brief') {
      throw new Error('the card should still be a brief');
    }
    expect(current.title).toBe('Moved on after the boundary');
    expect(now.revisions).toHaveLength(2);
  });

  it('replays an empty room at sequence zero', async () => {
    await createCard(server, fixture, briefContent);
    const empty = await replay(0);
    expect(empty.seq).toBe(0);
    expect(empty.cards).toEqual([]);
    expect(empty.revisions).toEqual([]);
  });

  it('refuses a sequence beyond the head, and another room', async () => {
    await createCard(server, fixture, briefContent);
    const head = (await live()).seq;

    const beyond = await api(server, 'GET', `/rooms/${fixture.roomId}/replay?seq=${head + 5}`, {
      token: fixture.ownerToken,
    });
    expect(beyond.status).toBe(400);
    expect(asError(beyond.body).code).toBe('invalid');
    expect(asError(beyond.body).message).toContain('beyond the room head');

    const malformed = await api(server, 'GET', `/rooms/${fixture.roomId}/replay?seq=not-a-number`, {
      token: fixture.ownerToken,
    });
    expect(malformed.status).toBe(400);

    const other = expectStatus(
      await api<{ room: { id: string }; token: string }>(server, 'POST', '/rooms', {
        body: { name: 'Another room', owner: { displayName: 'Maya', color: '#ff6633', badge: 'maya-1' } },
      }),
      201,
    );
    const foreign = await api(server, 'GET', `/rooms/${fixture.roomId}/replay?seq=1`, {
      token: other.token,
    });
    expect(foreign.status).toBe(403);
    expect(asError(foreign.body).code).toBe('forbidden');
  });
});
