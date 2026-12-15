import { Card, Room, Sponsor, type RoomId } from '@kiln/protocol';
import { demoCardContents } from './demoContent';
import {
  asRecord,
  asString,
  call,
  type FetchLike,
  type KeyValueStorage,
} from './http';
import {
  adoptJoinedIdentity,
  clearStoredSession,
  joinRoom,
  readInviteLink,
  readStoredSession,
  withoutJoinParams,
  writeStoredSession,
  type InviteLink,
  type JoinedIdentity,
} from './session';

/**
 * Opening the board, and the only two ways in: this browser already holds its own
 * token (it created the room or redeemed an invite earlier), or it arrived with a
 * single-use invite code and has to name itself first.
 *
 * Nothing here mints an agent token. A page load that quietly minted one left a
 * live 12-hour write token behind on every refresh, labelled as the owner's agent,
 * whoever was signed in. That act belongs to the Connect My Agent action.
 */

/** A room this browser may enter, with the identity it will act as. */
export interface OpenedRoom {
  room: Room;
  roomId: RoomId;
  /** This browser's own bearer. Never the owner's when the browser joined by code. */
  token: string;
  /** Who this browser is: its own sponsor, not the room owner unless it is. */
  sponsor: Sponsor;
}

export type BootOutcome =
  | { readonly kind: 'room'; readonly room: OpenedRoom }
  | { readonly kind: 'join'; readonly invite: InviteLink };

export interface BootstrapOptions {
  /** Base origin of the room server; empty means same-origin (dev proxy). */
  origin?: string;
  /** Injected for tests; defaults to the browser's `fetch`. */
  fetchImpl?: FetchLike;
  /** Injected for tests; defaults to `localStorage`. */
  storage?: KeyValueStorage;
  /** Injected for tests; defaults to `window.location.search`. */
  search?: string;
  /** Injected for tests; defaults to `window.location.href`. */
  href?: string;
}

function defaultFetch(): FetchLike {
  return (input, init) => window.fetch(input, init);
}

function defaultStorage(): KeyValueStorage {
  return window.localStorage;
}

/**
 * Creates a room through the real REST surface and seeds it with the three cards.
 * Nothing here is a fixture: the server assigns ids, sequences and the scoped token,
 * and every response is parsed through `@kiln/protocol` before use.
 *
 * No second sponsor is added: a collaborator is a person who accepted an invite,
 * not a name the app invented so the presence rail looked busy.
 */
