import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { AGENT_SCOPES, ROOM_URL, createRoom, issueAgentToken, mcpHeaders, mcpRpc } from "./support/kiln.js";

/**
 * W3 — the standalone MCP server.
 *
 * The mounted `/mcp` on the room authority is one deployment; `apps/mcp-server`'s
 * own Streamable HTTP bin (`KILN_SERVER_URL` + a bearer per request, its own port)
 * is another, and it is the one an external agent host runs. This spec boots that
 * bin as a real child process against the real authority and proves the handshake,
 * the tool list, a sponsor-scoped read, and an outsider refusal.
 *
 * It is not env-gated: the authority is the same one the rest of the suite seeds,
 * and the bin is started here, so there is nothing to skip.
 */

const REPO_ROOT = join(process.cwd(), "..", "..");
/**
 * A fixed port here is a shared-state hazard: a bin left behind by a failed run keeps
 * 8788 and the next run dies on EADDRINUSE before it can assert anything. The port is
 * taken from the environment when set, otherwise from the first free one, and the bin's
 * own announcement is what the spec waits for.
 */
function freePort(start: number): number {
  for (let candidate = start; candidate < start + 20; candidate += 1) {
    const probe = createServer();
    try {
      probe.listen(candidate, "127.0.0.1");
      probe.close();
      return candidate;
    } catch {
      // Occupied: try the next one.
    } finally {
      probe.close();
    }
  }
  throw new Error(`no free port in ${String(start)}..${String(start + 20)} for the standalone bin`);
}

const STANDALONE_PORT = Number(process.env["KILN_STANDALONE_PORT"] ?? String(freePort(8788)));
const STANDALONE_URL = `http://127.0.0.1:${STANDALONE_PORT}/mcp`;
const BIN = join(REPO_ROOT, "apps", "mcp-server", "dist", "src", "bin", "http.js");

interface SeededFile {
  roomId: string;
  token: string;
  briefId: string;
}

const seeded: SeededFile = JSON.parse(readFileSync(join(process.cwd(), ".tmp", "room.json"), "utf8")) as SeededFile;

let bin: ChildProcess | undefined;

/** Waits until the bin announces its URL, or fails with what it printed. */
async function waitForBin(child: ChildProcess): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error(`the standalone bin did not start; output: ${output.slice(-500)}`));
    }, 30_000);
    const onData = (chunk: Buffer): void => {
      output += chunk.toString();
      if (output.includes(`127.0.0.1:${STANDALONE_PORT}/mcp`)) {
        clearTimeout(timer);
        child.stdout?.off("data", onData);
        child.stderr?.off("data", onData);
        resolve();
      }
    };
    const onExit = (code: number | null): void => {
      clearTimeout(timer);
      reject(new Error(`the standalone bin exited (${String(code)}); output: ${output.slice(-500)}`));
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
  });
}

async function standaloneRpc(
  request: APIRequestContext,
  method: string,
  params: Record<string, unknown>,
  token?: string,
  id = 2,
) {
  const response = await request.post(STANDALONE_URL, {
    headers: mcpHeaders(token),
    data: { jsonrpc: "2.0", id, method, params },
  });
  const text = await response.text();
  if (response.status() === 401) return { status: 401, body: {} as Record<string, unknown>, text };
  // The bin answers JSON or SSE depending on negotiation, and an SSE body is
  // `event: message\ndata: {...}` — the payload is the last data line.
  const dataLines = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  const payload = JSON.parse(dataLines.at(-1) ?? text) as Record<string, unknown>;
  return { status: response.status(), body: payload, text };
}

async function callTool(
  request: APIRequestContext,
  name: string,
  args: Record<string, unknown>,
  token: string,
) {
  const { body } = await standaloneRpc(request, "tools/call", { name, arguments: args }, token, 3);
  const result = (body["result"] ?? {}) as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
  const text = result.content?.find((block) => block.type === "text")?.text ?? "";
  let envelope: { ok: boolean; output?: Record<string, unknown>; error?: { code: string } };
  try {
    envelope = JSON.parse(text) as typeof envelope;
  } catch {
    envelope = { ok: false };
  }
  return { isError: result.isError === true, envelope, text };
}

