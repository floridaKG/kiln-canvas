import {
  checkCapability,
  isHumanActor,
  requiredScopeForAction,
  roleAllowsAction,
  type ActorIdentity,
  type CapabilityAction,
  type HumanActor,
  type RoomId,
  type RoomMembership,
  type ObjectId,
  type RoomRole,
  type ScopedToken,
  type Sponsor,
  type SponsorId,
} from '@kiln/protocol';
import { createHash } from 'node:crypto';
import { now } from './clock.ts';
import { ApiError, forbidden, unauthorized } from './errors.ts';
import type { Repository } from './store/repository.ts';

/** Who is calling: the bearer token that authorized them plus the identity it binds. */
export type Session = {
  readonly token: ScopedToken;
  readonly actor: ActorIdentity;
  readonly sponsor: Sponsor;
};

export function hashTokenSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function bearerSecret(header: string | undefined): string | null {
  if (header === undefined) return null;
  const match = /^Bearer +(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Bearer secret -> token row -> `ActorIdentity`. An unknown or missing secret is
 * 401; everything about *what* the actor may do is decided by `checkCapability`,
 * which reads the scopes from this stored token and never from the request.
 */
export function authenticate(repository: Repository, secret: string | null): Session {
  if (secret === null) throw unauthorized('missing bearer token');
  const stored = repository.tokenByHash(hashTokenSecret(secret));
  if (stored === null) throw unauthorized('unknown bearer token');
  const sponsor = repository.sponsor(stored.token.sponsorId);
  if (sponsor === null) throw unauthorized('token sponsor no longer exists');
  return { token: stored.token, actor: stored.actor, sponsor };
}

/** Non-throwing form for introspection: an unusable token is `null`, not an error. */
export function identify(repository: Repository, secret: string | null): Session | null {
  try {
    return authenticate(repository, secret);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

/**
 * The single authorization gate. `checkCapability` decides from the token, then the
 * membership role decides from room state: a token that carries a write scope for a
 * read-only role is still refused, because the role is not a property of the token.
 * An expired token is an authentication failure (401), every other refusal is
 * authorization (403).
 */
export function authorize(
  session: Session,
  action: CapabilityAction,
  target: {
    readonly roomId: RoomId;
    readonly ownerSponsorId: SponsorId;
    /** The card the question is about; a share token is refused for any other. */
    readonly objectId?: ObjectId;
  },
): void {
  const decision = checkCapability({
    actor: session.actor,
    token: session.token,
    action,
    target,
    now: now(),
  });
  if (decision.allowed) return;
  if (decision.reason === 'token-expired') {
    throw unauthorized(`token expired while performing ${action}`);
  }
  throw forbidden(
    `${action} denied for ${session.actor.kind} ${session.actor.sponsorId}: ${decision.reason} (needs scope ${decision.requiredScope})`,
    decision.requiredScope,
  );
}

/**
 * The role half of the gate, asked apart from the token half because a role is room
 * state: a token that somehow carries a write scope is still refused for a read-only
 * role, so enforcement does not depend on how the token was minted.
 */
export function requireRoleAllows(
  session: Session,
  action: CapabilityAction,
  role: RoomRole,
): void {
  if (roleAllowsAction(role, action)) return;
  const requiredScope = requiredScopeForAction(action);
  throw forbidden(
    `${action} denied for role ${role} ${session.actor.sponsorId}: role-read-only (needs scope ${requiredScope})`,
    requiredScope,
  );
}

/** Room membership is server state, not a token property, so it is checked apart. */
export function requireMembership(
  repository: Repository,
  roomId: RoomId,
  sponsorId: SponsorId,
): RoomMembership {
  const membership = repository.membership(roomId, sponsorId);
  if (membership === null) {
    throw forbidden(`sponsor ${sponsorId} is not a member of room ${roomId}`);
  }
  return membership;
}

/**
 * Acts that the capability vocabulary has no action for (issuing a token, adding a
 * member) are gated on the actor kind with the protocol's own predicate; their
 * scope question still goes through `authorize`. The refusal names the capability
 * model's own reason, so a client branches on `human-only-action` whatever the act.
 */
export function requireHuman(session: Session, act: string): HumanActor {
  if (!isHumanActor(session.actor)) {
    throw forbidden(
      `${act} denied for ${session.actor.kind} ${session.actor.sponsorId}: human-only-action`,
    );
  }
  return session.actor;
}
