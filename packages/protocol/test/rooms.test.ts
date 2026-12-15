import { describe, expect, it } from 'vitest';
import { Room, RoomMembership } from '../src/index.js';
import { NOW, ROOM, SPN_ALEX, SPN_MAYA, room } from './fixtures.js';

describe('rooms', () => {
  it('parses a room with its settings and membership', () => {
    const parsed = Room.parse(room);
    expect(parsed.settings.snapToGrid).toBe(true);
    expect(parsed.memberSponsorIds).toEqual([SPN_ALEX, SPN_MAYA]);

    const membership = RoomMembership.parse({
      roomId: ROOM,
      sponsorId: SPN_MAYA,
      role: 'member',
      joinedAt: NOW,
    });
    expect(membership.role).toBe('member');
  });

  it('rejects a room whose owning sponsor is not a member', () => {
    expect(Room.safeParse({ ...room, memberSponsorIds: [SPN_MAYA] }).success).toBe(false);
  });

  it('rejects an unknown privacy mode', () => {
    expect(Room.safeParse({ ...room, privacyMode: 'public' }).success).toBe(false);
  });
});
