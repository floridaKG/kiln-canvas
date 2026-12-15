/**
 * Test rig: a real fixture room server, a real MCP client, and one in-memory
 * transport between them. No tool call is stubbed.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Scope } from "@kiln/protocol";
import { mintDevToken } from "../src/auth/dev-token.js";
import { HmacTokenVerifier } from "../src/auth/token.js";
import { HttpRoomClient } from "../src/kiln/client.js";
import { createKilnServer } from "../src/server.js";
import {
  ROOM_A,
  SPONSOR_A,
  startFixtureRoomServer,
  type FixtureRoomServer,
} from "../src/testing/fixture-room-server.js";

/** Test-only secret. Production tokens are signed by the room server. */
export const TEST_SECRET = "kiln-test-secret-not-for-production";

export const ALL_SCOPES: Scope[] = [
  "room:read",
  "object:read",
  "object:write",
  "revision:propose",
  "review:request",
];

export interface Rig {
  readonly roomServer: FixtureRoomServer;
  readonly client: Client;
  readonly token: string;
  /** Move the shared clock forward; affects token expiry on the next call. */
  advance(ms: number): void;
  close(): Promise<void>;
}

export interface RigOptions {
  scopes?: Scope[];
  roomId?: string;
  sponsorId?: string;
  ttlSeconds?: number;
  /** Raw token override (to test malformed/foreign tokens). */
  rawToken?: string;
}

export async function createRig(options: RigOptions = {}): Promise<Rig> {
  // Anchored to the real clock, not a fixed date: the rig's token is minted with a
  // relative TTL, and any verification path that runs on the real clock (a child
  // process, the standalone bin, a test that forgets the injection) sees a fixed
  // past date as an expired token once real time passes it. `advance()` still makes
  // expiry deterministic inside a run.
  let nowMs = Date.now();
  const now = (): number => nowMs;

  const roomServer = await startFixtureRoomServer({ secret: TEST_SECRET, now });
  const token =
    options.rawToken ??
    mintDevToken({
      sponsorId: options.sponsorId ?? SPONSOR_A,
      roomId: options.roomId ?? ROOM_A,
      scopes: options.scopes ?? ALL_SCOPES,
      secret: TEST_SECRET,
      ttlSeconds: options.ttlSeconds ?? 3600,
      nowMs,
    });

  const client = new HttpRoomClient({ baseUrl: roomServer.url, timeoutMs: 5000 });
  const server = createKilnServer({
    client,
    verifier: new HmacTokenVerifier({ secret: TEST_SECRET, now }),
    token: () => token,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const mcpClient = new Client({ name: "kiln-test-client", version: "0.0.0" }, { capabilities: {} });
  await mcpClient.connect(clientTransport);

  return {
    roomServer,
    client: mcpClient,
    token,
    advance: (ms: number) => {
      nowMs += ms;
    },
    close: async () => {
      await mcpClient.close();
      await server.close();
      await roomServer.close();
    },
  };
}

export interface Envelope {
  ok: boolean;
  output?: Record<string, unknown>;
  error?: {
    code: string;
    message: string;
    retryable: boolean;
    requiredScope: string | null;
    conflict: unknown;
  };
}

export interface ToolCall {
  isError: boolean;
  envelope: Envelope;
  structuredContent?: Record<string, unknown>;
  text: string;
}

/** Calls a tool and parses the protocol envelope out of the text content. */
export async function call(
  rig: Rig,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCall> {
  const result = (await rig.client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
  };
  const text = result.content?.find((block) => block.type === "text")?.text ?? "";
  let envelope: Envelope;
  try {
    envelope = JSON.parse(text) as Envelope;
  } catch {
    // The SDK answers some refusals itself (unknown tool, schema mismatch) with a
    // JSON-RPC error rendered as text; treat those as the protocol's `invalid`.
    const code = /MCP error -32602/.test(text) ? "invalid" : "unparsable";
    envelope = { ok: false, error: { code, message: text, retryable: false, requiredScope: null, conflict: null } };
  }
  return {
    isError: result.isError === true,
    envelope,
    ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}),
    text,
  };
}
