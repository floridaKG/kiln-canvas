import { expect, test } from "@playwright/test";
import { MCP_URL, ROOM_URL, seedRoom } from "./support/kiln.js";

/**
 * W1 realtime substrate — the **real** room socket, not the local two-tab hub.
 *
 * Two independent WebSocket clients connect to the running authority
 * (`ws://host/rooms/:roomId/ws?token=…`), exactly as `apps/web` does when
 * `VITE_ROOM_WS_URL` is set. A card placed by the agent over MCP must fan out to
 * both; a client that reconnects must be restored from a server snapshot rather
 * than from its own memory.
 *
 * This is the protocol-level half of the two-browser proof. The browser half
 * (`w1-two-browser.spec.ts`) drives the real UI and is gated on the room id the
 * app pins — see that file.
 */

const WS_BASE = (process.env["KILN_WS_BASE"] ?? ROOM_URL).replace(/^http/, "ws");

interface Frame {
  type: string;
  [key: string]: unknown;
}

class RoomSocket {
  readonly frames: Frame[] = [];
  status: "connecting" | "open" | "closed" = "connecting";
  readonly #socket: WebSocket;
  readonly #waiters: Array<() => void> = [];

  constructor(url: string) {
    this.#socket = new WebSocket(url);
    this.#socket.addEventListener("open", () => {
      this.status = "open";
      this.#wake();
    });
    this.#socket.addEventListener("message", (event) => {
      const data = typeof event.data === "string" ? event.data : "";
      try {
        this.frames.push(JSON.parse(data) as Frame);
      } catch {
        this.frames.push({ type: "unparsable" });
      }
      this.#wake();
    });
    this.#socket.addEventListener("close", () => {
      this.status = "closed";
      this.#wake();
    });
    this.#socket.addEventListener("error", () => {
      this.status = "closed";
      this.#wake();
    });
  }

  #wake(): void {
    for (const waiter of this.#waiters.splice(0)) waiter();
  }

  send(intent: Record<string, unknown>): void {
    this.#socket.send(JSON.stringify(intent));
  }

  close(): void {
    this.#socket.close();
  }

  /** Waits until a frame matching the predicate has arrived. */
  async waitForFrame(predicate: (frame: Frame) => boolean, timeoutMs = 5_000): Promise<Frame> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.frames.find(predicate);
      if (found) return found;
      if (Date.now() > deadline) {
        throw new Error(
          `timed out waiting for a frame; saw: ${this.frames.map((frame) => frame.type).join(", ") || "none"}`,
        );
      }
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  }

  async waitForOpen(timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.status !== "open") {
      if (Date.now() > deadline) throw new Error(`socket did not open (status ${this.status})`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

/** `server.snapshot` carries the room snapshot under `snapshot`. */
function cardsOf(frame: Frame): Array<{ id: string; type: string }> {
  const snapshot = frame["snapshot"] as { cards?: Array<{ id: string; type: string }> } | undefined;
  return snapshot?.cards ?? [];
}

test.describe("W1 realtime — real room socket", () => {
  test("a card placed by the agent reaches two live clients", async ({ request }) => {
    const room = await seedRoom(request, "W1 realtime room");
    const url = `${WS_BASE}/rooms/${room.roomId}/ws?token=${room.ownerToken}`;

    const first = new RoomSocket(url);
    const second = new RoomSocket(url);
    try {
      await Promise.all([first.waitForOpen(), second.waitForOpen()]);
      first.send({ type: "client.join", roomId: room.roomId });
      second.send({ type: "client.join", roomId: room.roomId });

      const firstSnapshot = await first.waitForFrame((frame) => frame.type === "server.snapshot");
      const secondSnapshot = await second.waitForFrame((frame) => frame.type === "server.snapshot");
      expect(cardsOf(firstSnapshot).some((card) => card.id === room.briefObjectId)).toBe(true);
      expect(cardsOf(secondSnapshot).some((card) => card.id === room.briefObjectId)).toBe(true);

      // The agent acts over the real MCP endpoint; both humans must see the card.
      const placed = await request.post(MCP_URL, {
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${room.agentToken}`,
        },
        data: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "place_card_beside",
            arguments: {
              roomId: room.roomId,
              besideObjectId: room.briefObjectId,
              type: "tasks",
              offset: { x: 24, y: 0 },
            },
          },
        },
      });
      expect(placed.ok()).toBeTruthy();
      const placedText = await placed.text();
      const placedId = /"id":"(obj_[a-z0-9]+)"/.exec(placedText)?.[1];
      expect(placedId).toBeTruthy();

      const deltaInFirst = await first.waitForFrame(
        (frame) => frame.type === "server.cardDelta" && JSON.stringify(frame).includes(placedId as string),
      );
      const deltaInSecond = await second.waitForFrame(
        (frame) => frame.type === "server.cardDelta" && JSON.stringify(frame).includes(placedId as string),
      );
      expect(deltaInFirst["delta"]).toMatchObject({ op: "upsert" });
      expect(deltaInSecond["delta"]).toMatchObject({ op: "upsert" });
    } finally {
      first.close();
      second.close();
    }
  });

  test("a client that reconnects is restored from a server snapshot, not its own memory", async ({ request }) => {
    const room = await seedRoom(request, "W1 reconnect room");
    const url = `${WS_BASE}/rooms/${room.roomId}/ws?token=${room.ownerToken}`;

    const before = new RoomSocket(url);
    await before.waitForOpen();
    before.send({ type: "client.join", roomId: room.roomId });
    await before.waitForFrame((frame) => frame.type === "server.snapshot");

    // A card is added while this client is away.
    const placed = await request.post(MCP_URL, {
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${room.agentToken}`,
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "place_card_beside",
          arguments: {
            roomId: room.roomId,
            besideObjectId: room.briefObjectId,
            type: "prototype",
            offset: { x: 0, y: 200 },
          },
        },
      },
    });
    expect(placed.ok()).toBeTruthy();
    const placedId = /"id":"(obj_[a-z0-9]+)"/.exec(await placed.text())?.[1];
    expect(placedId).toBeTruthy();
    before.close();

    // A brand-new socket (same as a reloaded tab) must be told the whole truth.
    const after = new RoomSocket(url);
    try {
      await after.waitForOpen();
      after.send({ type: "client.join", roomId: room.roomId });
      const snapshot = await after.waitForFrame((frame) => frame.type === "server.snapshot");
      expect(cardsOf(snapshot).some((card) => card.id === placedId)).toBe(true);
      expect(cardsOf(snapshot).some((card) => card.id === room.briefObjectId)).toBe(true);
    } finally {
      after.close();
    }
  });

  test("an outsider cannot open the room socket", async ({ request }) => {
    const room = await seedRoom(request, "W1 socket outsider room");
    const other = await seedRoom(request, "W1 socket other room");

    const wrongRoom = new RoomSocket(`${WS_BASE}/rooms/${room.roomId}/ws?token=${other.agentToken}`);
    try {
      await expect
        .poll(() => wrongRoom.status, { timeout: 5_000 })
        .toBe("closed");
      expect(wrongRoom.frames.some((frame) => frame.type === "server.snapshot")).toBe(false);
    } finally {
      wrongRoom.close();
    }

    const noToken = new RoomSocket(`${WS_BASE}/rooms/${room.roomId}/ws`);
    try {
      await expect.poll(() => noToken.status, { timeout: 5_000 }).toBe("closed");
    } finally {
      noToken.close();
    }
  });
});
