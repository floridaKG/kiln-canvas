import {
  AgentSession,
  Card,
  Room,
  RoomSnapshot,
  ScopedToken,
  Sponsor,
  type RoomId,
} from '@kiln/protocol';
import { demoCardContents } from './demoContent';

/**
 * Creates the demo room through the real REST surface and seeds it with the three
 * cards. Nothing here is a fixture: the server assigns ids, sequences and the
 * scoped token, and every response is parsed through `@kiln/protocol` before use.
 */
export interface BootstrappedRoom {
  room: Room;
  roomId: RoomId;
  ownerToken: string;
  ownerSponsor: Sponsor;
  agentToken: string;
  agentScopedToken: ScopedToken;
  /** The session the issued agent token is bound to, including its display label. */
  agentSession: AgentSession;
  cards: Card[];
  /** Link another browser can open to join this same room. */
  joinLink: string;
}

export interface BootstrapOptions {
  /** Base origin of the room server; empty means same-origin (dev proxy). */
  origin?: string;
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new Error(`${what}: expected an object`);
  return value as Record<string, unknown>;
}

function asString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${what}: expected a non-empty string`);
  return value;
}

async function call(
  origin: string,
  method: 'GET' | 'POST',
  path: string,
  init: { token?: string; body?: unknown } = {},
): Promise<unknown> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.token !== undefined) headers['authorization'] = `Bearer ${init.token}`;
  const response = await fetch(`${origin}${path}`, {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  const parsed: unknown = text.length === 0 ? undefined : JSON.parse(text);
  if (!response.ok) {
    const detail = asRecord(parsed, 'error');
    const message = typeof detail['message'] === 'string' ? detail['message'] : `HTTP ${response.status}`;
    throw new Error(`${method} ${path}: ${message}`);
  }
  return parsed;
}

export async function bootstrapRoom(options: BootstrapOptions = {}): Promise<BootstrappedRoom> {
  const origin = options.origin ?? '';

  const created = asRecord(
    await call(origin, 'POST', '/rooms', {
      body: {
        name: 'Onboarding redesign',
        owner: { displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' },
      },
    }),
    'create room',
  );
  const room = Room.parse(created['room']);
  const ownerSponsor = Sponsor.parse(created['sponsor']);
  const ownerToken = asString(created['token'], 'create room token');
  const roomId = room.id;

  // A second human sponsor, so the presence rail and "collaborators" count are real.
  await call(origin, 'POST', `/rooms/${roomId}/members`, {
    token: ownerToken,
    body: { displayName: 'Maya Chen', color: '#a04b2a', badge: 'maya-1', role: 'member' },
  });

  // The token "Connect my agent" hands out: scoped, sponsor-bound, no promotion.
  const agent = asRecord(
    await call(origin, 'POST', `/rooms/${roomId}/tokens`, {
      token: ownerToken,
      body: {
        agentLabel: "Alex's Agent",
        scopes: ['room:read', 'object:read', 'object:write', 'revision:propose', 'review:request'],
      },
    }),
    'issue agent token',
  );
  const agentToken = asString(agent['token'], 'agent token');
  const agentScopedToken = ScopedToken.parse(agent['scopedToken']);
  // The label ("Alex's Agent") only exists on the session, so keep it: attribution
  // must name the session, never a bare "agent".
  const agentSession = AgentSession.parse(agent['agentSession']);

  const placements = [
    { x: 0, y: 40, width: 400, height: 360, zIndex: 1 },
    { x: 500, y: 0, width: 580, height: 540, zIndex: 2 },
    { x: 1160, y: 40, width: 400, height: 380, zIndex: 1 },
  ];
  const cards: Card[] = [];
  for (const [index, content] of demoCardContents().entries()) {
    const placement = placements[index] ?? placements[0];
    if (placement === undefined) continue;
    const createdCard = await call(origin, 'POST', `/rooms/${roomId}/cards`, {
      token: ownerToken,
      body: { content, ...placement },
    });
    cards.push(Card.parse(createdCard));
  }

  // An edge makes the server's staleness engine real: the brief drives the prototype.
  const [briefCard, prototypeCard] = cards;
  if (briefCard !== undefined && prototypeCard !== undefined) {
    await call(origin, 'POST', `/rooms/${roomId}/edges`, {
      token: ownerToken,
      body: {
        relation: 'drives',
        from: { kind: 'object', objectId: briefCard.id },
        to: { kind: 'object', objectId: prototypeCard.id },
        rationale: 'The brief defines what the prototype must show.',
      },
    });
  }

  return {
    room,
    roomId,
    ownerToken,
    ownerSponsor,
    agentToken,
    agentScopedToken,
    agentSession,
    cards,
    joinLink: roomLink({ roomId, token: ownerToken }),
  };
}

const SESSION_KEY = 'kiln.session.v1';

interface StoredSession {
  roomId: string;
  token: string;
}

function readStoredSession(): StoredSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    const record = asRecord(parsed, 'stored session');
    return {
      roomId: asString(record['roomId'], 'stored roomId'),
      token: asString(record['token'], 'stored token'),
    };
  } catch {
    return null;
  }
}

function writeStoredSession(session: StoredSession): void {
  try {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage can be unavailable; the tab then boots its own room.
  }
}

/**
 * A room link is `?room=<roomId>&token=<bearer>`, so a second browser (or a
 * teammate) opens the same board. Without a link the tab reuses the room it
 * already joined — stored in `localStorage`, so a refresh and a new tab both
 * land back on the same board.
 */
function readLinkSession(): StoredSession | null {
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get('room');
  const token = params.get('token');
  return roomId !== null && token !== null ? { roomId, token } : null;
}

/** The link another browser can use to join this exact room. */
export function roomLink(session: StoredSession): string {
  const url = new URL(window.location.href);
  url.searchParams.set('room', session.roomId);
  url.searchParams.set('token', session.token);
  return url.toString();
}

export type { StoredSession };

/**
 * Reuse the room this browser already joined so a refresh rejoins the same board
 * and a second tab shares it. A room that no longer resolves (server restarted
 * with a fresh database) falls back to bootstrapping a new one.
 */
export async function openRoom(options: BootstrapOptions = {}): Promise<BootstrappedRoom> {
  const origin = options.origin ?? '';
  const stored = readLinkSession() ?? readStoredSession();
  if (stored !== null) {
    try {
      const snapshot = RoomSnapshot.parse(await call(origin, 'GET', `/rooms/${stored.roomId}`, { token: stored.token }));
      const agent = await issueAgentToken(origin, snapshot.room.id, stored.token);
      const ownerSponsor =
        snapshot.sponsors.find((sponsor) => sponsor.id === snapshot.room.ownerSponsorId) ??
        snapshot.sponsors[0];
      if (ownerSponsor === undefined) throw new Error('room has no sponsors');
      writeStoredSession({ roomId: stored.roomId, token: stored.token });
      return {
        room: snapshot.room,
        roomId: snapshot.room.id,
        ownerToken: stored.token,
        ownerSponsor,
        agentToken: agent.token,
        agentScopedToken: agent.scopedToken,
        agentSession: agent.agentSession,
        cards: snapshot.cards,
        joinLink: roomLink({ roomId: stored.roomId, token: stored.token }),
      };
    } catch {
      // Fall through to a fresh bootstrap.
    }
  }
  const bootstrapped = await bootstrapRoom({ origin });
  writeStoredSession({ roomId: bootstrapped.roomId, token: bootstrapped.ownerToken });
  return bootstrapped;
}

async function issueAgentToken(
  origin: string,
  roomId: RoomId,
  ownerToken: string,
): Promise<{ token: string; scopedToken: ScopedToken; agentSession: AgentSession }> {
  const agent = asRecord(
    await call(origin, 'POST', `/rooms/${roomId}/tokens`, {
      token: ownerToken,
      body: {
        agentLabel: "Alex's Agent",
        scopes: ['room:read', 'object:read', 'object:write', 'revision:propose', 'review:request'],
      },
    }),
    'issue agent token',
  );
  return {
    token: asString(agent['token'], 'agent token'),
    scopedToken: ScopedToken.parse(agent['scopedToken']),
    agentSession: AgentSession.parse(agent['agentSession']),
  };
}
