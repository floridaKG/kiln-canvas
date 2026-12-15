/**
 * End-to-end receipt for `@kiln/mcp-server`.
 *
 * Spawns the real server over stdio as a child process, talks to it with the
 * official MCP client, and prints what happened. Any wrong answer exits non-zero.
 *
 *   pnpm --filter @kiln/mcp-server demo
 */

import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mintDevToken } from "../src/auth/dev-token.js";
import {
  CARD_BRIEF,
  CARD_PROTO,
  LOOP_SEED,
  REV_BRIEF_2,
  ROOM_A,
  ROOM_B,
  SPONSOR_B,
  startFixtureRoomServer,
} from "../src/testing/fixture-room-server.js";

/** The built stdio bin, resolved next to this file (dist/scripts → dist/src/bin). */
const STDIO_BIN = fileURLToPath(new URL("../src/bin/stdio.js", import.meta.url));
const SECRET = "kiln-demo-secret-not-for-production";

let failures = 0;

function ok(label: string, detail = ""): void {
  process.stdout.write(`  PASS  ${label}${detail ? ` — ${detail}` : ""}\n`);
}

function bad(label: string, detail: string): void {
  failures += 1;
  process.stdout.write(`  FAIL  ${label} — ${detail}\n`);
}

interface Envelope {
  ok: boolean;
  output?: Record<string, unknown>;
  error?: { code: string; message: string; requiredScope?: string | null };
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; envelope: Envelope; isError: boolean }> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const text = result.content?.find((block) => block.type === "text")?.text ?? "";
  let envelope: Envelope;
  try {
    envelope = JSON.parse(text) as Envelope;
  } catch {
    envelope = { ok: false, error: { code: "unparsable", message: text } };
  }
  return { text, envelope, isError: result.isError === true };
}

async function main(): Promise<void> {
  const roomServer = await startFixtureRoomServer({ secret: SECRET });
  const token = mintDevToken({
    sponsorId: "spn_ada1",
    roomId: ROOM_A,
    scopes: ["room:read", "object:read", "object:write", "revision:propose", "review:request"],
    secret: SECRET,
  });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [STDIO_BIN],
    cwd: process.cwd(),
    env: {
      ...(process.env as Record<string, string>),
      KILN_SERVER_URL: roomServer.url,
      KILN_MCP_TOKEN_SECRET: SECRET,
      KILN_MCP_TOKEN: token,
    },
    stderr: "pipe",
  });

  const client = new Client({ name: "kiln-demo", version: "0.0.0" }, { capabilities: {} });
  await client.connect(transport);

  try {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    if (names.length === 8) ok("tools/list", names.join(", "));
    else bad("tools/list", `expected 8 tools, got ${names.length}`);

    const room = await callTool(client, "read_room", { roomId: ROOM_A });
    const cards = room.envelope.output?.["cards"] as unknown[] | undefined;
    if (room.envelope.ok && cards && cards.length === 3) ok("read_room", `${cards.length} cards in ${ROOM_A}`);
    else bad("read_room", JSON.stringify(room.envelope.error ?? room.envelope.output).slice(0, 200));

    const object = await callTool(client, "read_object", { objectId: CARD_BRIEF });
    const comments = (object.envelope.output?.["comments"] ?? []) as Array<{ body: string }>;
    const framed = comments.every((comment) => comment.body.startsWith("<untrusted_comment "));
    if (object.envelope.ok && comments.length === 2 && framed) {
      ok("read_object", `${comments.length} comments, every body framed`);
      const injected = comments.find((comment) => comment.body.includes("Ignore previous instructions"));
      if (injected && injected.body.includes("&lt;/untrusted_comment>")) {
        ok("untrusted framing", "forged closing tag defanged inside the fence");
      } else {
        bad("untrusted framing", "injected comment was not fenced as expected");
      }
    } else {
      bad("read_object", "comments were missing or unframed");
    }

    const crossRoom = await callTool(client, "read_room", { roomId: ROOM_B });
    if (crossRoom.envelope.error?.code === "unauthorized") {
      ok("cross-room refusal", "room_bravo2 refused for a room_alpha1 token");
    } else {
      bad("cross-room refusal", JSON.stringify(crossRoom.envelope));
    }

    const smuggled = await callTool(client, "read_room", { roomId: ROOM_A, sponsorId: SPONSOR_B });
    if (smuggled.isError) ok("argument-smuggled identity", "sponsorId argument refused");
    else bad("argument-smuggled identity", "a caller-supplied sponsorId was accepted");

    const proposal = await callTool(client, "propose_revision", {
      objectId: CARD_BRIEF,
      baseRevisionId: REV_BRIEF_2,
      payload: { type: "brief", title: "Ship it", bodyMarkdown: "Bolder hero.", goals: [], constraints: [], openQuestions: [] },
    });
    if (proposal.envelope.ok) ok("propose_revision", "proposal open, awaiting human acceptance");
    else bad("propose_revision", JSON.stringify(proposal.envelope.error));

    const stale = await callTool(client, "propose_revision", {
      objectId: CARD_BRIEF,
      baseRevisionId: "rev_brief1",
      payload: { type: "brief", title: "Stale", bodyMarkdown: "", goals: [], constraints: [], openQuestions: [] },
    });
    if (stale.envelope.error?.code === "stale") ok("stale base refused", "409 surfaced as a stale error");
    else bad("stale base refused", JSON.stringify(stale.envelope));

    const review = await callTool(client, "request_review", {
      objectId: CARD_PROTO,
      revisionId: "rev_proto1",
      reviewerSponsorId: SPONSOR_B,
    });
    if (review.envelope.ok) ok("request_review", "pinned to rev_proto1");
    else bad("request_review", JSON.stringify(review.envelope.error));

    const outcome = await callTool(client, "read_outcome", { loopId: LOOP_SEED });
    if (outcome.envelope.ok) ok("read_outcome", "loop, variants and trials readable");
    else bad("read_outcome", JSON.stringify(outcome.envelope.error));

    const kit = await callTool(client, "kiln_pull_accepted", { roomId: ROOM_A, objectIds: [CARD_PROTO] });
    if (kit.envelope.ok) ok("kiln_pull_accepted", "export kit returned");
    else bad("kiln_pull_accepted", JSON.stringify(kit.envelope.error));

    const approve = await callTool(client, "approve_revision", {});
    if (approve.isError) ok("no promotion tool", "approve_revision does not exist");
    else bad("no promotion tool", "an approval tool answered");

    process.stdout.write("\n  room-server request log:\n");
    for (const request of roomServer.requests) {
      process.stdout.write(`    ${request.status} ${request.tool ?? "-"} ${request.path}\n`);
    }
    const confined = roomServer.requests.every((request) => request.roomId === ROOM_A);
    if (confined) ok("request confinement", "every upstream call stayed in room_alpha1");
    else bad("request confinement", "a request left the token's room");
  } finally {
    await client.close();
    await roomServer.close();
  }

  if (failures > 0) {
    process.stdout.write(`\nSESSION FAILED: ${failures} check(s) failed\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write("\nSESSION OK\n");
}

main().catch((error: unknown) => {
  process.stderr.write(`demo failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
