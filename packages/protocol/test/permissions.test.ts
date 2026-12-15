import { describe, expect, it } from 'vitest';
import {
  AgentSession,
  CapabilityAction,
  HUMAN_ONLY_ACTIONS,
  type CapabilityTarget,
  checkCapability,
  requiredScopeForAction,
  roleAllowsAction,
  scopesForRole,
} from '../src/index.js';
import {
  AGS_ALEX,
  NOW,
  OTHER_ROOM,
  ROOM,
  SPN_ALEX,
  SPN_MAYA,
  alexAgent,
  alexAgentToken,
  alexHuman,
  mayaHuman,
} from './fixtures.js';

const target: CapabilityTarget = { roomId: ROOM, ownerSponsorId: SPN_ALEX };

describe('agent sessions', () => {
  it('binds an agent to the sponsor it acts for, inside one room', () => {
    const session = AgentSession.parse({
      id: AGS_ALEX,
      agentLabel: "Alex's Agent",
      sponsorId: SPN_ALEX,
      roomId: ROOM,
      startedAt: NOW,
    });
    expect(session.sponsorId).toBe(SPN_ALEX);
    expect(AgentSession.safeParse({ ...session, roomId: 'obj_0001' }).success).toBe(false);
  });
});

describe('capability checks', () => {
  it('allows a human whose token carries the scope', () => {
    expect(
      checkCapability({
        actor: alexHuman,
        token: alexAgentToken,
        action: 'revision.approve',
        target,
        now: NOW,
      }),
    ).toEqual({ allowed: true });
  });

  it('refuses approve, decline, restore and cherry-pick accept for an agent holding every scope', () => {
    for (const action of HUMAN_ONLY_ACTIONS) {
      const decision = checkCapability({
        actor: alexAgent,
        token: alexAgentToken,
        action,
        target,
        now: NOW,
      });
      expect(decision).toEqual({
        allowed: false,
        reason: 'human-only-action',
        requiredScope: expect.any(String),
      });
    }
  });

  it('refuses an expired token', () => {
    expect(
      checkCapability({
        actor: alexHuman,
        token: alexAgentToken,
        action: 'object.read',
        target,
        now: '2026-12-17T00:00:00.000Z',
      }),
    ).toMatchObject({ allowed: false, reason: 'token-expired' });
  });

  it('refuses a token scoped to another room', () => {
    expect(
      checkCapability({
        actor: alexHuman,
        token: { ...alexAgentToken, roomId: OTHER_ROOM },
        action: 'object.read',
        target,
        now: NOW,
      }),
    ).toMatchObject({ allowed: false, reason: 'room-mismatch' });
  });

  it('refuses a token issued to another sponsor', () => {
    expect(
      checkCapability({
        actor: mayaHuman,
        token: alexAgentToken,
        action: 'object.read',
        target,
        now: NOW,
      }),
    ).toMatchObject({ allowed: false, reason: 'foreign-sponsor' });
  });

  it('refuses a scope the token does not carry', () => {
    expect(
      checkCapability({
        actor: alexAgent,
        token: { ...alexAgentToken, scopes: ['room:read'] },
        action: 'revision.propose',
        target,
        now: NOW,
      }),
    ).toMatchObject({ allowed: false, reason: 'missing-scope' });
  });

  it('refuses object.write on a card owned by another sponsor', () => {
    expect(
      checkCapability({
        actor: alexHuman,
        token: alexAgentToken,
        action: 'object.write',
        target: { roomId: ROOM, ownerSponsorId: SPN_MAYA },
        now: NOW,
      }),
    ).toMatchObject({ allowed: false, reason: 'not-object-owner' });
  });

  it('allows an agent to propose a revision with the right scope', () => {
    expect(
      checkCapability({
        actor: alexAgent,
        token: alexAgentToken,
        action: 'revision.propose',
        target,
        now: NOW,
      }),
    ).toEqual({ allowed: true });
  });
});

describe('role scopes', () => {
  it('gives an observer read scopes only and both contributor roles the human set', () => {
    expect(scopesForRole('observer')).toEqual(['room:read', 'object:read']);
    expect(scopesForRole('member')).toEqual(scopesForRole('owner'));
    expect(scopesForRole('member')).toEqual([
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
  });

  it('allows an observer to read and refuses it every write action', () => {
    // `comment.pin` is the share link's own capability: no role carries it, because a
    // member pins through `revision:propose`. It is asserted separately below.
    const roleActions = CapabilityAction.options.filter((action) => action !== 'comment.pin');
    for (const action of roleActions) {
      const readOnly = action === 'room.read' || action === 'object.read';
      expect(roleAllowsAction('observer', action), action).toBe(readOnly);
      expect(roleAllowsAction('member', action), action).toBe(true);
      expect(roleAllowsAction('owner', action), action).toBe(true);
    }
  });

  it('keeps comment.pin off every role, so only a share token can hold it', () => {
    for (const role of ['owner', 'member', 'observer'] as const) {
      expect(roleAllowsAction(role, 'comment.pin'), role).toBe(false);
    }
    expect(requiredScopeForAction('comment.pin')).toBe('comment:pin');
  });

  it('names the scope an action needs', () => {
    expect(requiredScopeForAction('revision.approve')).toBe('revision:approve');
    expect(requiredScopeForAction('object.write')).toBe('object:write');
  });
});
