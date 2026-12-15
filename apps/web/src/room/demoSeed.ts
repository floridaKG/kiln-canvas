import { Room, Sponsor, type RoomId } from '@kiln/protocol';
import { asRecord, asString, call, type FetchLike } from './http';

/**
 * The demo room's cast, kept out of the app's default state on purpose.
 *
 * A seeded "Maya Chen" made the presence rail look like a collaboration without
 * anyone having joined: the member list was theatre, and the second sponsor had no
 * token, no browser and no person behind it. A room now starts with its owner alone,
 * and a second name only appears when a real invite is redeemed.
 *
 * This seed stays here for the L14 demo board, which asks for a populated roster up
 * front. Nothing in `openRoom` calls it.
 */
export interface DemoSeedOptions {
  origin: string;
  roomId: RoomId;
  /** The owner's bearer: adding a sponsor is the owner's act. */
  token: string;
  fetchImpl: FetchLike;
}

export interface SeededCollaborator {
  sponsor: Sponsor;
  /** The seeded sponsor's own bearer, so the demo browser can act as them. */
  token: string;
}

/**
 * Adds one collaborator to a room that already exists. Used by the L14 demo seed,
 * never by the app's boot path: it creates a real sponsor through the real route, so
 * the result is indistinguishable from a redeemed invite except that no code was
 * spent.
 */
export async function seedCollaborator(
  options: DemoSeedOptions,
  identity: { displayName: string; color: string; badge: string; role: 'member' | 'observer' },
): Promise<SeededCollaborator> {
  const added = asRecord(
    await call(options.fetchImpl, options.origin, 'POST', `/rooms/${options.roomId}/members`, {
      token: options.token,
      body: identity,
      what: 'seed a collaborator',
    }),
    'seeded collaborator',
  );
  return {
    sponsor: Sponsor.parse(added['sponsor']),
    token: asString(added['token'], 'seeded collaborator token'),
  };
}

/** The room as it exists after a seed, re-read rather than assumed. */
export async function seededRoom(options: DemoSeedOptions): Promise<Room> {
  const snapshot = asRecord(
    await call(options.fetchImpl, options.origin, 'GET', `/rooms/${options.roomId}`, {
      token: options.token,
      what: 'read the seeded room',
    }),
    'seeded room',
  );
  return Room.parse(snapshot['room']);
}
