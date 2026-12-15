import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { MCP_URL, ROOM_URL, issueAgentToken, mcpCallTool } from "./support/kiln.js";

/**
 * W1 exit gate — two real browsers, one real room.
 *
 * The page under test is `apps/web` built against `VITE_ROOM_WS_URL`, i.e. the
 * real `apps/server` socket (`ws://…/rooms/room_kiln01/ws?token=…`). The local
 * two-tab hub transport is never exercised here: if the socket is not wired, the
 * first assertion fails rather than silently passing on a fake.
 *
 * `specs/support/seed-room.ts` puts room_kiln01 (the id the app pins) in the
 * authority's database before the servers start, and `.tmp/room.json` carries its
 * owner token into this spec.
 */

interface SeededRoomFile {
  roomId: string;
  token: string;
  briefId: string;
}

const seeded: SeededRoomFile = JSON.parse(
  readFileSync(join(process.cwd(), ".tmp", "room.json"), "utf8"),
) as SeededRoomFile;

let agentToken = "";

test.beforeAll(async ({ request }) => {
  const agent = await issueAgentToken(
    request,
    seeded.roomId,
    seeded.token,
    ["room:read", "object:read", "object:write", "revision:propose", "review:request"],
    "w1-two-browser",
  );
  agentToken = agent.token;
});

/** The card node React Flow renders for one object id. */
function cardNode(page: Page, objectId: string) {
  return page.locator(`.react-flow__node[data-id="${objectId}"]`);
}

/** The connection chip in the header. */
function statusChip(page: Page) {
  return page.locator("header span[title]").first();
}

async function openRoom(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto("/");
  // "live" only ever appears when the socket is open against a real server.
  await expect(statusChip(page)).toHaveText(/live/i);
  await expect(cardNode(page, seeded.briefId)).toBeVisible();
  return page;
}

test.describe("W1 exit gate — two browsers on the real socket", () => {
  test("a card the agent places appears in both browsers", async ({ browser, request }) => {
    const first = await browser.newContext();
    const second = await browser.newContext();
    try {
      const pageA = await openRoom(first);
      const pageB = await openRoom(second);

      const placed = await mcpCallTool(
        request,
        "place_card_beside",
        { roomId: seeded.roomId, besideObjectId: seeded.briefId, type: "tasks", offset: { x: 24, y: 0 } },
        agentToken,
      );
      expect(placed.envelope.ok).toBe(true);
      const placedId = (placed.envelope.output?.["card"] as { id: string }).id;
      expect(placedId).toMatch(/^obj_/);

      // No reload, no polling loop: the delta has to arrive over the socket.
      await expect(cardNode(pageA, placedId)).toBeVisible();
      await expect(cardNode(pageB, placedId)).toBeVisible();

      // Both tabs still show the Brief they started with.
      await expect(cardNode(pageA, seeded.briefId)).toBeVisible();
      await expect(cardNode(pageB, seeded.briefId)).toBeVisible();
    } finally {
      await first.close();
      await second.close();
    }
  });

  test("a refresh recovers the room from the server, not from memory", async ({ browser, request }) => {
    const context = await browser.newContext();
    try {
      const page = await openRoom(context);

      const placed = await mcpCallTool(
        request,
        "place_card_beside",
        { roomId: seeded.roomId, besideObjectId: seeded.briefId, type: "prototype", offset: { x: 0, y: 200 } },
        agentToken,
      );
      expect(placed.envelope.ok).toBe(true);
      const placedId = (placed.envelope.output?.["card"] as { id: string }).id;
      await expect(cardNode(page, placedId)).toBeVisible();

      await page.reload();
      await expect(statusChip(page)).toHaveText(/live/i);
      // The card was only ever in the server's state; the reload proves recovery.
      await expect(cardNode(page, placedId)).toBeVisible();
      await expect(cardNode(page, seeded.briefId)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("a move made through the authority shows up in both browsers", async ({ browser, request }) => {
    const first = await browser.newContext();
    const second = await browser.newContext();
    try {
      const pageA = await openRoom(first);
      const pageB = await openRoom(second);

      const moved = await request.patch(`${ROOM_URL}/rooms/${seeded.roomId}/cards/${seeded.briefId}`, {
        headers: { authorization: `Bearer ${seeded.token}` },
        data: { x: 520, y: 180 },
      });
      expect(moved.status()).toBe(200);
      // PATCH answers with the card object itself.
      const body = (await moved.json()) as { x: number; y: number };
      expect(body).toMatchObject({ x: 520, y: 180 });

      // Both browsers must show the authority's position, not their own.
      for (const page of [pageA, pageB]) {
        const node = cardNode(page, seeded.briefId);
        await expect(node).toBeVisible();
        await expect(node).toHaveAttribute("style", /translate\(520px,\s*180px\)/);
      }
    } finally {
      await first.close();
      await second.close();
    }
  });

  test("a token for another room is refused by the socket and by /mcp", async ({ request }) => {
    const created = await request.post(`${ROOM_URL}/rooms`, {
      data: {
        name: "outsider room",
        owner: { displayName: "Mallory", color: "#b4522d", badge: "mal-1" },
      },
    });
    expect(created.status()).toBe(201);
    const outsider = (await created.json()) as { room: { id: string }; token: string };
    expect(outsider.room.id).not.toBe(seeded.roomId);

    // The outsider's own token, presented for OUR room's socket, must be refused.
    const handshake = await request.get(`${ROOM_URL}/rooms/${seeded.roomId}/ws?token=${outsider.token}`, {
      headers: { connection: "Upgrade", upgrade: "websocket" },
    });
    expect([401, 403]).toContain(handshake.status());

    // And the mounted MCP handler refuses it too.
    const mcp = await mcpCallTool(request, "read_room", { roomId: seeded.roomId }, outsider.token);
    expect(mcp.envelope.ok).toBe(false);
    expect(["unauthorized", "out-of-scope"]).toContain(mcp.envelope.error?.code);

    // With no token at all the handler answers 401 with a challenge.
    const anonymous = await request.post(MCP_URL, {
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(anonymous.status()).toBe(401);
    expect(anonymous.headers()["www-authenticate"] ?? "").toContain("Bearer");
  });

  test("the socket the app opened is the real room server, not the local hub", async ({ browser }) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const sockets: string[] = [];
      page.on("websocket", (socket) => sockets.push(socket.url()));

      await page.goto("/");
      await expect(statusChip(page)).toHaveText(/live/i);

      expect(sockets.length).toBeGreaterThan(0);
      const roomSocket = sockets.find((url) => url.includes(`/rooms/${seeded.roomId}/ws`));
      expect(roomSocket, `saw sockets: ${sockets.join(", ")}`).toBeTruthy();
      expect(roomSocket).toContain(ROOM_URL.replace(/^http/, "ws"));
      // The token rides on the URL; the app must never talk to the hub instead.
      expect(roomSocket).toContain("token=");
    } finally {
      await context.close();
    }
  });
});


