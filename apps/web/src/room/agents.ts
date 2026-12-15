import { AgentSessionId, Sponsor, type Scope } from '@kiln/protocol';
import { asRecord, call, type FetchLike } from './http';

/**
 * One connected agent as the owner's panel shows it: what it is called, whom it
 * acts for, what it may do, and whether its credential is still live.
 *
 * These are read from the authority, never derived locally: `active` is the
 * server's answer about live token rows, so a revoked session cannot look
 * connected because this tab kept a stale copy.
 */
export interface ConnectedAgentRow {
  agentSessionId: AgentSessionId;
  label: string;
  sponsor: Sponsor;
  startedAt: string;
  scopes: Scope[];
  issuedAt: string | null;
  expiresAt: string | null;
  liveTokens: number;
  active: boolean;
}

export interface ConnectedAgents {
  roomId: string;
  agents: ConnectedAgentRow[];
}

function parseRow(value: unknown): ConnectedAgentRow {
  const row = asRecord(value, 'connected agent');
  const scopes = Array.isArray(row['scopes']) ? row['scopes'] : [];
  const nullableString = (field: unknown, what: string): string | null => {
    if (field === null || field === undefined) return null;
    if (typeof field !== 'string') throw new Error(`connected agent: ${what} was not a timestamp`);
    return field;
  };
  return {
    agentSessionId: AgentSessionId.parse(row['agentSessionId']),
    label: typeof row['label'] === 'string' ? row['label'] : 'unlabelled agent',
    sponsor: Sponsor.parse(row['sponsor']),
    startedAt: nullableString(row['startedAt'], 'startedAt') ?? '',
    scopes: scopes.filter((scope): scope is Scope => typeof scope === 'string') as Scope[],
    issuedAt: nullableString(row['issuedAt'], 'issuedAt'),
    expiresAt: nullableString(row['expiresAt'], 'expiresAt'),
    liveTokens: typeof row['liveTokens'] === 'number' ? row['liveTokens'] : 0,
    active: row['active'] === true,
  };
}

/** `GET /rooms/:id/agents`: the owner's connected-agents panel. */
export async function listConnectedAgents(options: {
  origin: string;
  roomId: string;
  token: string;
  fetchImpl: FetchLike;
}): Promise<ConnectedAgents> {
  const body = asRecord(
    await call(options.fetchImpl, options.origin, 'GET', `/rooms/${options.roomId}/agents`, {
      token: options.token,
      what: 'list connected agents',
    }),
    'connected agents',
  );
  const agents = Array.isArray(body['agents']) ? body['agents'] : [];
  return {
    roomId: typeof body['roomId'] === 'string' ? body['roomId'] : options.roomId,
    agents: agents.map(parseRow),
  };
}

export interface RevokedAgent {
  agentSessionId: AgentSessionId;
  revokedAt: string;
  revokedTokens: number;
}

/** `DELETE /rooms/:id/agents/:agentSessionId`: cuts the credential off at the source. */
export async function revokeConnectedAgent(options: {
  origin: string;
  roomId: string;
  token: string;
  agentSessionId: string;
  fetchImpl: FetchLike;
}): Promise<RevokedAgent> {
  const body = asRecord(
    await call(
      options.fetchImpl,
      options.origin,
      'DELETE',
      `/rooms/${options.roomId}/agents/${encodeURIComponent(options.agentSessionId)}`,
      { token: options.token, what: 'revoke this agent' },
    ),
    'revoked agent',
  );
  return {
    agentSessionId: AgentSessionId.parse(body['agentSessionId']),
    revokedAt: typeof body['revokedAt'] === 'string' ? body['revokedAt'] : '',
    revokedTokens: typeof body['revokedTokens'] === 'number' ? body['revokedTokens'] : 0,
  };
}

/**
 * The list after a revoke, computed the way the server will answer: a revoked
 * session is dropped rather than kept with `active: false`, because the panel's
 * promise is that a revoked agent disappears from it.
 */
export function withoutRevoked(
  agents: readonly ConnectedAgentRow[],
  agentSessionId: string,
): ConnectedAgentRow[] {
  return agents.filter((agent) => agent.agentSessionId !== agentSessionId);
}
