import { describe, expect, it } from 'vitest';
import { Room, RoomMembership, ScopedToken, Sponsor } from '@kiln/protocol';
import {
  adoptJoinedIdentity,
  agentLabelFor,
  agentScopesFor,
  createInvite,
  inviteLink,
  joinRoom,
  readInviteLink,
  readStoredSession,
  SESSION_KEY,
  withoutJoinParams,
  writeStoredSession,
  type JoinedIdentity,
} from './session';
import type { FetchLike, KeyValueStorage } from './http';

const ROOM = 'room_kiln01';
const OWNER_TOKEN = 'owner-secret-bearer';

/** A `localStorage` stand-in with the two methods this app calls. */
function memoryStorage(): KeyValueStorage & { raw(): Record<string, string> } {
  const values: Record<string, string> = {};
  return {
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value;
    },
    raw: () => values,
  };
}

/** One recorded request, so a test can assert on the URL and the body sent. */
interface Recorded {
  url: string;
  method: string;
  body: unknown;
  authorization: string | null;
}

function stubFetch(handler: (request: Recorded) => { status: number; body: unknown }): {
  fetchImpl: FetchLike;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const request: Recorded = {
      url: input,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      authorization: (init?.headers as Record<string, string> | undefined)?.['authorization'] ?? null,
    };
    calls.push(request);
    const { status, body } = handler(request);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

const joinedPayload = (displayName: string) => ({
  room: {
    id: ROOM,
    name: 'Onboarding redesign',
    ownerSponsorId: 'spn_alex01',
    memberSponsorIds: ['spn_alex01', 'spn_maya02'],
    privacyMode: 'shared',
    settings: { gridSize: 16, snapToGrid: false, maxCards: 50 },
    createdAt: '2026-12-15T00:00:00.000Z',
  },
  sponsor: {
    id: 'spn_maya02',
    displayName,
    color: '#3366ff',
    badge: displayName.toLowerCase().replace(/\s+/g, '-'),
  },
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
});

/** The join answer as protocol values, so a schema change breaks this test too. */
function joinedIdentity(displayName: string): JoinedIdentity {
  const payload = joinedPayload(displayName);
  return {
    room: Room.parse(payload.room),
    sponsor: Sponsor.parse(payload.sponsor),
    membership: RoomMembership.parse(payload.membership),
    token: payload.token,
    scopedToken: ScopedToken.parse(payload.scopedToken),
  };
}

describe('invite links', () => {
  it('carries the room and the code, and never a token', () => {
    const link = inviteLink('https://kiln.example/board?token=leaked', ROOM, 'inv_abc123');
    const url = new URL(link);
    expect(url.searchParams.get('room')).toBe(ROOM);
    expect(url.searchParams.get('invite')).toBe('inv_abc123');
    // The legacy token parameter is deleted, not merely unset: a page opened with
    // an old token link must not copy that token forward.
    expect(url.searchParams.has('token')).toBe(false);
    expect(link).not.toContain('leaked');
  });

  it('reads a code and ignores a token that is still in the URL', () => {
    const invite = readInviteLink('?room=room_kiln01&invite=inv_abc123&token=owner-secret');
    expect(invite).toEqual({ roomId: ROOM, code: 'inv_abc123' });
  });

  it('treats a legacy token-only link as no invite at all', () => {
    expect(readInviteLink(`?room=${ROOM}&token=${OWNER_TOKEN}`)).toBeNull();
  });

  it('strips every join parameter after a successful join', () => {
    const after = new URL(withoutJoinParams(`https://kiln.example/?room=${ROOM}&invite=inv_x&token=t`));
    expect(after.searchParams.has('room')).toBe(false);
    expect(after.searchParams.has('invite')).toBe(false);
    expect(after.searchParams.has('token')).toBe(false);
  });
});

describe('minting an invite', () => {
  it('asks the room for a role and returns only a code', async () => {
    const { fetchImpl, calls } = stubFetch(() => ({
      status: 201,
      body: { code: 'inv_xyz789', role: 'observer', expiresAt: '2026-12-16T00:00:00.000Z' },
    }));
    const issued = await createInvite({
      origin: 'http://room.test',
      roomId: ROOM,
      token: OWNER_TOKEN,
      role: 'observer',
      fetchImpl,
    });
    expect(issued).toEqual({
      code: 'inv_xyz789',
      role: 'observer',
      expiresAt: '2026-12-16T00:00:00.000Z',
    });
    expect(calls[0]?.url).toBe(`http://room.test/rooms/${ROOM}/invites`);
    expect(calls[0]?.body).toEqual({ role: 'observer' });
    // The answer is a code and nothing else: no bearer ever comes back from here.
    expect(JSON.stringify(issued)).not.toContain(OWNER_TOKEN);
  });
});

describe('joining by code', () => {
  it('sends a display name and no token, and returns the joiner identity', async () => {
    const { fetchImpl, calls } = stubFetch(() => ({ status: 201, body: joinedPayload('Maya Chen') }));
    const joined = await joinRoom({
      origin: 'http://room.test',
      code: 'inv_abc123',
      displayName: 'Maya Chen',
      fetchImpl,
    });
    expect(calls[0]?.url).toBe('http://room.test/invites/inv_abc123/join');
    expect(calls[0]?.body).toEqual({ displayName: 'Maya Chen' });
    // Public route: the joiner has no token yet, so none is sent.
    expect(calls[0]?.authorization).toBeNull();
    expect(joined.sponsor.displayName).toBe('Maya Chen');
    expect(joined.sponsor.badge).toBe('maya-chen');
    expect(joined.token).toBe('maya-own-bearer');
    // The owner's bearer is never part of the answer.
    expect(JSON.stringify(joined)).not.toContain(OWNER_TOKEN);
  });

  it('replaces the stored identity with the joiner, not the owner', () => {
    const storage = memoryStorage();
    writeStoredSession(storage, { roomId: ROOM, token: OWNER_TOKEN });
    adoptJoinedIdentity(storage, joinedIdentity('Maya Chen'));
    expect(readStoredSession(storage)).toEqual({ roomId: ROOM, token: 'maya-own-bearer' });
    expect(storage.raw()[SESSION_KEY]).not.toContain(OWNER_TOKEN);
  });
});

describe('agent connection is scoped to the human', () => {
  it('never asks for a scope the human does not hold', () => {
    // An observer's token carries read scopes only, so their agent asks for read only.
    expect(agentScopesFor(['room:read', 'object:read'])).toEqual(['room:read', 'object:read']);
    expect(agentScopesFor(['room:read', 'object:read'])).not.toContain('object:write');
  });

  it('labels the agent after the person it acts for', () => {
    expect(agentLabelFor('Maya Chen')).toBe("Maya's Agent");
    expect(agentLabelFor('  ')).toBe('Your Agent');
  });
});
