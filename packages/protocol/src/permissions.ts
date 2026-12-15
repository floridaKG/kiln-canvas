import { z } from 'zod';
import { type ActorIdentity, type ScopedToken, isHumanActor } from './identity.js';
import { ObjectId, RoomId, SponsorId } from './ids.js';
import { IsoDateTime } from './primitives.js';
import { RoomRole } from './rooms.js';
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
  'state.write',
  'comment.pin',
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
  'state.write': 'state:write',
  'comment.pin': 'comment:pin',
};

/**
 * What a share token may ever do: read the one card it names, and pin a comment on
 * it. Everything else (approving, proposing, landing a revision, reading room state,
 * history, export) is refused by the token's own shape, before any scope is read.
 */
const SHARE_ACTIONS: readonly CapabilityAction[] = ['object.read', 'comment.pin'];

/** The scope one action needs; the single mapping both the guard and a client read. */
export function requiredScopeForAction(action: CapabilityAction): Scope {
  return ACTION_SCOPE[action];
}

/**
 * What a membership role may carry. This is the only place a role becomes a scope
 * list: a member is added with these scopes, an agent token may not exceed them, and
 * the server's gate re-reads the role, so an observer stays read-only whatever its
 * token happens to carry.
 */
const READ_SCOPES: readonly Scope[] = ['room:read', 'object:read'];

const CONTRIBUTOR_SCOPES: readonly Scope[] = [
  ...READ_SCOPES,
  'object:write',
  'revision:propose',
  'review:request',
  'revision:approve',
  'revision:decline',
  'revision:restore',
  'merge:approve',
  'state:write',
];

export const ROLE_SCOPES: Readonly<Record<RoomRole, readonly Scope[]>> = {
  owner: CONTRIBUTOR_SCOPES,
  member: CONTRIBUTOR_SCOPES,
  observer: READ_SCOPES,
};

export function scopesForRole(role: RoomRole): readonly Scope[] {
  return ROLE_SCOPES[role];
}

/**
 * Whether the role may attempt the action at all. Membership is room state and the
 * token is not its source, so this is asked separately from the token's scopes: a
 * read-only role is refused a write even when its token carries the scope.
 */
export function roleAllowsAction(role: RoomRole, action: CapabilityAction): boolean {
  return scopesForRole(role).includes(ACTION_SCOPE[action]);
}

/**
 * Acts that only the card's own sponsor may perform: mutating its live state, and
 * promoting a revision of it. A scope is necessary but not sufficient, so a member
 * who may propose still cannot approve, decline or restore someone else's card.
 */
const OWNER_ONLY_ACTIONS: readonly CapabilityAction[] = [
  'object.write',
  'revision.approve',
  'revision.decline',
  'revision.restore',
  'merge.approve',
];

/** The card a capability question is asked about. */
export const CapabilityTarget = z.strictObject({
  roomId: RoomId,
  ownerSponsorId: SponsorId,
  /** The object the question is about, when the action names one. */
  objectId: ObjectId.optional(),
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
 * scope is still refused approve/decline/restore/cherry-pick-approve. Promotion and
 * live mutation stay with the card's owning sponsor; every other sponsor contributes
 * by proposing a revision instead.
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
  // A share token is refused by its own shape before any scope is consulted, so no
  // route can widen it by passing a different action or a different card.
  const share = request.token.share;
  if (share !== undefined) {
    if (!SHARE_ACTIONS.includes(request.action)) {
      return { allowed: false, reason: 'missing-scope', requiredScope };
    }
    if (request.target.objectId !== share.objectId) {
      return { allowed: false, reason: 'missing-scope', requiredScope };
    }
  }
  if (
    OWNER_ONLY_ACTIONS.includes(request.action) &&
    request.target.ownerSponsorId !== request.actor.sponsorId
  ) {
    return { allowed: false, reason: 'not-object-owner', requiredScope };
  }
  if (!request.token.scopes.includes(requiredScope)) {
    return { allowed: false, reason: 'missing-scope', requiredScope };
  }
  return { allowed: true };
}
