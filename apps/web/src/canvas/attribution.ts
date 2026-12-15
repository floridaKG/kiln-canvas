import type { ActorIdentity, AgentSession, PresenceEntry, Sponsor } from '@kiln/protocol';

/**
 * Who did this, resolved for display. A human is just their sponsor. An agent is
 * always its sponsor *plus* the named session it acted as: crediting the sponsor
 * alone would present an agent's work as the human's own.
 */
export interface Attribution {
  sponsorId: string;
  /** Sponsor display name — the person credited for the work. */
  displayName: string;
  color: string;
  badge: string;
  initials: string;
  kind: 'human' | 'agent';
  /** Session label for an agent (`Alex's Agent`); null for a human. */
  agentLabel: string | null;
  agentSessionId: string | null;
  /** Stable key for lists: the same agent session groups together. */
  key: string;
}

export function initialsOf(displayName: string): string {
  return displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

/** Session labels, keyed by agent session id. */
export type AgentLabelMap = ReadonlyMap<string, string>;

export function agentLabelsFrom(sessions: readonly AgentSession[]): AgentLabelMap {
  return new Map(sessions.map((session) => [String(session.id), session.agentLabel]));
}

const UNKNOWN_SPONSOR = '#46505f';

/**
 * Resolves an actor to its display attribution. An agent with no known session
 * label still renders as an agent — it names the session id rather than falling
 * back to a bare "agent" or, worse, to the sponsor's own voice.
 */
export function attributionOf(
  actor: ActorIdentity,
  sponsors: readonly Sponsor[],
  agentLabels: AgentLabelMap = new Map(),
): Attribution {
  const sponsor = sponsors.find((candidate) => candidate.id === actor.sponsorId);
  const displayName = sponsor?.displayName ?? 'Unknown sponsor';
  const color = sponsor?.color ?? UNKNOWN_SPONSOR;
  const badge = sponsor?.badge ?? 'unknown';
  const initials = initialsOf(displayName);

  if (actor.kind === 'human') {
    return {
      sponsorId: String(actor.sponsorId),
      displayName,
      color,
      badge,
      initials,
      kind: 'human',
      agentLabel: null,
      agentSessionId: null,
      key: `human:${actor.sponsorId}`,
    };
  }

  const sessionId = String(actor.agentSessionId);
  return {
    sponsorId: String(actor.sponsorId),
    displayName,
    color,
    badge,
    initials,
    kind: 'agent',
    // Another browser only knows the session id, so the fallback still names the
    // sponsor's agent rather than inventing an unrelated "Agent abc123".
    agentLabel: agentLabels.get(sessionId) ?? `${displayName.split(/\s+/)[0] ?? 'Unknown'}'s agent`,
    agentSessionId: sessionId,
    key: `agent:${sessionId}`,
  };
}

/** The text an attribution renders as, e.g. `Alex Rivera · Alex's Agent`. */
export function attributionText(attribution: Attribution): string {
  return attribution.kind === 'agent'
    ? `${attribution.displayName} · ${attribution.agentLabel ?? 'agent'}`
    : attribution.displayName;
}

export interface PresenceGroup {
  sponsorId: string;
  displayName: string;
  color: string;
  badge: string;
  initials: string;
  /** The human sponsor, when that person is present in their own right. */
  human: Attribution | null;
  /** That sponsor's own agents, subordinate to the human. */
  agents: Attribution[];
}

/**
 * Groups presence into sponsor + their agents. A human and their agent share one
 * colour and one row, so the pair reads as one person working with their agent,
 * while two different sponsors' agents can never be confused: they sit under
 * different names and colours.
 */
export function groupPresence(
  presence: readonly PresenceEntry[],
  sponsors: readonly Sponsor[],
  agentLabels: AgentLabelMap = new Map(),
): PresenceGroup[] {
  const groups = new Map<string, PresenceGroup>();
  for (const entry of presence) {
    const attribution = attributionOf(entry.actor, sponsors, agentLabels);
    const existing = groups.get(attribution.sponsorId);
    if (existing === undefined) {
      groups.set(attribution.sponsorId, {
        sponsorId: attribution.sponsorId,
        displayName: attribution.displayName,
        color: attribution.color,
        badge: attribution.badge,
        initials: attribution.initials,
        human: attribution.kind === 'human' ? attribution : null,
        agents: attribution.kind === 'agent' ? [attribution] : [],
      });
      continue;
    }
    if (attribution.kind === 'human') {
      existing.human = attribution;
    } else if (!existing.agents.some((agent) => agent.agentSessionId === attribution.agentSessionId)) {
      existing.agents.push(attribution);
    }
  }
  return [...groups.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}
