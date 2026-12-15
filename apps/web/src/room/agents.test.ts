import { describe, expect, it } from 'vitest';
import { listConnectedAgents, revokeConnectedAgent, withoutRevoked } from './agents';
import type { FetchLike } from './http';

const ROOM = 'room_kiln01';
const SPONSOR = {
  id: 'spn_alex01',
  displayName: 'Alex Rivera',
  color: '#2f5d8a',
  badge: 'alex-1',
};
const LIVE = {
  agentSessionId: 'ags_live01',
  label: "Maya's Agent",
  sponsor: SPONSOR,
  startedAt: '2026-12-15T10:00:00.000Z',
  scopes: ['room:read', 'object:read', 'revision:propose'],
  issuedAt: '2026-12-15T10:00:00.000Z',
  expiresAt: '2026-12-15T22:00:00.000Z',
  liveTokens: 1,
  active: true,
};
const REVOKED = {
  ...LIVE,
  agentSessionId: 'ags_gone01',
  label: 'old agent',
  scopes: [],
  issuedAt: null,
  expiresAt: null,
  liveTokens: 0,
  active: false,
};

/** A stub transport that records the request and answers with one body. */
function stub(status: number, body: unknown): { fetchImpl: FetchLike; seen: Array<{ url: string; method?: string }> } {
  const seen: Array<{ url: string; method?: string }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    seen.push({ url, method: init?.method });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, seen };
}

describe('listing connected agents', () => {
  it('reads the owner panel route and parses each row', async () => {
    const { fetchImpl, seen } = stub(200, { roomId: ROOM, agents: [LIVE, REVOKED] });
    const list = await listConnectedAgents({ origin: '', roomId: ROOM, token: 't', fetchImpl });
    expect(seen[0]).toEqual({ url: `/rooms/${ROOM}/agents`, method: 'GET' });
    expect(list.agents).toHaveLength(2);
    expect(list.agents[0]?.label).toBe("Maya's Agent");
    expect(list.agents[0]?.active).toBe(true);
    expect(list.agents[1]?.active).toBe(false);
    expect(list.agents[1]?.scopes).toEqual([]);
  });

  it('surfaces the server’s refusal rather than pretending the panel is empty', async () => {
    const { fetchImpl } = stub(403, { code: 'forbidden', message: 'only the owner can list connected agents' });
    await expect(
      listConnectedAgents({ origin: '', roomId: ROOM, token: 't', fetchImpl }),
    ).rejects.toThrow(/only the owner/);
  });
});

describe('revoking a connected agent', () => {
  it('deletes the session route and returns the receipt', async () => {
    const { fetchImpl, seen } = stub(200, {
      agentSessionId: 'ags_live01',
      revokedAt: '2026-12-15T11:00:00.000Z',
      revokedTokens: 1,
    });
    const receipt = await revokeConnectedAgent({
      origin: '',
      roomId: ROOM,
      token: 't',
      agentSessionId: 'ags_live01',
      fetchImpl,
    });
    expect(seen[0]).toEqual({ url: `/rooms/${ROOM}/agents/ags_live01`, method: 'DELETE' });
    expect(receipt.revokedTokens).toBe(1);
  });

  it('the row disappears from the list after the revoke', async () => {
    const { fetchImpl } = stub(200, {
      agentSessionId: 'ags_live01',
      revokedAt: '2026-12-15T11:00:00.000Z',
      revokedTokens: 1,
    });
    const before = await listConnectedAgents({
      origin: '',
      roomId: ROOM,
      token: 't',
      fetchImpl: stub(200, { roomId: ROOM, agents: [LIVE, REVOKED] }).fetchImpl,
    });
    await revokeConnectedAgent({
      origin: '',
      roomId: ROOM,
      token: 't',
      agentSessionId: 'ags_live01',
      fetchImpl,
    });
    const after = withoutRevoked(before.agents, 'ags_live01');
    expect(after.map((agent) => agent.agentSessionId)).toEqual(['ags_gone01']);
  });
});
