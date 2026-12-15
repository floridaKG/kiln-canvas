import { z } from 'zod';
import { RoomId, SponsorId } from './ids.js';
import { IsoDateTime, boundedString } from './primitives.js';

/**
 * `local-only` rooms never leave the client: the server refuses to snapshot or
 * broadcast them, matching the client-side privacy boundary in `privacy.ts`.
 */
export const PrivacyMode = z.enum(['shared', 'local-only']);
export type PrivacyMode = z.infer<typeof PrivacyMode>;

/** Room-scoped defaults every client applies before rendering. */
export const RoomSettings = z.strictObject({
  gridSize: z.number().int().min(8).max(200),
  snapToGrid: z.boolean(),
  maxCards: z.number().int().min(1).max(1000),
});
export type RoomSettings = z.infer<typeof RoomSettings>;

export const RoomRole = z.enum(['owner', 'member', 'observer']);
export type RoomRole = z.infer<typeof RoomRole>;

export const Room = z
  .strictObject({
    id: RoomId,
    name: boundedString(120),
    ownerSponsorId: SponsorId,
    memberSponsorIds: z.array(SponsorId).min(1),
    privacyMode: PrivacyMode,
    settings: RoomSettings,
    createdAt: IsoDateTime,
  })
  .refine((room) => room.memberSponsorIds.includes(room.ownerSponsorId), {
    message: 'the owning sponsor must be a member',
  });
export type Room = z.infer<typeof Room>;

export const RoomMembership = z.strictObject({
  roomId: RoomId,
  sponsorId: SponsorId,
  role: RoomRole,
  joinedAt: IsoDateTime,
});
export type RoomMembership = z.infer<typeof RoomMembership>;
