import { z } from 'zod';
import { AgentSessionId, ObjectId, RoomId, SponsorId, TokenId } from './ids.js';
import { IsoDateTime, boundedString } from './primitives.js';
import { Scope } from './scopes.js';

/** Short lowercase token for the sponsor's presence chip, e.g. `alex-1`. */
export const SponsorBadge = z.string().regex(/^[a-z][a-z0-9-]{1,23}$/, 'badge is a lowercase token');

/** Sponsor colour as `#rrggbb`; the canvas derives contrast from it. */
export const SponsorColor = z.string().regex(/^#[0-9a-f]{6}$/, 'colour is #rrggbb');

export const Sponsor = z.strictObject({
  id: SponsorId,
  displayName: boundedString(80),
  color: SponsorColor,
  badge: SponsorBadge,
});
export type Sponsor = z.infer<typeof Sponsor>;

/** A human acting under their own sponsor identity. */
export const HumanActor = z.strictObject({
  kind: z.literal('human'),
  sponsorId: SponsorId,
});
export type HumanActor = z.infer<typeof HumanActor>;

/**
 * An agent always acts for a named sponsor and must present the agent session it
 * was bound to, so an agent turn is never anonymous or sponsor-less.
 */
export const AgentActor = z.strictObject({
  kind: z.literal('agent'),
  sponsorId: SponsorId,
  agentSessionId: AgentSessionId,
});
export type AgentActor = z.infer<typeof AgentActor>;

export const ActorIdentity = z.discriminatedUnion('kind', [HumanActor, AgentActor]);
export type ActorIdentity = z.infer<typeof ActorIdentity>;

/** Binds one agent process to the sponsor it acts for, inside one room. */
export const AgentSession = z.strictObject({
  id: AgentSessionId,
  agentLabel: boundedString(80),
  sponsorId: SponsorId,
  roomId: RoomId,
  startedAt: IsoDateTime,
});
export type AgentSession = z.infer<typeof AgentSession>;

/**
 * Bearer token issued by "Connect My Agent". It is the only source of scopes:
 * capability checks read `scopes`/`roomId`/`expiresAt` from here, never from the
 * tool arguments an agent supplies.
 */
/**
 * A single-purpose share grant: the token may read this one card and pin a comment
 * on it, and nothing else, whatever scopes it carries. It is a property of the token
 * rather than of a route, so every path that authenticates a bearer inherits the
 * limit instead of each route remembering to check it.
 */
export const ShareGrant = z.strictObject({
  objectId: ObjectId,
});
export type ShareGrant = z.infer<typeof ShareGrant>;

export const ScopedToken = z.strictObject({
  tokenId: TokenId,
  sponsorId: SponsorId,
  roomId: RoomId,
  scopes: z.array(Scope).min(1),
  issuedAt: IsoDateTime,
  expiresAt: IsoDateTime,
  /** Present only on a share link's token; absent on every session token. */
  share: ShareGrant.optional(),
});
export type ScopedToken = z.infer<typeof ScopedToken>;

export function isHumanActor(actor: ActorIdentity): actor is HumanActor {
  return actor.kind === 'human';
}
