import { describe, expect, it } from 'vitest';
import { openRoom, redeemInvite } from './bootstrap';
import { readStoredSession, SESSION_KEY, writeStoredSession } from './session';
import type { FetchLike, KeyValueStorage } from './http';

const ROOM = 'room_kiln01';

interface Recorded {
  url: string;
  method: string;
  body: unknown;
  authorization: string | null;
}

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & {
  raw(): Record<string, string>;
} {
  const values: Record<string, string> = { ...initial };
  return {
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value;
    },
    raw: () => values,
  };
}

const roomPayload = (members: string[]) => ({
  id: ROOM,
  name: 'Onboarding redesign',
  ownerSponsorId: 'spn_alex01',
  memberSponsorIds: members,
  privacyMode: 'shared',
  settings: { gridSize: 16, snapToGrid: false, maxCards: 50 },
  createdAt: '2026-12-15T00:00:00.000Z',
});

const cardPayload = (index: number) => ({
  id: `obj_card0${index}`,
  roomId: ROOM,
  type: 'brief',
  title: `Card ${index}`,
  bodyMarkdown: '# hi',
  goals: [],
  constraints: [],
  openQuestions: [],
  x: 0,
  y: 0,
  width: 400,
  height: 360,
  zIndex: 1,
  ownerSponsorId: 'spn_alex01',
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
});

