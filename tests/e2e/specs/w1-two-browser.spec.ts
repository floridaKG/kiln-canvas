import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { MCP_URL, ROOM_URL, issueAgentToken, mcpCallTool } from "./support/kiln.js";

/**
 * W1 exit gate — two real browsers on one real room.
 *
 * This spec drives the journey the product actually ships: the first tab boots
 * its own room through the REST surface (no `?room=` link, no stored session),
 * the header's "Copy room link" button carries `?room=<id>&token=<bearer>`, and a
 * second browser joins that exact board with that link.
 *
 * Nothing is seeded here — `support/seed-room.ts` exists only so the API-level
 * specs have a stable room. An earlier revision assumed the app pinned
 * `room_kiln01`; it does not (each fresh tab mints its own room), so the two
 * contexts silently landed on different boards.
 *
 * The canvas reaches the authority through the Vite dev proxy, so every socket is
 * same-origin. The assertions read the socket path the page really opened and
 * compare it with the room the join link names.
 */

interface LinkSession {
  roomId: string;
  token: string;
}

/** The card node React Flow renders for one object id. */
function cardNode(page: Page, objectId: string) {
  return page.locator(`.react-flow__node[data-id="${objectId}"]`);
}

/** The connection chip in the header; "live" means the socket is open. */
function statusChip(page: Page) {
  return page.locator("header span[title]").first();
}

function copyRoomLinkButton(page: Page) {
  return page.getByRole("button", { name: /copy room link|link copied/i });
}

/** Waits for a live board with at least one card; returns the card ids. */
async function waitForBoard(page: Page): Promise<string[]> {
  await expect(statusChip(page)).toHaveText(/live/i);
  const nodes = page.locator(".react-flow__node");
  await expect(nodes.first()).toBeVisible();
  return (await nodes.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-id") ?? ""),
  )) as string[];
}

/** Reads the join link the header offers to a second browser. */
async function readRoomLink(page: Page): Promise<LinkSession> {
  const button = copyRoomLinkButton(page);
  await expect(button).toBeEnabled();
  const link = await button.getAttribute("title");
  expect(link, "the header must expose the room link").toBeTruthy();
  const url = new URL(link!);
  const roomId = url.searchParams.get("room");
  const token = url.searchParams.get("token");
  expect(roomId, `join link ${link} must name a room`).toBeTruthy();
  expect(token, `join link ${link} must carry a bearer`).toBeTruthy();
  return { roomId: roomId!, token: token! };
}

async function openSecondBrowser(context: BrowserContext, link: LinkSession): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`/?room=${encodeURIComponent(link.roomId)}&token=${encodeURIComponent(link.token)}`);
  return page;
}

/** Mints an agent token for the room, acting as the human who owns it. */
async function mintAgent(request: APIRequestContext, link: LinkSession): Promise<string> {
  const agent = await issueAgentToken(
    request,
    link.roomId,
    link.token,
    ["room:read", "object:read", "object:write", "revision:propose", "review:request"],
    "w1-two-browser",
  );
  return agent.token;
}

