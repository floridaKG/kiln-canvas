import {
  AgentSession,
  Room as RoomSchema,
  RoomMembership,
  ScopedToken,
  Sponsor,
  type Room,
  type RoomMembership as Membership,
  type ScopedToken as Token,
  type Sponsor as SponsorIdentity,
} from '@kiln/protocol';
import {
  asRecord,
  asString,
  call,
  type FetchLike,
  type KeyValueStorage,
} from './http';

/**
 * Who this browser is in a room, and the only place a bearer is kept.
 *
 * A link never carries a token. It carries a single-use invite code; redeeming it
 * is the one moment this browser receives its own token, and that token is stored
 * here for this browser only. Nothing else mints a token.
 */
export interface StoredSession {
  roomId: string;
  token: string;
}

export const SESSION_KEY = 'kiln.session.v1';

/** The roles an invite may confer. Ownership is fixed at room creation. */
export type InviteRole = 'member' | 'observer';

export interface InviteLink {
  /** Present when the link names the room; the join answer carries it anyway. */
  roomId: string | null;
  code: string;
}

export interface IssuedInvite {
  code: string;
  role: InviteRole;
  expiresAt: string;
}

export interface JoinedIdentity {
  room: Room;
  sponsor: SponsorIdentity;
  membership: Membership;
  token: string;
  scopedToken: Token;
}

function parseRole(value: unknown): InviteRole {
  if (value === 'member' || value === 'observer') return value;
  throw new Error(`invite: expected role member or observer, got ${String(value)}`);
}

export function readStoredSession(storage: KeyValueStorage): StoredSession | null {
  try {
    const raw = storage.getItem(SESSION_KEY);
    if (raw === null) return null;
    const record = asRecord(JSON.parse(raw), 'stored session');
    return {
      roomId: asString(record['roomId'], 'stored roomId'),
      token: asString(record['token'], 'stored token'),
    };
  } catch {
    return null;
  }
}

export function writeStoredSession(storage: KeyValueStorage, session: StoredSession): void {
  try {
    storage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage can be unavailable (private mode); the tab then boots its own room.
  }
}

export function clearStoredSession(storage: KeyValueStorage): void {
  try {
    if (storage.removeItem !== undefined) {
      storage.removeItem(SESSION_KEY);
      return;
    }
    // No `removeItem` (a test double): an empty value reads back as no session.
    storage.setItem(SESSION_KEY, '');
  } catch {
    // Nothing to clear.
  }
}

/**
 * Reads the invite a link carries. A `token` parameter is never read, so a link
 * that still contains one (an old bookmark, a pasted URL) joins nobody: the only
 * way in is a code, and the only token that survives is the one this browser was
 * given.
 */
export function readInviteLink(search: string): InviteLink | null {
  const params = new URLSearchParams(search);
  const code = params.get('invite');
  if (code === null || code.length === 0) return null;
  const roomId = params.get('room');
  return { roomId: roomId === null || roomId.length === 0 ? null : roomId, code };
}

/**
 * The link "Invite teammate" copies. It carries the room and the code and nothing
 * else: `token` is deleted rather than merely not set, so a page that was opened
 * with a legacy token link cannot have that token copied forward.
 */
export function inviteLink(base: string, roomId: string, code: string): string {
  const url = new URL(base);
  url.searchParams.set('room', roomId);
  url.searchParams.set('invite', code);
  url.searchParams.delete('token');
  return url.toString();
}

/** The same page with every join parameter removed, so a reload does not re-join. */
export function withoutJoinParams(href: string): string {
  const url = new URL(href);
  url.searchParams.delete('invite');
  url.searchParams.delete('room');
  url.searchParams.delete('token');
  return url.toString();
}

/** Mints a single-use code for the role the owner chose. No token is involved. */
export async function createInvite(options: {
  origin: string;
  roomId: string;
  token: string;
  role: InviteRole;
  fetchImpl: FetchLike;
}): Promise<IssuedInvite> {
  const issued = asRecord(
    await call(options.fetchImpl, options.origin, 'POST', `/rooms/${options.roomId}/invites`, {
      token: options.token,
      body: { role: options.role },
      what: 'create an invite',
    }),
    'invite',
  );
  return {
    code: asString(issued['code'], 'invite code'),
    role: parseRole(issued['role']),
    expiresAt: asString(issued['expiresAt'], 'invite expiry'),
  };
}

/**
 * Redeems a code for this browser's own identity. The server derives the badge and
 * colour, so the newcomer cannot claim the owner's, and the token in the answer is
 * the newcomer's — the owner's token is never part of it.
 */
export async function joinRoom(options: {
  origin: string;
  code: string;
  displayName: string;
  fetchImpl: FetchLike;
}): Promise<JoinedIdentity> {
  const joined = asRecord(
    await call(options.fetchImpl, options.origin, 'POST', `/invites/${encodeURIComponent(options.code)}/join`, {
      body: { displayName: options.displayName },
      what: 'join this room',
    }),
    'join',
  );
  return {
    room: RoomSchema.parse(joined['room']),
    sponsor: Sponsor.parse(joined['sponsor']),
    membership: RoomMembership.parse(joined['membership']),
    token: asString(joined['token'], 'join token'),
    scopedToken: ScopedToken.parse(joined['scopedToken']),
  };
}

/**
 * Redeeming a code replaces whatever identity this browser held: the newcomer is
 * the person who just named themselves, not the owner whose board they opened.
 */
export function adoptJoinedIdentity(
  storage: KeyValueStorage,
  joined: JoinedIdentity,
): StoredSession {
  const session: StoredSession = { roomId: joined.room.id, token: joined.token };
  writeStoredSession(storage, session);
  return session;
}

/**
 * What an agent asks for. The server refuses a token that exceeds its sponsor's
 * role, so this is intersected with the human's own scopes before it is sent: an
 * observer's agent is read-only because the observer is, not because it asked.
 */
const AGENT_SCOPES = [
  'room:read',
  'object:read',
  'object:write',
  'revision:propose',
  'review:request',
] as const;

export function agentScopesFor(humanScopes: readonly string[]): string[] {
  return AGENT_SCOPES.filter((scope) => humanScopes.includes(scope));
}

/** `Alex Rivera` -> `Alex's Agent`; the label names the human the agent acts for. */
export function agentLabelFor(displayName: string): string {
  const first = displayName.trim().split(/\s+/)[0];
  return first === undefined || first.length === 0 ? 'Your Agent' : `${first}'s Agent`;
}

export interface MintedAgent {
  /** The bearer, shown once. This is the only place it exists. */
  bearer: string;
  token: Token;
  session: AgentSession;
}

/**
 * The Connect My Agent action, and the only caller of the token route. A page load
 * never reaches this: the human clicks, picks a label, and only then does a live
 * token exist — so refreshing the board mints nothing.
 */
export async function mintAgentToken(options: {
  origin: string;
  roomId: string;
  token: string;
  agentLabel: string;
  scopes: readonly string[];
  fetchImpl: FetchLike;
}): Promise<MintedAgent> {
  const issued = asRecord(
    await call(options.fetchImpl, options.origin, 'POST', `/rooms/${options.roomId}/tokens`, {
      token: options.token,
      body: { agentLabel: options.agentLabel, scopes: options.scopes },
      what: 'connect an agent',
    }),
    'agent token',
  );
  return {
    bearer: asString(issued['token'], 'agent token'),
    token: ScopedToken.parse(issued['scopedToken']),
    session: AgentSession.parse(issued['agentSession']),
  };
}
