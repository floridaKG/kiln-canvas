import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { AGENT_SCOPES, ROOM_URL, issueAgentToken, mcpCallTool, mcpRpc } from "./support/kiln.js";

/**
 * W3 — revocation is immediate, and targeted.
 *
 * `apps/server` stores only the SHA-256 of an opaque bearer, and every MCP call
 * and every socket connect asks the authority what that token means. Revocation
 * is therefore the absence of the row — the authority has no revoke endpoint yet,
 * so this spec removes the row from the authority's own database, which is the
 * exact state a revoke route would produce.
 *
 * The three things that must follow, each a real assertion:
 *   1. the SAME session's next tool call is refused — no restart, no reconnect,
 *      the session that was working a moment ago stops working;
 *   2. a revoked token cannot open a new socket;
 *   3. a different live token is unaffected — revocation is targeted, not a
 *      global kill switch.
 */

interface SeededFile {
  roomId: string;
  token: string;
  briefId: string;
  databasePath: string;
}

const seeded: SeededFile = JSON.parse(readFileSync(join(process.cwd(), ".tmp", "room.json"), "utf8")) as SeededFile;

/** Removes one token row: what a revoke route would do, done directly. */
function revoke(tokenId: string): number {
  const database = new DatabaseSync(seeded.databasePath);
  try {
    const statement = database.prepare("DELETE FROM tokens WHERE token_id = ?");
    const result = statement.run(tokenId);
    return Number(result.changes);
  } finally {
    database.close();
  }
}

/** A revoked token is refused at the transport: 401 before any tool envelope. */
async function refusal(
  request: Parameters<typeof mcpRpc>[0],
  name: string,
  args: Record<string, unknown>,
  token: string,
): Promise<{ status: number; text: string }> {
  const rpc = await mcpRpc(request, "tools/call", { name, arguments: args }, token);
  return { status: rpc.status, text: JSON.stringify(rpc.body) };
}

test.describe("W3 — token revocation", () => {
  test("a revoked token stops working mid-session, and only for that token", async ({ request }) => {
    const victim = await issueAgentToken(request, seeded.roomId, seeded.token, AGENT_SCOPES, "w3-victim");
    const bystander = await issueAgentToken(request, seeded.roomId, seeded.token, AGENT_SCOPES, "w3-bystander");

    // The session works.
    const before = await mcpCallTool(request, "read_room", { roomId: seeded.roomId }, victim.token);
    expect(before.envelope.ok, before.text).toBe(true);

    // Revoke it — the row is gone, which is all a revoke route would do.
    expect(revoke(victim.scopedToken.tokenId)).toBe(1);

    // The very next call on the same token is refused, with no restart anywhere.
    const after = await refusal(request, "read_room", { roomId: seeded.roomId }, victim.token);
    expect(after.status, after.text).toBe(401);
    expect(after.text).toMatch(/unauthorized|token/i);

    // A write is refused too: revocation cannot leave a write path open.
    const write = await refusal(
      request,
      "place_card_beside",
      { roomId: seeded.roomId, besideObjectId: seeded.briefId, type: "tasks", offset: { x: 24, y: 0 } },
      victim.token,
    );
    expect(write.status, write.text).toBe(401);

    // The other token still works: revocation is targeted, not a global kill.
    const survivor = await mcpCallTool(request, "read_room", { roomId: seeded.roomId }, bystander.token);
    expect(survivor.envelope.ok, survivor.text).toBe(true);
  });

  test("a revoked token cannot open a socket", async ({ request }) => {
    const revoked = await issueAgentToken(request, seeded.roomId, seeded.token, AGENT_SCOPES, "w3-socket-revoked");
    expect(revoke(revoked.scopedToken.tokenId)).toBe(1);

    const socketUrl = `${ROOM_URL.replace(/^http/, "ws")}/rooms/${seeded.roomId}/ws?token=${revoked.token}`;
    const outcome = await new Promise<{ opened: boolean; code: number }>((resolve) => {
      const socket = new WebSocket(socketUrl);
      const timer = setTimeout(() => resolve({ opened: true, code: 0 }), 4_000);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        socket.close();
        resolve({ opened: true, code: 0 });
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        resolve({ opened: false, code: 0 });
      });
      socket.addEventListener("close", (event) => {
        clearTimeout(timer);
        resolve({ opened: false, code: event.code });
      });
    });
    expect(outcome.opened, "a revoked token must not open a room socket").toBe(false);
  });

  test("revocation is checked per request, not cached by the adapter", async ({ request }) => {
    // The same token used twice, revoked between the calls: if the adapter cached
    // the verification, the second call would succeed.
    const token = await issueAgentToken(request, seeded.roomId, seeded.token, AGENT_SCOPES, "w3-per-request");
    const first = await mcpCallTool(request, "read_object", { objectId: seeded.briefId }, token.token);
    expect(first.envelope.ok, first.text).toBe(true);

    expect(revoke(token.scopedToken.tokenId)).toBe(1);

    const second = await refusal(request, "read_object", { objectId: seeded.briefId }, token.token);
    expect(second.status, second.text).toBe(401);

    // And the authority itself agrees the token is inactive.
    const introspection = await request.post(`${ROOM_URL}/api/tokens/introspect`, {
      headers: { authorization: `Bearer ${token.token}` },
    });
    expect(introspection.status()).toBe(200);
    expect((await introspection.json()) as { active: boolean }).toMatchObject({ active: false });
  });
});
