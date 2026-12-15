/**
 * Streamable HTTP transport: JSON-RPC 2.0 over POST, bearer auth at the edge.
 *
 * The unauthenticated case never reaches the tool registry; the authenticated
 * case completes a real MCP handshake with the official client transport.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHttpServer } from "../src/http.js";
import type { McpServerConfig } from "../src/config.js";
import { ROOM_A, startMockRoomServer, type MockRoomServer } from "../src/testing/fixture-room-server.js";
import { ALL_SCOPES, envelopeOf, TEST_SECRET, tokenFor } from "./harness.js";

let roomServer: MockRoomServer;
let httpServer: Server;
let baseUrl: string;

beforeAll(async () => {
  roomServer = await startMockRoomServer();
  const config: McpServerConfig = {
    serverUrl: roomServer.url,
    tokenSecret: TEST_SECRET,
    requestTimeoutMs: 5_000,
    http: { host: "127.0.0.1", port: 0, path: "/mcp" },
  };
  httpServer = createHttpServer(config, createServer());
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    httpServer.closeAllConnections();
    httpServer.close(() => resolve());
  });
  await roomServer.close();
});

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}

describe("edge authentication", () => {
  it("answers 401 with a JSON-RPC error when no bearer token is present", async () => {
    const response = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    const body = (await response.json()) as { jsonrpc: string; error: { code: number; message: string } };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error.code).toBe(-32001);
    expect(body.error.message).toMatch(/token/i);
  });

  it("answers 401 for an expired token", async () => {
    const response = await post(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { authorization: `Bearer ${tokenFor(ROOM_A, ALL_SCOPES, { ttlSeconds: -5 })}` },
    );
    expect(response.status).toBe(401);
  });

  it("answers 405 for a non-POST method and 404 for an unknown path", async () => {
    const get = await fetch(`${baseUrl}/mcp`, { headers: { authorization: "Bearer kiln_v1.a.b" } });
    expect(get.status).toBe(405);

    const unknown = await fetch(`${baseUrl}/nope`, { method: "POST", body: "{}" });
    expect(unknown.status).toBe(404);
  });
});

describe("authenticated JSON-RPC session", () => {
  it("completes initialize, lists tools and reads the token's room", async () => {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${tokenFor(ROOM_A, ALL_SCOPES)}` } },
    });
    const client = new Client({ name: "http-e2e-client", version: "0.0.0" });
    await client.connect(transport);

    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toContain("read_room");

      const result = await client.callTool({ name: "read_room", arguments: {} });
      const envelope = envelopeOf(result);
      expect(envelope["ok"]).toBe(true);
      expect(envelope["roomId"]).toBe(ROOM_A);

      const denied = await client.callTool({ name: "read_room", arguments: { roomId: "room-beta" } });
      expect((denied as { isError?: boolean }).isError).toBe(true);
    } finally {
      await client.close();
    }
  });
});