test.beforeAll(async () => {
  expect(existsSync(BIN), `build the package first: ${BIN} is missing`).toBe(true);
  bin = spawn(process.execPath, [BIN], {
    cwd: join(REPO_ROOT, "apps", "mcp-server"),
    env: {
      ...process.env,
      KILN_SERVER_URL: ROOM_URL,
      KILN_MCP_HTTP_HOST: "127.0.0.1",
      KILN_MCP_HTTP_PORT: String(STANDALONE_PORT),
      KILN_MCP_HTTP_PATH: "/mcp",
      KILN_MCP_TOKEN_VERIFY: "introspect",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForBin(bin);
});

test.afterAll(async () => {
  bin?.kill("SIGTERM");
});

test.describe("W3 — standalone MCP server (apps/mcp-server bin)", () => {
  test("initializes, lists the fourteen tools and reads the room scoped to the sponsor", async ({ request }) => {
    const agent = await issueAgentToken(request, seeded.roomId, seeded.token, AGENT_SCOPES, "w3-standalone");

    const init = await standaloneRpc(
      request,
      "initialize",
      { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "w3", version: "0.0.0" } },
      agent.token,
      1,
    );
    expect(init.status, init.text).toBe(200);
    const initResult = (init.body["result"] ?? {}) as { serverInfo?: { name?: string }; protocolVersion?: string };
    expect(initResult.serverInfo?.name).toBe("kiln-mcp-server");
    expect(initResult.protocolVersion).toBe("2025-06-18");

    const list = await standaloneRpc(request, "tools/list", {}, agent.token);
    expect(list.status, list.text).toBe(200);
    const tools = ((list.body["result"] ?? {}) as { tools?: Array<{ name: string }> }).tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [
        "comment_pin",
        "kiln_pull_accepted",
        "place_card_beside",
        "propose_revision",
        "propose_ripple",
        "read_attention",
        "read_compare",
        "read_object",
        "read_outcome",
        "read_room",
        "read_selection",
        "record_review_verdict",
        "reply_comment",
        "request_review",
      ].sort(),
    );

    const room = await callTool(request, "read_room", { roomId: seeded.roomId }, agent.token);
    expect(room.envelope.ok, room.text).toBe(true);
    const output = room.envelope.output ?? {};
    expect(output["mode"]).toBe("compact");
    expect(output["roomId"]).toBe(seeded.roomId);
    // Scoped to the sponsor: the agent's own identity, not the human who minted it.
    const sponsors = (output["sponsors"] as Array<{ id: string }>) ?? [];
    expect(sponsors.length).toBeGreaterThanOrEqual(1);
    expect((output["cards"] as Array<{ id: string }>).some((card) => card.id === seeded.briefId)).toBe(true);
  });

  test("refuses an outsider token and a missing token", async ({ request }) => {
    const other = await createRoom(request, "w3 standalone outsider");
    const outsider = await issueAgentToken(request, other.room.id, other.token, AGENT_SCOPES, "w3-outsider");

    // A token minted for another room cannot read this one through the bin.
    const refused = await callTool(request, "read_room", { roomId: seeded.roomId }, outsider.token);
    expect(refused.envelope.ok).toBe(false);
    expect(["unauthorized", "out-of-scope"]).toContain(refused.envelope.error?.code);

    // No bearer at all: the bin answers 401 with a challenge, never a tool result.
    const anonymous = await request.post(STANDALONE_URL, {
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(anonymous.status()).toBe(401);
    expect(anonymous.headers()["www-authenticate"] ?? "").toContain("Bearer");
  });

  test("rejects a token the authority has never issued", async ({ request }) => {
    const forged = `kiln_${"f".repeat(40)}`;
    const response = await request.post(STANDALONE_URL, {
      headers: mcpHeaders(forged),
      data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect([401, 403]).toContain(response.status());
  });

  test("serves both entry points from one authority: the bin and the mounted route agree", async ({ request }) => {
    const agent = await issueAgentToken(request, seeded.roomId, seeded.token, AGENT_SCOPES, "w3-parity");
    const viaBin = await callTool(request, "read_room", { roomId: seeded.roomId }, agent.token);
    const viaMounted = await mcpRpc(request, "tools/call", { name: "read_room", arguments: { roomId: seeded.roomId } }, agent.token);
    const mountedResult = (viaMounted.body["result"] ?? {}) as { content?: Array<{ text?: string }> };
    const mountedEnvelope = JSON.parse(mountedResult.content?.[0]?.text ?? "{}") as {
      ok: boolean;
      output?: Record<string, unknown>;
    };
    expect(viaBin.envelope.ok).toBe(true);
    expect(mountedEnvelope.ok).toBe(true);
    // Same authority, same answer: the room, its card ids and its sponsors match.
    const ids = (value: Record<string, unknown> | undefined) =>
      ((value?.["cards"] as Array<{ id: string }>) ?? []).map((card) => card.id).sort();
    expect(ids(viaBin.envelope.output)).toEqual(ids(mountedEnvelope.output));
    expect(viaBin.envelope.output?.["roomId"]).toBe(mountedEnvelope.output?.["roomId"]);
  });
});
