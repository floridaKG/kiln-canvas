import type { APIRequestContext } from "@playwright/test";

/**
 * Bootstrapping for the W1 exit gate.
 *
 * Everything here talks to the **real** room authority over HTTP: the same
 * `POST /rooms`, `POST /rooms/:roomId/cards` and `POST /rooms/:roomId/tokens`
 * routes a human would use. No fixture store, no stubbed client.
 */

// Same resolution as playwright.config.ts: KILN_ROOM_URL wins, otherwise the
// port the suite boots on (KILN_ROOM_PORT, default 8890). Hardcoding 8890 here
// meant an override port silently pointed the specs at a foreign server.
export const ROOM_URL = (
  process.env["KILN_ROOM_URL"] ?? `http://127.0.0.1:${process.env["KILN_ROOM_PORT"] ?? "8890"}`
).replace(/\/+$/, "");
// Since L04b the authority mounts the MCP handler itself at /mcp, so the gate
// proves that seam rather than a separately hosted adapter.
export const MCP_URL = process.env["KILN_MCP_HTTP_URL"] ?? `${ROOM_URL}/mcp`;

export const AGENT_SCOPES = ["room:read", "object:read", "object:write", "revision:propose", "review:request"];

export interface SeededRoom {
  roomId: string;
  ownerToken: string;
  ownerSponsorId: string;
  briefObjectId: string;
  agentToken: string;
  agentSessionId: string;
  readOnlyToken: string;
}

interface CreatedRoom {
  room: { id: string };
  sponsor: { id: string };
  token: string;
}

interface IssuedToken {
  token: string;
  agentSession: { id: string };
  /** The claims the authority attached: the token id is what a revoke removes. */
  scopedToken: { tokenId: string; scopes: string[]; expiresAt: string };
}

export async function createRoom(request: APIRequestContext, name: string): Promise<CreatedRoom> {
  const response = await request.post(`${ROOM_URL}/rooms`, {
    data: {
      name,
      owner: { displayName: "Ada Lovelace", color: "#3b82f6", badge: "ada-1" },
    },
  });
  if (!response.ok()) {
    throw new Error(`POST /rooms failed: ${response.status()} ${await response.text()}`);
  }
  return (await response.json()) as CreatedRoom;
}

export async function issueAgentToken(
  request: APIRequestContext,
  roomId: string,
  ownerToken: string,
  scopes: string[],
  agentLabel = "gate-agent",
): Promise<IssuedToken> {
  const response = await request.post(`${ROOM_URL}/rooms/${roomId}/tokens`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: { agentLabel, scopes, ttlSeconds: 3600 },
  });
  if (!response.ok()) {
    throw new Error(`POST /rooms/:id/tokens failed: ${response.status()} ${await response.text()}`);
  }
  return (await response.json()) as IssuedToken;
}

export async function createBrief(
  request: APIRequestContext,
  roomId: string,
  ownerToken: string,
  title = "W1 brief",
): Promise<{ id: string }> {
  const response = await request.post(`${ROOM_URL}/rooms/${roomId}/cards`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      content: {
        type: "brief",
        title,
        bodyMarkdown: "The shared canvas is the product.",
        goals: [{ id: "itm_goal0001", label: "Sync two browsers", done: false }],
        constraints: [],
        openQuestions: [],
      },
      x: 40,
      y: 40,
      width: 360,
      height: 240,
      zIndex: 1,
    },
  });
  if (!response.ok()) {
    throw new Error(`POST /rooms/:id/cards failed: ${response.status()} ${await response.text()}`);
  }
  return (await response.json()) as { id: string };
}

/** A room with one Brief, an agent token and a read-only token. */
export async function seedRoom(request: APIRequestContext, name: string): Promise<SeededRoom> {
  const created = await createRoom(request, name);
  const brief = await createBrief(request, created.room.id, created.token);
  const agent = await issueAgentToken(request, created.room.id, created.token, AGENT_SCOPES);
  const readOnly = await issueAgentToken(request, created.room.id, created.token, ["room:read"], "read-only");

  return {
    roomId: created.room.id,
    ownerToken: created.token,
    ownerSponsorId: created.sponsor.id,
    briefObjectId: brief.id,
    agentToken: agent.token,
    agentSessionId: agent.agentSession.id,
    readOnlyToken: readOnly.token,
  };
}

/**
 * Streamable HTTP may answer a POST with plain JSON or with an SSE stream
 * (`data: <json>`), depending on the Accept header. A real client handles both,
 * so the harness must too.
 */
async function rpcBody(response: {
  headers: () => Record<string, string>;
  text: () => Promise<string>;
}): Promise<Record<string, unknown>> {
  const contentType = response.headers()["content-type"] ?? "";
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    const frames = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trim())
      .filter(Boolean);
    const last = frames.at(-1);
    if (!last) throw new Error(`no SSE data frame in response: ${text.slice(0, 200)}`);
    return JSON.parse(last) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "kiln-e2e", version: "0.0.0" },
  },
} as const;

export function mcpHeaders(token?: string): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
  };
}

export interface RpcResult {
  status: number;
  body: Record<string, unknown>;
}

export async function mcpRpc(
  request: APIRequestContext,
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
  id = 2,
): Promise<RpcResult> {
  const response = await request.post(MCP_URL, {
    headers: mcpHeaders(token),
    data: { jsonrpc: "2.0", id, method, params },
  });
  if (response.status() === 401) {
    return { status: 401, body: (await response.json()) as Record<string, unknown> };
  }
  return { status: response.status(), body: await rpcBody(response) };
}

export async function mcpInitialize(request: APIRequestContext, token: string): Promise<Record<string, unknown>> {
  const response = await request.post(MCP_URL, { headers: mcpHeaders(token), data: INITIALIZE });
  if (!response.ok()) throw new Error(`initialize failed: ${response.status()} ${await response.text()}`);
  return rpcBody(response);
}

export interface ToolEnvelope {
  ok: boolean;
  output?: Record<string, unknown>;
  error?: { code: string; message: string; requiredScope?: string | null; retryable?: boolean };
}

export interface ToolCallResult {
  isError: boolean;
  envelope: ToolEnvelope;
  text: string;
}

export async function mcpCallTool(
  request: APIRequestContext,
  name: string,
  args: Record<string, unknown>,
  token: string,
  id = 3,
): Promise<ToolCallResult> {
  const { body } = await mcpRpc(request, "tools/call", { name, arguments: args }, token, id);
  const result = (body["result"] ?? {}) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const text = result.content?.find((block) => block.type === "text")?.text ?? "";
  let envelope: ToolEnvelope;
  try {
    envelope = JSON.parse(text) as ToolEnvelope;
  } catch {
    envelope = { ok: false, error: { code: "unparsable", message: text } };
  }
  return { isError: result.isError === true, envelope, text };
}
