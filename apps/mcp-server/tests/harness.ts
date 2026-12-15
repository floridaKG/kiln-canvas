/**
 * Test harness: a real MCP client over an in-memory transport, talking to a real
 * MCP server whose RoomClient is an HTTP client pointed at the mock room server.
 * Nothing in the auth/scope path is stubbed except the clock and the token.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { mintDevToken } from "../src/auth/dev-token.js";
import type { KilnScope } from "../src/auth/claims.js";
import { HmacTokenVerifier } from "../src/auth/token.js";
import { HttpRoomClient } from "../src/kiln/client.js";
import { createKilnServer } from "../src/server.js";

export const TEST_SECRET = "test-secret-not-a-real-key";

export interface ConnectOptions {
  roomServerUrl: string;
  /** Raw token handed to the server; omit for a session with no credential. */
  token?: string | null;
  now?: () => number;
}

export interface TestSession {
  client: Client;
  server: McpServer;
  close: () => Promise<void>;
}

export async function connectSession(options: ConnectOptions): Promise<TestSession> {
  const client = new HttpRoomClient({ baseUrl: options.roomServerUrl, timeoutMs: 5_000 });
  const verifier = new HmacTokenVerifier({
    secret: TEST_SECRET,
    ...(options.now ? { now: options.now } : {}),
  });
  const server = createKilnServer({
    client,
    verifier,
    token: () => options.token ?? null,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: "kiln-test-client", version: "0.0.0" });
  await Promise.all([mcpClient.connect(clientTransport), server.connect(serverTransport)]);

  return {
    client: mcpClient,
    server,
    close: async () => {
      await mcpClient.close();
      await server.close();
    },
  };
}

export function tokenFor(
  roomId: string,
  scopes: readonly KilnScope[],
  options: { sponsorId?: string; ttlSeconds?: number; now?: number } = {},
): string {
  return mintDevToken({
    sponsorId: options.sponsorId ?? "sponsor-ada",
    roomId,
    scopes,
    secret: TEST_SECRET,
    ttlSeconds: options.ttlSeconds ?? 3600,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
}

interface AnyToolResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
  structuredContent?: unknown;
}

/** Parses the JSON envelope out of a CallToolResult text block. */
export function envelopeOf(result: unknown): Record<string, unknown> {
  const blocks = (result as AnyToolResult).content;
  const first = blocks?.[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") {
    throw new Error(`expected a text content block, got ${JSON.stringify(blocks)}`);
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

export function errorOf(result: unknown): { code: string; message: string; details?: Record<string, unknown> } {
  const envelope = envelopeOf(result);
  if (envelope["ok"] !== false) {
    throw new Error(`expected an error envelope, got ${JSON.stringify(envelope)}`);
  }
  return envelope["error"] as { code: string; message: string; details?: Record<string, unknown> };
}

export const ALL_READ_SCOPES: readonly KilnScope[] = ["room:read", "review:request", "export:read"];
export const ALL_SCOPES: readonly KilnScope[] = ["room:read", "room:write", "review:request", "export:read"];
