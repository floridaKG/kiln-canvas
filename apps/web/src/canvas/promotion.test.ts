import { describe, expect, it } from 'vitest';
import {
  AgentSessionId,
  ObjectId,
  RevisionId,
  Room,
  RoomId,
  ScopedToken,
  SponsorId,
  TokenId,
  type ScopedToken as ScopedTokenValue,
  type StaleBaseConflict,
} from '@kiln/protocol';
import { alexAgent, alexHuman, alexSponsor, FIXTURE_NOW, fixtureToken } from '../room/fixtures';
import { RoomApiError } from '../room/roomApi';
import type { SessionInfo } from '../room/reducer';
import {
  actWithRecompare,
  canContribute,
  canInvite,
  isRoomOwner,
  promotionGate,
  staleConflictOf,
  staleSides,
} from './promotion';

function sessionWith(actor: SessionInfo['actor'], token: ScopedTokenValue): SessionInfo {
  return { actor, sponsor: alexSponsor, token };
}

function humanToken(scopes: ScopedTokenValue['scopes']): ScopedTokenValue {
  return ScopedToken.parse({
    tokenId: TokenId.parse('tok_human1'),
    sponsorId: SponsorId.parse('spn_alex01'),
    roomId: RoomId.parse('room_kiln01'),
    scopes,
    issuedAt: FIXTURE_NOW,
    expiresAt: '2026-12-15T20:00:00.000Z',
  });
}

const conflict: StaleBaseConflict = {
  type: 'conflict',
  status: 409,
  code: 'stale-base-revision',
  objectId: ObjectId.parse('obj_proto01'),
  baseRevisionId: RevisionId.parse('rev_0002'),
  currentRevisionId: RevisionId.parse('rev_0003'),
  message: 'base revision rev_0002 is superseded by rev_0003',
};

describe('promotionGate — human-only promotion', () => {
  it('enables approve for a human holding the approve scope', () => {
    const session = sessionWith(alexHuman, humanToken(['room:read', 'revision:approve']));
    expect(promotionGate(session, 'approve')).toEqual({ enabled: true });
  });

  it('never enables Accept for an agent actor, even with every scope', () => {
    // The agent token carries the approve scope on purpose: the refusal must come
    // from the actor kind, not from a scope the server happened to withhold.
    const agentToken = ScopedToken.parse({
      tokenId: TokenId.parse('tok_agent2'),
      sponsorId: SponsorId.parse('spn_alex01'),
      roomId: RoomId.parse('room_kiln01'),
      scopes: ['room:read', 'object:read', 'revision:propose', 'revision:approve', 'revision:restore'],
      issuedAt: FIXTURE_NOW,
      expiresAt: '2026-12-15T20:00:00.000Z',
    });
    const session = sessionWith(
      { ...alexAgent, agentSessionId: AgentSessionId.parse('ags_alex01') },
      agentToken,
    );
    const gate = promotionGate(session, 'approve');
    expect(gate.enabled).toBe(false);
    if (gate.enabled) throw new Error('unreachable');
    expect(gate.reason).toBe('human-only');
  });

  it('refuses restore for an agent too, so History offers no restore button', () => {
    const gate = promotionGate(sessionWith(alexAgent, fixtureToken()), 'restore');
    expect(gate.enabled).toBe(false);
    if (gate.enabled) throw new Error('unreachable');
    expect(gate.reason).toBe('human-only');
  });

  it('refuses a human whose token lacks the act scope and names that scope', () => {
    const session = sessionWith(alexHuman, humanToken(['room:read', 'revision:propose']));
    const gate = promotionGate(session, 'decline');
    expect(gate.enabled).toBe(false);
    if (gate.enabled) throw new Error('unreachable');
    expect(gate.reason).toBe('missing-scope');
    expect(gate.message).toContain('revision:decline');
  });

  it('refuses with no session rather than assuming a human is present', () => {
    const gate = promotionGate(null, 'approve');
    expect(gate.enabled).toBe(false);
    if (gate.enabled) throw new Error('unreachable');
    expect(gate.reason).toBe('no-session');
  });
});

describe('staleConflictOf', () => {
  it('extracts the server conflict envelope from a 409', () => {
    const error = new RoomApiError(409, 'stale-base-revision', conflict.message, conflict);
    expect(staleConflictOf(error)).toEqual(conflict);
  });

  it('is null for a 403, so a permission refusal is not read as a moved base', () => {
    expect(staleConflictOf(new RoomApiError(403, 'forbidden', 'agent cannot approve', null))).toBeNull();
  });

  it('is null for a plain Error that never reached the server', () => {
    expect(staleConflictOf(new Error('network down'))).toBeNull();
  });

  it('is null for a 409 that carries no conflict body', () => {
    expect(staleConflictOf(new RoomApiError(409, 'conflict', 'nothing to ripple', null))).toBeNull();
  });
});

