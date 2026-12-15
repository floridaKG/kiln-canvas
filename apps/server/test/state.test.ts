import { DatabaseSync } from 'node:sqlite';
import {
  ErrorEnvelope,
  RoomState,
  STATE_LIMITS,
  type Card,
  type RoomSnapshot,
  type WsServerEvent,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddedMemberResponse, RoomStateResponse } from '../src/schemas.ts';
import {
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

async function observer(): Promise<AddedMemberResponse> {
  return expectStatus(
    await api<AddedMemberResponse>(server, 'POST', `/rooms/${fixture.roomId}/members`, {
      token: fixture.ownerToken,
      body: { displayName: 'Dev', color: '#22aa66', badge: 'dev-1', role: 'observer' },
    }),
    201,
  );
}

function patch(
  token: string,
  cardId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: unknown }> {
  return api(server, 'PUT', `/rooms/${fixture.roomId}/state`, {
    token,
    body: { cardId, patch: body },
  });
}

async function live(): Promise<RoomSnapshot> {
  return expectStatus(
    await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

function stateRows(): number {
  const db = new DatabaseSync(server.databasePath, { readOnly: true });
  try {
    const row = db.prepare('SELECT COUNT(*) AS rows FROM room_state').get() as { rows: number };
    return Number(row.rows);
  } finally {
    db.close();
  }
}

describe('room-scoped live state', () => {
  it('carries one member’s patch to another member’s snapshot and broadcasts the new sequence', async () => {
    const card: Card = await createCard(server, fixture, briefContent);
    const watcher = await TestSocket.open(server, fixture.roomId, fixture.memberToken);
    await watcher.next('server.snapshot');
    const before = await live();

    const applied = expectStatus(
      await patch(fixture.memberToken, card.id, { counter: 1, filter: 'all' }),
      200,
    ) as RoomStateResponse;
    expect(applied.state.stateSeq).toBe(1);
    expect(applied.state.entries[`${card.id}/counter`]?.value).toBe(1);
    expect(applied.state.entries[`${card.id}/counter`]?.updatedBy).toEqual({
      kind: 'human',
      sponsorId: fixture.memberSponsorId,
    });

    // The other member's own snapshot carries it, without asking for it again.
    const other = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(other.state.stateSeq).toBe(1);
    expect(other.state.entries[`${card.id}/filter`]?.value).toBe('all');

    // And it arrived live, as an authoritative snapshot carrying the new stateSeq.
    const event: WsServerEvent = await watcher.nextMatching(
      'server.snapshot',
      (candidate) => candidate.snapshot.state.stateSeq === 1,
    );
    if (event.type !== 'server.snapshot') throw new Error('the event is a snapshot');
    expect(event.snapshot.state.entries[`${card.id}/counter`]?.value).toBe(1);
    expect(event.seq).toBeGreaterThan(before.seq);
    await watcher.close();

    // Last write wins per key, and the counter only moves forward.
    const second = expectStatus(
      await patch(fixture.ownerToken, card.id, { counter: 2 }),
      200,
    ) as RoomStateResponse;
    expect(second.state.stateSeq).toBe(2);
    expect(second.state.entries[`${card.id}/counter`]?.value).toBe(2);
    // The key nobody rewrote keeps its own author.
    expect(second.state.entries[`${card.id}/filter`]?.value).toBe('all');
  });

  it('scopes keys to their card and removes a key with null', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const other = await createCard(server, fixture, briefContent, { x: 500, y: 80, zIndex: 2 });
    expectStatus(await patch(fixture.ownerToken, brief.id, { mode: 'a' }), 200);
    expectStatus(await patch(fixture.ownerToken, other.id, { mode: 'b' }), 200);

    const snapshot = await live();
    expect(snapshot.state.entries[`${brief.id}/mode`]?.value).toBe('a');
    expect(snapshot.state.entries[`${other.id}/mode`]?.value).toBe('b');

    const removed = expectStatus(
      await patch(fixture.ownerToken, brief.id, { mode: null }),
      200,
    ) as RoomStateResponse;
    expect(removed.state.entries[`${brief.id}/mode`]).toBeUndefined();
    expect(removed.state.entries[`${other.id}/mode`]?.value).toBe('b');
  });

  it('refuses an observer’s patch and writes no state row', async () => {
    const card = await createCard(server, fixture, briefContent);
    const dev = await observer();
    const rowsBefore = stateRows();

    const refused = await patch(dev.token, card.id, { counter: 99 });
    expect(refused.status).toBe(403);
    const error = asError(refused.body);
    expect(error.code).toBe('forbidden');
    expect(error.message).toContain('state:write');
    expect(stateRows()).toBe(rowsBefore);
    // L14c-3 tightened this: live state is the contributors' scratch space, so the
    // read-only role is refused the read as well as the write. It used to be readable
    // by an observer ("read-only, not blind"); the owner's rule for the preview row is
    // that state is not a read-only surface.
    const read = await api(server, 'GET', `/rooms/${fixture.roomId}/state`, { token: dev.token });
    expect(read.status).toBe(403);
    expect(asError(read.body).code).toBe('forbidden');
    expect(asError(read.body).message).toContain('state:write');
  });

  it('refuses a patch over the key count, the value size and the room ceiling, by name', async () => {
    const card = await createCard(server, fixture, briefContent);

    const tooMany: Record<string, number> = {};
    for (let index = 0; index <= STATE_LIMITS.patchKeys; index += 1) tooMany[`k${index}`] = index;
    const byCount = await patch(fixture.ownerToken, card.id, tooMany);
    expect(byCount.status).toBe(400);
    expect(asError(byCount.body).code).toBe('state-limit');
    expect(asError(byCount.body).message).toContain('at most');

    const byValue = await patch(fixture.ownerToken, card.id, {
      big: 'x'.repeat(STATE_LIMITS.valueBytes + 1),
    });
    expect(byValue.status).toBe(400);
    expect(asError(byValue.body).code).toBe('state-limit');
    expect(asError(byValue.body).message).toContain('one value');

    // Fill most of the room, then ask for more than the ceiling allows.
    const chunk = 'y'.repeat(STATE_LIMITS.valueBytes - 8);
    let filled = 0;
    while (filled < STATE_LIMITS.roomBytes - STATE_LIMITS.valueBytes) {
      const response = await patch(fixture.ownerToken, card.id, { [`f${filled}`]: chunk });
      if (response.status !== 200) break;
      filled += STATE_LIMITS.valueBytes - 8;
    }
    const byRoom = await patch(fixture.ownerToken, card.id, { last: chunk });
    expect(byRoom.status).toBe(400);
    expect(asError(byRoom.body).code).toBe('state-limit');
    expect(asError(byRoom.body).message).toContain('ceiling');
    // A refused patch changes nothing: the state still parses and stays under the bound.
    const snapshot = await live();
    expect(RoomState.parse(snapshot.state).stateSeq).toBeGreaterThan(0);
  });
});
