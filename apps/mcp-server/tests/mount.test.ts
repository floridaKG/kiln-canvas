import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mintDevToken } from "../src/auth/dev-token.js";
import { HmacTokenVerifier } from "../src/auth/token.js";
import * as publicApi from "../src/index.js";
import { createStreamableHttpHandler, type McpHttpHandler } from "../src/mount.js";
import type { CallContext, RoomClient } from "../src/kiln/client.js";
import type { McpToolName } from "@kiln/protocol";
import { ROOM_A, startFixtureRoomServer, type FixtureRoomServer } from "../src/testing/fixture-room-server.js";

const SECRET = "kiln-mount-test-secret";
const ALL = ["room:read", "object:read", "object:write", "revision:propose", "review:request"] as const;

const token = (roomId = ROOM_A) =>
  mintDevToken({ sponsorId: "spn_ada1", roomId, scopes: [...ALL], secret: SECRET });

interface Mounted {
  url: string;
  server: Server;
  close(): Promise<void>;
}

async function mount(handler: McpHttpHandler): Promise<Mounted> {
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function connect(url: string, bearer?: string): Promise<Client> {
  const client = new Client({ name: "kiln-mount-test", version: "0.0.0" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    ...(bearer === undefined ? {} : { requestInit: { headers: { authorization: `Bearer ${bearer}` } } }),
  });
  await client.connect(transport);
  return client;
}

const initializeRequest = {
  jsonrpc: "2.0" as const,
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "0" } },
};

describe("createStreamableHttpHandler — the D3 seam", () => {
  let roomServer: FixtureRoomServer | undefined;
  let mounted: Mounted | undefined;

  afterEach(async () => {
    await mounted?.close();
    await roomServer?.close();
    mounted = undefined;
    roomServer = undefined;
  });

  const roomClient = async (): Promise<RoomClient> => {
    const { HttpRoomClient } = await import("../src/kiln/client.js");
    roomServer = await startFixtureRoomServer({ secret: SECRET });
    return new HttpRoomClient({ baseUrl: roomServer.url, timeoutMs: 5000 });
  };

  it("mounts at /mcp and answers a real initialize + tools/list", async () => {
    mounted = await mount(
      createStreamableHttpHandler({
        roomClient: await roomClient(),
        verifier: new HmacTokenVerifier({ secret: SECRET }),
      }),
    );

    const client = await connect(`${mounted.url}/mcp`, token());
    try {
      expect(client.getServerVersion()?.name).toBe("kiln-mcp-server");
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(14);
      expect(tools.map((tool) => tool.name)).toContain("read_room");
    } finally {
      await client.close();
    }
  });

  it("serves a tool call through the injected store client", async () => {
    mounted = await mount(
      createStreamableHttpHandler({
        roomClient: await roomClient(),
        verifier: new HmacTokenVerifier({ secret: SECRET }),
      }),
    );

    const client = await connect(`${mounted.url}/mcp`, token());
    try {
      const result = (await client.callTool({ name: "read_room", arguments: { roomId: ROOM_A } })) as {
        isError?: boolean;
        content: Array<{ text?: string }>;
      };
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toContain(ROOM_A);
    } finally {
      await client.close();
    }
  });

  it("refuses a request with no bearer token before reading the body", async () => {
    mounted = await mount(
      createStreamableHttpHandler({
        roomClient: await roomClient(),
        verifier: new HmacTokenVerifier({ secret: SECRET }),
      }),
    );

    const response = await fetch(`${mounted.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(initializeRequest),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = (await response.json()) as { jsonrpc: string; error: { code: number } };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error.code).toBe(-32001);
  });

  it("refuses a forged token", async () => {
    mounted = await mount(
      createStreamableHttpHandler({
        roomClient: await roomClient(),
        verifier: new HmacTokenVerifier({ secret: SECRET }),
      }),
    );

    const response = await fetch(`${mounted.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer kiln_v1.forged.signature",
      },
      body: JSON.stringify(initializeRequest),
    });
    expect(response.status).toBe(401);
  });

  it("answers 404 for a path it is not mounted at, and 405 for GET", async () => {
    mounted = await mount(
      createStreamableHttpHandler({
        roomClient: await roomClient(),
        verifier: new HmacTokenVerifier({ secret: SECRET }),
        path: "/mcp",
      }),
    );

    const wrongPath = await fetch(`${mounted.url}/other`, {
      method: "POST",
      headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
      body: JSON.stringify(initializeRequest),
    });
    expect(wrongPath.status).toBe(404);

    const get = await fetch(`${mounted.url}/mcp`, {
      method: "GET",
      headers: { authorization: `Bearer ${token()}` },
    });
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });

  it("honours a custom mount path and tolerates a trailing slash", async () => {
    mounted = await mount(
      createStreamableHttpHandler({
        roomClient: await roomClient(),
        verifier: new HmacTokenVerifier({ secret: SECRET }),
        path: "/rooms/alpha/mcp",
      }),
    );

    const client = await connect(`${mounted.url}/rooms/alpha/mcp/`, token());
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(14);
    } finally {
      await client.close();
    }
  });

  it("gives the host's client the verified token on every call", async () => {
    const seen: Array<{ tool: string; roomId: string; sponsorId: string }> = [];
    const recordingClient: RoomClient = {
      async callTool(name: McpToolName, input: unknown, ctx: CallContext): Promise<unknown> {
        seen.push({ tool: name, roomId: ctx.token.roomId, sponsorId: ctx.token.sponsorId });
        const fixture = await roomClient();
        return fixture.callTool(name, input, ctx);
      },
    };

    mounted = await mount(
      createStreamableHttpHandler({
        roomClient: recordingClient,
        verifier: new HmacTokenVerifier({ secret: SECRET }),
      }),
    );

    const client = await connect(`${mounted.url}/mcp`, token());
    try {
      await client.callTool({ name: "read_selection", arguments: { roomId: ROOM_A, objectIds: ["obj_brief1"] } });
    } finally {
      await client.close();
    }

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ tool: "read_selection", roomId: ROOM_A, sponsorId: "spn_ada1" });
  });
});

describe("public API", () => {
  it("exports the D3 seam without starting a transport on import", () => {
    expect(typeof publicApi.createKilnServer).toBe("function");
    expect(typeof publicApi.createStreamableHttpHandler).toBe("function");
    expect(typeof publicApi.createHttpServer).toBe("function");
    expect(typeof publicApi.HmacTokenVerifier).toBe("function");
    expect(typeof publicApi.HttpRoomClient).toBe("function");
    expect(typeof publicApi.toMcpError).toBe("function");
    expect(typeof publicApi.loadConfig).toBe("function");
    expect(publicApi.SERVER_NAME).toBe("kiln-mcp-server");
    // Importing must not install handlers or open sockets.
    expect(process.listenerCount("SIGINT")).toBe(0);
  });
});