export async function bootstrapRoom(options: BootstrapOptions = {}): Promise<OpenedRoom> {
  const origin = options.origin ?? '';
  const fetchImpl = options.fetchImpl ?? defaultFetch();

  const created = asRecord(
    await call(fetchImpl, origin, 'POST', '/rooms', {
      body: {
        name: 'Onboarding redesign',
        owner: { displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' },
      },
      what: 'create the room',
    }),
    'create room',
  );
  const room = Room.parse(created['room']);
  const ownerSponsor = Sponsor.parse(created['sponsor']);
  const ownerToken = asString(created['token'], 'create room token');
  const roomId = room.id;

  const placements = [
    { x: 0, y: 40, width: 400, height: 360, zIndex: 1 },
    { x: 500, y: 0, width: 580, height: 540, zIndex: 2 },
    { x: 1160, y: 40, width: 400, height: 380, zIndex: 1 },
  ];
  const cards: Card[] = [];
  for (const [index, content] of demoCardContents().entries()) {
    const placement = placements[index] ?? placements[0];
    if (placement === undefined) continue;
    const createdCard = await call(fetchImpl, origin, 'POST', `/rooms/${roomId}/cards`, {
      token: ownerToken,
      body: { content, ...placement },
      what: 'seed a card',
    });
    cards.push(Card.parse(createdCard));
  }

  // An edge makes the server's staleness engine real: the brief drives the prototype.
  const [briefCard, prototypeCard] = cards;
  if (briefCard !== undefined && prototypeCard !== undefined) {
    await call(fetchImpl, origin, 'POST', `/rooms/${roomId}/edges`, {
      token: ownerToken,
      body: {
        relation: 'drives',
        from: { kind: 'object', objectId: briefCard.id },
        to: { kind: 'object', objectId: prototypeCard.id },
        rationale: 'The brief defines what the prototype must show.',
      },
      what: 'link the brief to the prototype',
    });
  }

  return { room, roomId, token: ownerToken, sponsor: ownerSponsor };
}

/**
 * Asks the authority who a stored bearer belongs to. This is the reload path: it
 * proves the token is still live and returns that sponsor, so a reload re-enters as
 * the same person and a revoked token falls back to a fresh room instead of
 * pretending to be connected.
 */
async function identify(
  fetchImpl: FetchLike,
  origin: string,
  token: string,
): Promise<{ sponsor: Sponsor; roomId: RoomId } | null> {
  // The introspection route reads the bearer from the header and answers
  // `active: false` for anything it cannot resolve, so a revoked token is not an
  // error here — it is simply nobody.
  const answer = asRecord(
    await call(fetchImpl, origin, 'POST', '/api/tokens/introspect', { token, what: 'identify' }),
    'introspection',
  );
  if (answer['active'] !== true) return null;
  const sponsor = Sponsor.safeParse(answer['sponsor']);
  const roomId = asRecord(answer['token'], 'introspected token')['roomId'];
  if (!sponsor.success || typeof roomId !== 'string') return null;
  return { sponsor: sponsor.data, roomId: roomId as RoomId };
}

async function loadRoom(
  fetchImpl: FetchLike,
  origin: string,
  session: { roomId: string; token: string },
  sponsor: Sponsor,
): Promise<OpenedRoom> {
  const snapshot = asRecord(
    await call(fetchImpl, origin, 'GET', `/rooms/${session.roomId}`, {
      token: session.token,
      what: 'open the room',
    }),
    'room detail',
  );
  const room = Room.parse(snapshot['room']);
  return { room, roomId: room.id, token: session.token, sponsor };
}

/**
 * The boot decision, in the order a browser actually experiences it:
 *
 * 1. an invite code in the URL means "you were invited; name yourself" — it is
 *    never a token, and nothing is stored until the join succeeds;
 * 2. a stored session means "this browser already joined" — re-enter as that person;
 * 3. otherwise create a room, which makes this browser its owner.
 */
export async function openRoom(options: BootstrapOptions = {}): Promise<BootOutcome> {
  const origin = options.origin ?? '';
  const fetchImpl = options.fetchImpl ?? defaultFetch();
  const storage = options.storage ?? defaultStorage();
  const search = options.search ?? window.location.search;

  const invite = readInviteLink(search);
  if (invite !== null) return { kind: 'join', invite };

  const stored = readStoredSession(storage);
  if (stored !== null) {
    try {
      const identity = await identify(fetchImpl, origin, stored.token);
      if (identity !== null && identity.roomId === stored.roomId) {
        const room = await loadRoom(fetchImpl, origin, stored, identity.sponsor);
        return { kind: 'room', room };
      }
    } catch {
      // A stored token that no longer resolves falls through to a fresh room.
    }
    clearStoredSession(storage);
  }

  const room = await bootstrapRoom({ ...options, origin, fetchImpl });
  writeStoredSession(storage, { roomId: room.roomId, token: room.token });
  return { kind: 'room', room };
}

/**
 * Redeems the invite for this browser. The token in the answer is the newcomer's
 * own; storing it replaces whatever identity the browser held before, so a second
 * teammate opening the same link is a second sponsor with their own badge.
 */
export async function redeemInvite(options: {
  origin: string;
  code: string;
  displayName: string;
  fetchImpl?: FetchLike;
  storage?: KeyValueStorage;
  href?: string;
}): Promise<JoinedIdentity> {
  const joined = await joinRoom({
    origin: options.origin,
    code: options.code,
    displayName: options.displayName,
    fetchImpl: options.fetchImpl ?? defaultFetch(),
  });
  adoptJoinedIdentity(options.storage ?? defaultStorage(), joined);
  return joined;
}

/**
 * After a join the code is spent, so the URL must stop carrying it: a refresh would
 * otherwise re-post a burned code and land on "already used". The caller navigates
 * to this URL, which is the same board with no join parameters.
 */
export function postJoinUrl(href: string): string {
  return withoutJoinParams(href);
}

export type { KeyValueStorage };