/** A stand-in room server that answers exactly the routes the boot path uses. */
function stubServer(): { fetchImpl: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  let cards = 0;
  const fetchImpl: FetchLike = async (input, init) => {
    const request: Recorded = {
      url: input,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      authorization: (init?.headers as Record<string, string> | undefined)?.['authorization'] ?? null,
    };
    calls.push(request);
    const answer = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    if (request.method === 'POST' && request.url.endsWith('/rooms')) {
      return answer(201, {
        room: roomPayload(['spn_alex01']),
        sponsor: { id: 'spn_alex01', displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' },
        token: 'owner-bearer',
        scopedToken: {
          tokenId: 'tok_owner1',
          sponsorId: 'spn_alex01',
          roomId: ROOM,
          scopes: ['room:read', 'object:read', 'object:write'],
          issuedAt: '2026-12-15T00:00:00.000Z',
          expiresAt: '2026-12-15T12:00:00.000Z',
        },
      });
    }
    if (request.method === 'POST' && request.url.endsWith('/cards')) {
      cards += 1;
      return answer(201, cardPayload(cards));
    }
    if (request.method === 'POST' && request.url.endsWith('/edges')) return answer(201, { id: 'edg_0001' });
    if (request.method === 'POST' && request.url.endsWith('/api/tokens/introspect')) {
      return answer(200, {
        active: true,
        token: {
          tokenId: 'tok_owner1',
          sponsorId: 'spn_alex01',
          roomId: ROOM,
          scopes: ['room:read', 'object:read', 'object:write'],
          issuedAt: '2026-12-15T00:00:00.000Z',
          expiresAt: '2026-12-15T12:00:00.000Z',
        },
        actor: { kind: 'human', sponsorId: 'spn_alex01' },
        sponsor: { id: 'spn_alex01', displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' },
      });
    }
    if (request.method === 'GET' && request.url.includes(`/rooms/${ROOM}`)) {
      return answer(200, { room: roomPayload(['spn_alex01']), cards: [cardPayload(1)] });
    }
    return answer(404, { type: 'error', code: 'not_found', message: `unexpected ${request.method} ${request.url}` });
  };
  return { fetchImpl, calls };
}

describe('opening the board', () => {
  it('creates a room with the owner alone — no seeded teammate', async () => {
    const { fetchImpl, calls } = stubServer();
    const storage = memoryStorage();
    const outcome = await openRoom({ origin: 'http://room.test', fetchImpl, storage, search: '' });
    expect(outcome.kind).toBe('room');
    // Adding a member is the owner's act and a real person's choice, not boot work.
    expect(calls.some((call) => call.url.endsWith('/members'))).toBe(false);
    expect(calls.some((call) => call.url.endsWith('/invites'))).toBe(false);
    if (outcome.kind !== 'room') throw new Error('expected a room');
    expect(outcome.room.room.memberSponsorIds).toEqual(['spn_alex01']);
  });

  it('mints no agent token on a page load', async () => {
    const { fetchImpl, calls } = stubServer();
    await openRoom({ origin: 'http://room.test', fetchImpl, storage: memoryStorage(), search: '' });
    // The token route is the Connect My Agent action's alone.
    expect(calls.some((call) => call.url.endsWith('/tokens'))).toBe(false);
  });

  it('a reload re-enters as the stored sponsor and still mints nothing', async () => {
    const { fetchImpl, calls } = stubServer();
    const storage = memoryStorage({
      [SESSION_KEY]: JSON.stringify({ roomId: ROOM, token: 'owner-bearer' }),
    });
    const outcome = await openRoom({ origin: 'http://room.test', fetchImpl, storage, search: '' });
    expect(outcome.kind).toBe('room');
    if (outcome.kind !== 'room') throw new Error('expected a room');
    expect(outcome.room.token).toBe('owner-bearer');
    expect(outcome.room.sponsor.badge).toBe('alex-1');
    expect(calls.some((call) => call.url.endsWith('/tokens'))).toBe(false);
    expect(calls.some((call) => call.url.endsWith('/members'))).toBe(false);
    // No new room is created on a reload: the stored one is reused.
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/rooms'))).toBe(false);
  });

  it('stops at the join gate when the URL carries a code, and creates nothing', async () => {
    const { fetchImpl, calls } = stubServer();
    const storage = memoryStorage();
    const outcome = await openRoom({
      origin: 'http://room.test',
      fetchImpl,
      storage,
      search: `?room=${ROOM}&invite=inv_abc123`,
    });
    expect(outcome).toEqual({ kind: 'join', invite: { roomId: ROOM, code: 'inv_abc123' } });
    // Nothing is stored and nothing is created before the newcomer names themselves.
    expect(calls).toHaveLength(0);
    expect(readStoredSession(storage)).toBeNull();
  });

  it('a revoked stored token falls back to a fresh room instead of faking a session', async () => {
    const storage = memoryStorage({
      [SESSION_KEY]: JSON.stringify({ roomId: ROOM, token: 'revoked-bearer' }),
    });
    const fetchImpl: FetchLike = async (input, init) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      const url = input;
      const answer = (status: number, payload: unknown) =>
        new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/api/tokens/introspect')) {
        return answer(200, { active: false, token: null, actor: null, sponsor: null });
      }
      if (init?.method === 'POST' && url.endsWith('/rooms')) {
        return answer(201, {
          room: roomPayload(['spn_alex01']),
          sponsor: { id: 'spn_alex01', displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' },
          token: 'fresh-owner-bearer',
          scopedToken: {
            tokenId: 'tok_owner2',
            sponsorId: 'spn_alex01',
            roomId: ROOM,
            scopes: ['room:read'],
            issuedAt: '2026-12-15T00:00:00.000Z',
            expiresAt: '2026-12-15T12:00:00.000Z',
          },
        });
      }
      if (init?.method === 'POST' && url.endsWith('/cards')) return answer(201, cardPayload(1));
      if (init?.method === 'POST' && url.endsWith('/edges')) return answer(201, { id: 'edg_0001' });
      void body;
      return answer(404, { type: 'error', code: 'not_found', message: 'unexpected' });
    };
    const outcome = await openRoom({ origin: 'http://room.test', fetchImpl, storage, search: '' });
    if (outcome.kind !== 'room') throw new Error('expected a room');
    expect(outcome.room.token).toBe('fresh-owner-bearer');
    expect(readStoredSession(storage)).toEqual({ roomId: ROOM, token: 'fresh-owner-bearer' });
  });
});

describe('redeeming an invite', () => {
  it('stores the joiner token, never the owner it replaced', async () => {
    const storage = memoryStorage();
    writeStoredSession(storage, { roomId: ROOM, token: 'owner-bearer' });
    const fetchImpl: FetchLike = async () =>
      new Response(
        JSON.stringify({
          room: roomPayload(['spn_alex01', 'spn_maya02']),
          sponsor: { id: 'spn_maya02', displayName: 'Maya Chen', color: '#3366ff', badge: 'maya-chen' },
          membership: {
            roomId: ROOM,
            sponsorId: 'spn_maya02',
            role: 'member',
            joinedAt: '2026-12-15T00:00:00.000Z',
          },
          token: 'maya-own-bearer',
          scopedToken: {
            tokenId: 'tok_maya01',
            sponsorId: 'spn_maya02',
            roomId: ROOM,
            scopes: ['room:read', 'object:read'],
            issuedAt: '2026-12-15T00:00:00.000Z',
            expiresAt: '2026-12-15T12:00:00.000Z',
          },
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    const joined = await redeemInvite({
      origin: 'http://room.test',
      code: 'inv_abc123',
      displayName: 'Maya Chen',
      fetchImpl,
      storage,
    });
    expect(joined.sponsor.badge).toBe('maya-chen');
    expect(readStoredSession(storage)).toEqual({ roomId: ROOM, token: 'maya-own-bearer' });
    expect(storage.raw()[SESSION_KEY]).not.toContain('owner-bearer');
  });
});
