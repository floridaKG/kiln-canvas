import { SponsorBadge, SponsorColor, type Sponsor } from '@kiln/protocol';
import { randomBytes } from 'node:crypto';

/**
 * An invite code is the only thing the link carries, so it is a secret: 144 bits of
 * randomness, URL-safe, and never derived from the room or the owner. It is stored in
 * the clear because the server must find the row by it. A code is worth one join by
 * default, so a leaked code is worth little, and the owner may raise that bound for a
 * link that has to serve many people (the demo room's judge link); every share is
 * still capped, still revocable, and still only one role.
 */
export function newInviteCode(): string {
  return `inv_${randomBytes(18).toString('base64url')}`;
}

/**
 * Joining supplies a display name and nothing else: colour and badge are derived here
 * so a joiner cannot claim the owner's badge, and so the canvas has a stable presence
 * chip without asking the user for a second field.
 */
const SPONSOR_PALETTE = [
  '#3366ff',
  '#ff6633',
  '#22aa66',
  '#aa2266',
  '#6b4dd1',
  '#0f9bb5',
  '#c99700',
  '#444c5e',
] as const;

const BADGE_MAX_LENGTH = 20;

/** Lowercase token from a display name: `Maya Chen` -> `maya-chen`. */
function badgeSlug(displayName: string): string {
  const cleaned = displayName
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const leading = /^[a-z]/.test(cleaned) ? cleaned : `guest-${cleaned}`;
  const trimmed = leading.slice(0, BADGE_MAX_LENGTH).replace(/-+$/g, '');
  return trimmed.length >= 2 ? trimmed : 'guest';
}

export function inviteSponsorIdentity(
  displayName: string,
  existing: readonly Sponsor[],
): { readonly color: string; readonly badge: string } {
  const taken = new Set(existing.map((sponsor) => sponsor.badge));
  const base = badgeSlug(displayName);
  let badge = base;
  for (let suffix = 2; taken.has(badge) && suffix < 100; suffix += 1) {
    badge = `${base.slice(0, BADGE_MAX_LENGTH - String(suffix).length - 1)}-${suffix}`;
  }
  const color = SPONSOR_PALETTE[existing.length % SPONSOR_PALETTE.length] ?? SPONSOR_PALETTE[0];
  return { color: SponsorColor.parse(color), badge: SponsorBadge.parse(badge) };
}
