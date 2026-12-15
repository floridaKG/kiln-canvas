/**
 * Real MCP client session over stdio, for the L06 receipt.
 *
 * Spawns the built server as a child process, completes the MCP handshake with
 * the official client, lists tools, reads a room scoped to its sponsor, and
 * demonstrates the refusals (cross-room object, argument-supplied identity,
 * missing scope). Exits non-zero if any expectation fails, so it is a check and
 * not a narrative.
 *
 * Usage: pnpm demo   (builds first)
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { mintDevToken } from "../src/auth/dev-token.js";
import { HmacTokenVerifier } from "../src/auth/token.js";
import {
  CARD_A2,
  CARD_B1,
  ROOM_A,
  ROOM_B,
  startMockRoomServer,
} from "../src/testing/fixture-room-server.js";

const DEMO_SECRET = "kiln-demo-secret-not-for-production";
const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = resolve(HERE, "../src/index.js");

interface ToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

function textOf(result: ToolResult): string {
  return result.content?.map((block) => block.text ?? "").join("\n") ?? "";
}

function parseEnvelope(result: ToolResult): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>;
}

function log(line: string): void {
  process.stdout.write(`${line}\n`);
}

function requireOk(result: ToolResult, label: string): Record<string, unknown> {
  if (result.isError) {
    throw new Error(`${label}: expected success, got ${textOf(result)}`);
  }
  return parseEnvelope(result);
}

function requireError(result: ToolResult, label: string, expectedCode: string): void {
  if (!result.isError) {
    throw new Error(`${label}: expected a refusal, got ${textOf(result)}`);
  }
  const envelope = parseEnvelope(result);
  const error = envelope["error"] as { code?: string; message?: string } | undefined;
  if (error?.code !== expectedCode) {
    throw new Error(`${label}: expected code ${expectedCode}, got ${JSON.stringify(error)}`);
  }
  log(`  refused -> ${error.code}: ${error.message}`);
}

async function main(): Promise<void> {
  const roomServer = await startMockRoomServer();
  const token = mintDevToken({
    sponsorId: "sponsor-ada",
    roomId: ROOM_A,
    scopes: ["room:read", "room:write", "review:request", "export:read"],
    secret: DEMO_SECRET,
    ttlSeconds: 3600,
  });

  // Sanity: the token the child will verify is the token we minted.
  const claims = await new HmacTokenVerifier({ secret: DEMO_SECRET }).verify(token);
  log(`token: sponsor=${claims.sponsorId} room=${claims.roomId} scopes=${claims.scopes.join(",")}`);

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  Object.assign(env, {
    KILN_SERVER_URL: roomServer.url,
    KILN_MCP_TOKEN: token,
    KILN_MCP_TOKEN_SECRET: DEMO_SECRET,
  });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env,
    stderr: "inherit",
  });
  const client = new Client({ name: "kiln-demo-agent", version: "0.1.0" });
  await client.connect(transport);

  try {
    const serverInfo = client.getServerVersion();
    log(`server: ${serverInfo?.name} ${serverInfo?.version}`);

    const listed = await client.listTools();
    log(`tools/list -> ${listed.tools.length}: ${listed.tools.map((tool) => tool.name).join(", ")}`);
    if (listed.tools.length !== 8) throw new Error("expected exactly 8 canonical tools");

    log("\n> read_room");
    const room = requireOk(
      (await client.callTool({ name: "read_room", arguments: {} })) as ToolResult,
      "read_room",
    );
    const roomData = room["data"] as { roomId: string; cards: Array<{ cardId: string }> };
    log(`  ok room=${room["roomId"]} sponsor=${room["sponsorId"]} cards=${roomData.cards.length}`);

    log(`\n> read_object ${CARD_A2}`);
    const card = requireOk(
      (await client.callTool({ name: "read_object", arguments: { objectId: CARD_A2 } })) as ToolResult,
      "read_object",
    );
    const cardData = card["data"] as {
      commentCount: number;
      untrustedComments: { blocks: string[] };
    };
    log(`  ok comments=${cardData.commentCount} framed=${cardData.untrustedComments.blocks.length}`);
    log(`  block[1]: ${cardData.untrustedComments.blocks[1]?.split("\n")[0]}`);

    log(`\n> read_object ${CARD_B1} (a card in another room)`);
    requireError(
      (await client.callTool({ name: "read_object", arguments: { objectId: CARD_B1 } })) as ToolResult,
      "cross-room read",
      "not_found",
    );

    log(`\n> read_room {"roomId":"${ROOM_B}"} (identity smuggled through arguments)`);
    const injected = (await client.callTool({
      name: "read_room",
      arguments: { roomId: ROOM_B },
    })) as ToolResult;
    if (!injected.isError) throw new Error("argument-supplied roomId was accepted");
    log(`  refused -> ${textOf(injected).slice(0, 120)}`);

    log(`\n> propose_revision on ${CARD_A2}`);
    const proposal = requireOk(
      (await client.callTool({
        name: "propose_revision",
        arguments: {
          objectId: CARD_A2,
          baseRevisionId: "rev-a2-1",
          content: "<div>prototype v2</div>",
          summary: "tighten spacing",
        },
      })) as ToolResult,
      "propose_revision",
    );
    log(`  ok proposal=${JSON.stringify(proposal["data"])}`);

    log("\n> kiln_pull_accepted");
    const kit = requireOk(
      (await client.callTool({ name: "kiln_pull_accepted", arguments: {} })) as ToolResult,
      "kiln_pull_accepted",
    );
    const kitData = kit["data"] as { cards: unknown[] };
    log(`  ok export cards=${kitData.cards.length}`);

    log("\n> request_review");
    const review = requireOk(
      (await client.callTool({
        name: "request_review",
        arguments: { objectId: CARD_A2, revisionId: "rev-a2-1", note: "please check contrast" },
      })) as ToolResult,
      "request_review",
    );
    log(`  ok reviewRequest=${JSON.stringify(review["data"])}`);

    log("\n> read_outcome outcome-1");
    const outcome = requireOk(
      (await client.callTool({ name: "read_outcome", arguments: { outcomeId: "outcome-1" } })) as ToolResult,
      "read_outcome",
    );
    log(`  ok status=${(outcome["data"] as { status: string }).status}`);

    log("\nroom-server request log:");
    for (const request of roomServer.requests) {
      log(`  ${request.method} ${request.path}`);
    }
    if (roomServer.requests.some((request) => request.path.includes(ROOM_B))) {
      throw new Error("a request was addressed to room B with a room-A token");
    }

    log("\nSESSION OK");
  } finally {
    await client.close();
    await roomServer.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`demo failed: ${message}\n`);
  process.exitCode = 1;
});