test.describe("W1 exit gate — two browsers on the real socket", () => {
  test("a card the agent places appears in both browsers", async ({ browser, request }) => {
    const first = await browser.newContext();
    const second = await browser.newContext();
    try {
      const pageA = await first.newPage();
      await pageA.goto("/");
      const cardsA = await waitForBoard(pageA);
      const link = await readRoomLink(pageA);

      const pageB = await openSecondBrowser(second, link);
      const cardsB = await waitForBoard(pageB);
      expect(cardsB.sort()).toEqual(cardsA.sort());

      const agentToken = await mintAgent(request, link);
      const placed = await mcpCallTool(
        request,
        "place_card_beside",
        { roomId: link.roomId, besideObjectId: cardsA[0], type: "tasks", offset: { x: 24, y: 0 } },
        agentToken,
      );
      expect(placed.envelope.ok).toBe(true);
      const placedId = (placed.envelope.output?.["card"] as { id: string }).id;
      expect(placedId).toMatch(/^obj_/);

      // No reload and no polling: the delta has to arrive over the socket.
      await expect(cardNode(pageA, placedId)).toBeVisible();
      await expect(cardNode(pageB, placedId)).toBeVisible();
    } finally {
      await first.close();
      await second.close();
    }
  });

  test("a move made through the authority shows up in both browsers", async ({ browser }) => {
    const first = await browser.newContext();
    const second = await browser.newContext();
    try {
      const pageA = await first.newPage();
      await pageA.goto("/");
      const cardsA = await waitForBoard(pageA);
      const link = await readRoomLink(pageA);
      const pageB = await openSecondBrowser(second, link);
      await waitForBoard(pageB);

      const moved = await first.request.patch(`${ROOM_URL}/rooms/${link.roomId}/cards/${cardsA[0]}`, {
        headers: { authorization: `Bearer ${link.token}` },
        data: { x: 520, y: 180 },
      });
      expect(moved.status(), await moved.text()).toBe(200);
      // PATCH answers with the card object itself.
      const body = (await moved.json()) as { x: number; y: number };
      expect(body).toMatchObject({ x: 520, y: 180 });

      // Both browsers must show the authority's position, not their own.
      for (const page of [pageA, pageB]) {
        const node = cardNode(page, cardsA[0]!);
        await expect(node).toBeVisible();
        await expect(node).toHaveAttribute("style", /translate\(520px,\s*180px\)/);
      }
    } finally {
      await first.close();
      await second.close();
    }
  });

  test("a refresh recovers the room from the server, not from memory", async ({ browser, request }) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto("/");
      const cards = await waitForBoard(page);
      const link = await readRoomLink(page);

      const agentToken = await mintAgent(request, link);
      const placed = await mcpCallTool(
        request,
        "place_card_beside",
        { roomId: link.roomId, besideObjectId: cards[0], type: "prototype", offset: { x: 0, y: 240 } },
        agentToken,
      );
      expect(placed.envelope.ok).toBe(true);
      const placedId = (placed.envelope.output?.["card"] as { id: string }).id;
      await expect(cardNode(page, placedId)).toBeVisible();

      await page.reload();
      await expect(statusChip(page)).toHaveText(/live/i);
      // The card only ever existed in the authority's state; the reload proves it.
      await expect(cardNode(page, placedId)).toBeVisible();
      await expect(cardNode(page, cards[0]!)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("a token for another room is refused by the socket and by /mcp", async ({ request }) => {
    const created = await request.post(`${ROOM_URL}/rooms`, {
      data: {
        name: "outsider room",
        owner: { displayName: "Mallory", color: "#b4522d", badge: "mal-1" },
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const outsider = (await created.json()) as { room: { id: string }; token: string };

    const host = await request.post(`${ROOM_URL}/rooms`, {
      data: { name: "host room", owner: { displayName: "Ada", color: "#3b82f6", badge: "ada-1" } },
    });
    expect(host.status(), await host.text()).toBe(201);
    const hostRoom = (await host.json()) as { room: { id: string }; token: string };
    expect(outsider.room.id).not.toBe(hostRoom.room.id);

    // The outsider's token, presented for the host room's socket, is refused.
    const handshake = await request.get(`${ROOM_URL}/rooms/${hostRoom.room.id}/ws?token=${outsider.token}`, {
      headers: { connection: "Upgrade", upgrade: "websocket" },
    });
    expect([401, 403]).toContain(handshake.status());

    // And the mounted MCP handler refuses it too.
    const mcp = await mcpCallTool(request, "read_room", { roomId: hostRoom.room.id }, outsider.token);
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

  test("the socket the app opened is the room the link names, through the proxy", async ({ browser }) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const sockets: string[] = [];
      page.on("websocket", (socket) => sockets.push(socket.url()));

      await page.goto("/");
      await waitForBoard(page);
      const link = await readRoomLink(page);

      const roomSocket = sockets.find((url) => url.includes(`/rooms/${link.roomId}/ws`));
      expect(roomSocket, `saw sockets: ${sockets.join(", ")}`).toBeTruthy();
      // Same-origin through the dev proxy: never the local two-tab hub, and never
      // an authority port baked into the bundle.
      const socketUrl = new URL(roomSocket!);
      expect(socketUrl.host).toBe(new URL(page.url()).host);
      expect(roomSocket).toContain("token=");
      // The chip's tooltip names the room server the app believes it is using:
      // the page's own origin (the dev proxy), never a hub or a baked-in port.
      await expect(statusChip(page)).toHaveAttribute("title", new RegExp(`^Room server https?://${socketUrl.host}$`));
    } finally {
      await context.close();
    }
  });
});
