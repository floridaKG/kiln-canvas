import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mintDevToken } from "../src/auth/dev-token.js";
import { createHttpServer } from "../src/http.js";
import { ROOM_A, startFixtureRoomServer, type FixtureRoomServer } from "../src/testing/fixture-room-server.js";
import { ALL_SCOPES, TEST_SECRET } from "./harness.js";

/**
 * The HTTP transport is exercised as a real server on a real socket with a real
 * MCP client, so "it works over stdio" can never stand in for "it works over HTTP".
 */
describe("streamable http transport", () => {
  let roomServer: FixtureRoomServer;
  let httpServer: ReturnType<typeof createServer>;
  let url: string;
  let token: string;

  beforeEach(async () => {
    roomServer = await startFixtureRoomServer({ secret: TEST_SECRET });
    token = mintDevToken({
      sponsorId: "spn_ada1",
      roomId: ROOM_A,
      scopes: ALL_SCOPES,
      secret: TEST_SECRET,
    });

    httpServer = createHttpServer(
      {
        serverUrl: roomServer.url,
        tokenSecret: TEST_SECRET,
        tokenVerification: "hmac",
        requestTimeoutMs: 5000,
        http: { host: "127.0.0.1", port: 0, path: "/mcp" },
      },
      createServer(),
    );
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;
  });

  afterEach(async () => {
    httpServer.closeAllConnections();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await roomServer.close();
  });

  const connect = async (bearer: string): Promise<Client> => {
    const client = new Client({ name: "kiln-http-test", version: "0.0.0" }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    });
    await client.connect(transport);
    return client;
  };

  it("refuses a request with no bearer token", async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } },
      }),
    });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error?: { code?: number } };
    expect(body.error?.code).toBe(-32001);
  });

  it("refuses a forged bearer token", async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer kiln_v1.forged.signature",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(401);
  });

  it("completes a real handshake and lists the fourteen tools", async () => {
    const client = await connect(token);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(14);
    } finally {
      await client.close();
    }
  });

  it("serves a scoped tool call over HTTP", async () => {
    const client = await connect(token);
    try {
      const result = (await client.callTool({ name: "read_room", arguments: { roomId: ROOM_A } })) as {
        isError?: boolean;
        content: Array<{ text?: string }>;
      };
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toContain(ROOM_A);
      expect(roomServer.requests.every((request) => request.roomId === ROOM_A)).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("does not leak a session between two sponsors' requests", async () => {
    const tokenA = token;
    const tokenB = mintDevToken({
      sponsorId: "spn_bob1",
      roomId: "room_bravo2",
      scopes: ALL_SCOPES,
      secret: TEST_SECRET,
    });
    const clientA = await connect(tokenA);
    const clientB = await connect(tokenB);
    try {
      const resultA = (await clientA.callTool({ name: "read_room", arguments: { roomId: ROOM_A } })) as {
        content: Array<{ text?: string }>;
      };
      const resultB = (await clientB.callTool({ name: "read_room", arguments: { roomId: "room_bravo2" } })) as {
        content: Array<{ text?: string }>;
      };
      expect(resultA.content[0]?.text).toContain(ROOM_A);
      expect(resultA.content[0]?.text).not.toContain("room_bravo2");
      expect(resultB.content[0]?.text).toContain("room_bravo2");
    } finally {
      await clientA.close();
      await clientB.close();
    }
  });
});
