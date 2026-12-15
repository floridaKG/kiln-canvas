import { z } from 'zod';
import { type ActorIdentity, type ScopedToken, isHumanActor } from './identity.js';
import { RoomId, SponsorId } from './ids.js';
import { IsoDateTime } from './primitives.js';
import { Scope } from './scopes.js';

export const CapabilityAction = z.enum([
  'room.read',
  'object.read',
  'object.write',
  'revision.propose',
  'review.request',
  'revision.approve',
  'revision.decline',
  'revision.restore',
  'merge.approve',
]);
export type CapabilityAction = z.infer<typeof CapabilityAction>;

/**
 * Promotion is a human act. These actions are refused for `kind: 'agent'` before
 * any scope is consulted, so no token can delegate them.
 */
export const HUMAN_ONLY_ACTIONS = [
  'revision.approve',
  'revision.decline',
  'revision.restore',
  'merge.approve',
] as const;
export type HumanOnlyAction = (typeof HUMAN_ONLY_ACTIONS)[number];

export function isHumanOnlyAction(action: CapabilityAction): action is HumanOnlyAction {
  return (HUMAN_ONLY_ACTIONS as readonly CapabilityAction[]).includes(action);
}

const ACTION_SCOPE: Record<CapabilityAction, Scope> = {
  'room.read': 'room:read',
  'object.read': 'object:read',
  'object.write': 'object:write',
  'revision.propose': 'revision:propose',
  'review.request': 'review:request',
  'revision.approve': 'revision:approve',
  'revision.decline': 'revision:decline',
  'revision.restore': 'revision:restore',
  'merge.approve': 'merge:approve',
};

/** The card a capability question is asked about. */
export const CapabilityTarget = z.strictObject({
  roomId: RoomId,
  ownerSponsorId: SponsorId,
});
export type CapabilityTarget = z.infer<typeof CapabilityTarget>;

export type CapabilityRequest = {
  readonly actor: ActorIdentity;
  readonly token: ScopedToken;
  readonly action: CapabilityAction;
  readonly target: CapabilityTarget;
  /** Server clock, passed in so expiry is deterministic and testable. */
  readonly now: IsoDateTime;
};

export type CapabilityDenialReason =
  | 'human-only-action'
  | 'foreign-sponsor'
  | 'room-mismatch'
  | 'token-expired'
  | 'not-object-owner'
  | 'missing-scope';

export type CapabilityDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: CapabilityDenialReason;
      readonly requiredScope: Scope;
    };

function isExpired(expiresAt: string, now: string): boolean {
  return Date.parse(expiresAt) <= Date.parse(now);
}

/**
 * Answers "may this actor perform this action on this card", resolving every
 * scope from the token. The human-only guard runs first so an agent holding every
 * scope is still refused approve/decline/restore/cherry-pick-approve.
 * `object.write` mutates a card's live state and stays with the owning sponsor;
 * every other sponsor contributes by proposing a revision instead.
 */
export function checkCapability(request: CapabilityRequest): CapabilityDecision {
  const requiredScope = ACTION_SCOPE[request.action];

  if (isHumanOnlyAction(request.action) && !isHumanActor(request.actor)) {
    return { allowed: false, reason: 'human-only-action', requiredScope };
  }
  if (request.token.sponsorId !== request.actor.sponsorId) {
    return { allowed: false, reason: 'foreign-sponsor', requiredScope };
  }
  if (request.token.roomId !== request.target.roomId) {
    return { allowed: false, reason: 'room-mismatch', requiredScope };
  }
  if (isExpired(request.token.expiresAt, request.now)) {
    return { allowed: false, reason: 'token-expired', requiredScope };
  }
  if (request.action === 'object.write' && request.target.ownerSponsorId !== request.actor.sponsorId) {
    return { allowed: false, reason: 'not-object-owner', requiredScope };
  }
  if (!request.token.scopes.includes(requiredScope)) {
    return { allowed: false, reason: 'missing-scope', requiredScope };
  }
  return { allowed: true };
}