describe('actWithRecompare — a 409 refetches instead of retrying blind', () => {
  it('re-compares on a stale base and reports both sides', async () => {
    const reloads: number[] = [];
    let acts = 0;
    const outcome = await actWithRecompare<{ left: string; right: string }>({
      view: { left: 'rev_0001', right: 'rev_0002' },
      act: async () => {
        acts += 1;
        throw new RoomApiError(409, 'stale-base-revision', conflict.message, conflict);
      },
      reload: async () => {
        reloads.push(1);
        // The refetched comparison is against the head the server actually holds.
        return { left: 'rev_0001', right: 'rev_0003' };
      },
    });

    // Exactly one attempt: a stale refusal must not be retried against the same base.
    expect(acts).toBe(1);
    expect(reloads).toHaveLength(1);
    expect(outcome.kind).toBe('stale');
    if (outcome.kind !== 'stale') throw new Error('unreachable');
    expect(outcome.view).toEqual({ left: 'rev_0001', right: 'rev_0003' });
    expect(outcome.conflict.currentRevisionId).toBe('rev_0003');
  });

  it('does not refetch when the act succeeds', async () => {
    let reloads = 0;
    const outcome = await actWithRecompare({
      view: 'unchanged',
      act: async () => {},
      reload: async () => {
        reloads += 1;
        return 'refetched';
      },
    });
    expect(reloads).toBe(0);
    expect(outcome).toEqual({ kind: 'done', view: 'unchanged' });
  });

  it('propagates a non-409 failure without refetching', async () => {
    let reloads = 0;
    await expect(
      actWithRecompare({
        view: 'v',
        act: async () => {
          throw new RoomApiError(403, 'forbidden', 'agent cannot approve', null);
        },
        reload: async () => {
          reloads += 1;
          return 'v';
        },
      }),
    ).rejects.toThrow('agent cannot approve');
    expect(reloads).toBe(0);
  });
});

describe('staleSides', () => {
  it('names the base the human reviewed and the head that replaced it', () => {
    expect(staleSides(conflict)).toEqual({
      baseRevisionId: 'rev_0002',
      currentRevisionId: 'rev_0003',
    });
  });
});

describe('who may contribute at all', () => {
  it('an owner or member may propose', () => {
    expect(canContribute(sessionWith(alexHuman, humanToken(['room:read', 'object:read', 'object:write', 'revision:propose'])))).toBe(true);
  });

  it('an observer may not, because every write would come back 403', () => {
    expect(canContribute(sessionWith(alexHuman, humanToken(['room:read', 'object:read'])))).toBe(false);
  });

  it('only an owner may mint an invite', () => {
    expect(canInvite(sessionWith(alexHuman, humanToken(['room:read', 'merge:approve'])))).toBe(true);
    expect(canInvite(sessionWith(alexHuman, humanToken(['room:read', 'object:write'])))).toBe(false);
  });

  it('no session contributes nothing', () => {
    expect(canContribute(null)).toBe(false);
    expect(canInvite(null)).toBe(false);
  });
});

describe('room ownership is room state, not a scope', () => {
  const room = Room.parse({
    id: RoomId.parse('room_kiln01'),
    name: 'Onboarding redesign',
    ownerSponsorId: SponsorId.parse('spn_alex01'),
    memberSponsorIds: [SponsorId.parse('spn_alex01'), SponsorId.parse('spn_maya02')],
    privacyMode: 'shared',
    settings: { gridSize: 16, snapToGrid: false, maxCards: 50 },
    createdAt: FIXTURE_NOW,
  });
  const memberToken = humanToken([
    'room:read',
    'object:read',
    'object:write',
    'revision:propose',
    'review:request',
    'revision:approve',
    'revision:decline',
    'revision:restore',
    'merge:approve',
    'state:write',
  ]);

  it('is true only for the owner sponsor, even though a member carries the same scopes', () => {
    expect(isRoomOwner(sessionWith(alexHuman, memberToken), room)).toBe(true);
    const maya = { kind: 'human' as const, sponsorId: SponsorId.parse('spn_maya02') };
    expect(isRoomOwner(sessionWith(maya, memberToken), room)).toBe(false);
  });

  it('is false for an agent or a missing session or room', () => {
    expect(isRoomOwner(sessionWith(alexAgent, memberToken), room)).toBe(false);
    expect(isRoomOwner(null, room)).toBe(false);
    expect(isRoomOwner(sessionWith(alexHuman, memberToken), null)).toBe(false);
  });
});
