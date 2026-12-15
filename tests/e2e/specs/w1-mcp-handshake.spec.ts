import { expect, test } from "@playwright/test";

/**
 * W1 seed: real MCP handshake against the running `apps/mcp-server` HTTP
 * transport, using Playwright's APIRequestContext.
 *
 * Enable by pointing the harness at a live server:
 *
 *   KILN_MCP_HTTP_URL=http://127.0.0.1:8788/mcp \
 *   KILN_MCP_TOKEN="Bearer kiln_v1.…" \
 *   pnpm --dir tests/e2e test
 *
 * The spec skips (with a reason) when those variables are absent, so the harness
 * stays green before L04/L06 are wired together — a skip here is never a pass.
 */

const MCP_URL = process.env["KILN_MCP_HTTP_URL"];
const MCP_TOKEN = process.env["KILN_MCP_TOKEN"];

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

/**
 * Streamable HTTP may answer a POST either with a plain JSON body or with an
 * SSE stream (`event: message` + `data: <json>`), depending on the Accept
 * header. A real client handles both, so this harness must too.
 */
async function rpcBody(response: { headers: () => Record<string, string>; text: () => Promise<string> }): Promise<Record<string, unknown>> {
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

test.describe("W1 MCP handshake", () => {
  test.skip(
    !MCP_URL || !MCP_TOKEN,
    "set KILN_MCP_HTTP_URL and KILN_MCP_TOKEN to run the live MCP handshake",
  );

  test("refuses an unauthenticated JSON-RPC call", async ({ request }) => {
    const response = await request.post(MCP_URL as string, {
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      data: INITIALIZE,
    });
    expect(response.status()).toBe(401);
    const body = (await response.json()) as { jsonrpc: string; error?: { code: number } };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error?.code).toBe(-32001);
  });

  test("initializes, lists tools and reads a room scoped to the sponsor", async ({ request }) => {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: MCP_TOKEN as string,
    };

    const init = await request.post(MCP_URL as string, { headers, data: INITIALIZE });
    expect(init.ok()).toBeTruthy();
    const initBody = (await rpcBody(init)) as { result?: { serverInfo?: { name?: string } } };
    expect(initBody.result?.serverInfo?.name).toBe("kiln-mcp-server");

    const list = await request.post(MCP_URL as string, {
      headers,
      data: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    const listBody = (await rpcBody(list)) as { result?: { tools?: Array<{ name: string }> } };
    const names = (listBody.result?.tools ?? []).map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "read_room",
        "read_object",
        "read_selection",
        "place_card_beside",
        "propose_revision",
        "request_review",
        "read_outcome",
        "kiln_pull_accepted",
      ]),
    );

    const call = await request.post(MCP_URL as string, {
      headers,
      data: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "read_room", arguments: {} } },
    });
    expect(call.ok()).toBeTruthy();
    const callBody = (await rpcBody(call)) as {
      result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
    };
    expect(callBody.result?.isError).toBeFalsy();
    const envelope = JSON.parse(callBody.result?.content?.[0]?.text ?? "{}") as {
      ok?: boolean;
      roomId?: string;
      sponsorId?: string;
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.roomId).toBeTruthy();
    expect(envelope.sponsorId).toBeTruthy();
  });
});
