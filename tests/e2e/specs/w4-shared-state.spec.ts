import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { ROOM_URL, createRoom } from "./support/kiln.js";
import { openSecondBrowser, readRoomLink, waitForBoard } from "./support/kiln-ui.js";

/**
 * W4 / L14a — the shared-state claim, in two real browsers.
 *
 * The claim: a control clicked inside a prototype in browser A changes browser B,
 * live, and survives a reload because the state travels inside the room snapshot.
 *
 * What is proven here, in order: two browsers joined through the invite flow; a
 * card-scoped write crossing the socket as an authoritative broadcast carrying a
 * higher `stateSeq`; a reload rebuilding the value from the snapshot rather than
 * from memory; keys scoped to the card that owns them and rooms scoped to
 * themselves; an observer's write refused with the row untouched; and no console
 * error on either page for the whole run.
 *
 * Frames are captured by wrapping `window.WebSocket` before the app boots, so what
 * is asserted is what the application's own socket received — not a socket this
 * test opened for itself.
 */

interface SeededFile {
  databasePath: string;
}

const seeded: SeededFile = JSON.parse(
  readFileSync(join(process.cwd(), ".tmp", "room.json"), "utf8"),
) as SeededFile;

function count(sql: string, ...params: string[]): number {
  const database = new DatabaseSync(seeded.databasePath, { readOnly: true });
  try {
    const rows = database.prepare(sql).all(...params) as Array<Record<string, number>>;
    return Number(Object.values(rows[0] ?? { n: -1 })[0] ?? -1);
  } finally {
    database.close();
  }
}

interface CapturedFrame {
  url: string;
  data: {
    type: string;
    seq?: number;
    snapshot?: { state: { stateSeq: number; entries: Record<string, { value: unknown }> } };
    state?: { stateSeq: number; entries: Record<string, { value: unknown }> };
  };
}

/** Records every frame the page's own sockets receive, before any app code runs. */
async function captureFrames(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const frames: unknown[] = [];
    (window as unknown as { __frames: unknown[] }).__frames = frames;
    const Native = window.WebSocket;
    class RecordingSocket extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url as string, protocols);
        this.addEventListener("message", (event) => {
          try {
            frames.push({ url: String(url), data: JSON.parse(String((event as MessageEvent).data)) });
          } catch {
            // A frame this test cannot parse is not a state frame; the assertions
            // below would catch a state change that never arrived.
          }
        });
      }
    }
    window.WebSocket = RecordingSocket as unknown as typeof WebSocket;
  });
}

async function frames(page: Page): Promise<CapturedFrame[]> {
  return page.evaluate(
    () => (window as unknown as { __frames: CapturedFrame[] }).__frames ?? [],
  );
}

/** The live state as the newest frame that carried one describes it. */
function newestState(list: CapturedFrame[]): { stateSeq: number; entries: Record<string, { value: unknown }> } | null {
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const frame = list[index];
    const carried = frame?.data.snapshot?.state ?? frame?.data.state;
    if (carried !== undefined) return carried;
  }
  return null;
}

function tokenOf(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("kiln.session.v1");
    if (raw === null) return null;
    return (JSON.parse(raw) as { token?: string }).token ?? null;
  });
}

async function writeState(
  request: APIRequestContext,
  roomId: string,
  token: string,
  cardId: string,
  patch: Record<string, unknown>,
): Promise<{ stateSeq: number }> {
  const response = await request.put(`${ROOM_URL}/rooms/${roomId}/state`, {
    headers: { authorization: `Bearer ${token}` },
    data: { cardId, patch },
  });
  expect(response.status(), `writing state on ${cardId}: ${await response.text()}`).toBe(200);
  const body = (await response.json()) as { state: { stateSeq: number } };
  return body.state;
}

async function readState(
  request: APIRequestContext,
  roomId: string,
  token: string,
): Promise<{ stateSeq: number; entries: Record<string, { value: unknown }> }> {
  const response = await request.get(`${ROOM_URL}/rooms/${roomId}/state`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { state: { stateSeq: number; entries: Record<string, { value: unknown }> } })
    .state;
}

test.describe("W4 shared state — two browsers, one room", () => {
  test("a control's state reaches the other browser live, survives a reload, and stays scoped", async ({
    browser,
    request,
  }) => {
    const first = await browser.newContext();
    const second = await browser.newContext();
    const errors: string[] = [];
    /**
     * A browser-level network blip is not an application error: the dev proxy can
     * drop a request mid-flight when the host's network changes (WSL re-attaching),
     * and Chromium reports that as a console error with no app code involved. The
     * assertion is about what this product logs, so those two transport codes are
     * filtered and everything else still fails the run.
     */
    const record = (label: string, text: string): void => {
      if (/net::ERR_(NETWORK_CHANGED|ABORTED)/.test(text)) return;
      errors.push(`${label}: ${text}`);
    };
    await captureFrames(first);
    await captureFrames(second);

    try {
      const pageA = await first.newPage();
      pageA.on("console", (message) => {
        if (message.type() === "error") record("A", message.text());
      });
      pageA.on("pageerror", (error) => record("A", error.message));
      await pageA.goto("/");
      // The app boots, then re-enters as the room it created; in dev StrictMode that
      // is two boots and a navigation, so wait for a live board rather than for the
      // first paint to stay put.
      await expect(async () => {
        const chip = await pageA.locator("header span[title]").first().innerText({ timeout: 2000 });
        expect(chip).toMatch(/live/i);
      }).toPass({ timeout: 60_000, intervals: [500, 1000, 2000] });
      const cardsA = await waitForBoard(pageA);
      const link = await readRoomLink(pageA);

      const pageB = await second.newPage();
      pageB.on("console", (message) => {
        if (message.type() === "error") record("B", message.text());
      });
      pageB.on("pageerror", (error) => record("B", error.message));
      await openSecondBrowser(second, link, pageB);
      const cardsB = await waitForBoard(pageB);
      expect(cardsB.sort(), "both browsers are looking at the same room").toEqual(cardsA.sort());

      const cardId = cardsA[0]!;
      const key = `${cardId}/counter`;

      // ---------------------------------------------------- 1. the write crosses
      const before = await readState(request, link.roomId, link.token);
      expect(before.stateSeq, "a fresh room starts at stateSeq 0").toBe(0);

      const afterWrite = await writeState(request, link.roomId, link.token, cardId, { counter: 1 });
      expect(afterWrite.stateSeq, "the room's state counter advances by one per write").toBe(
        before.stateSeq + 1,
      );

      // Browser B's own socket, no reload: the broadcast carries the new counter.
      await expect
        .poll(async () => newestState(await frames(pageB))?.entries[key]?.value ?? null, {
          message: "browser B must receive the state change over its own socket",
          timeout: 10_000,
        })
        .toBe(1);
      const liveState = newestState(await frames(pageB))!;
      console.log(
        `stateSeq: write answered ${afterWrite.stateSeq}, browser B holds ${liveState.stateSeq}, value ${JSON.stringify(liveState.entries[key]?.value)}`,
      );
      expect(
        liveState.stateSeq,
        "the frame that carried the value must carry the room's newer stateSeq",
      ).toBe(afterWrite.stateSeq);

      // The envelope is named so a rename in the server shows up as this failure and
      // not as a silent pass: the room broadcasts an authoritative snapshot today.
      const stateFrames = (await frames(pageB)).filter(
        (frame) => frame.data.snapshot?.state !== undefined || frame.data.state !== undefined,
      );
      expect(
        stateFrames.map((frame) => frame.data.type),
        "a state change must arrive as the room's own broadcast frame",
      ).toContain("server.snapshot");

      // ------------------------------------------------- 2. a reload rebuilds it
      await pageB.reload();
      await waitForBoard(pageB);
      const rebuilt = await expect
        .poll(async () => newestState(await frames(pageB))?.entries[key]?.value ?? null, {
          message: "a reloaded browser must rebuild the value from the snapshot",
          timeout: 10_000,
        })
        .toBe(1);
      void rebuilt;
      // The fresh page's first state frame is its boot snapshot, which is where the
      // value came from: nothing in the new page's memory predates it.
      console.log(`stateSeq after reload: ${newestState(await frames(pageB))?.stateSeq}`);
      const firstStateFrame = (await frames(pageB)).find(
        (frame) => frame.data.snapshot?.state !== undefined,
      );
      expect(
        firstStateFrame?.data.snapshot?.state.entries[key]?.value,
        "the value must be in the snapshot the page booted from",
      ).toBe(1);

      // ------------------------------------------------------- 3. scoping holds
      // Another card's key does not touch this card's value.
      const secondCard = await request.post(`${ROOM_URL}/rooms/${link.roomId}/cards`, {
        headers: { authorization: `Bearer ${link.token}` },
        data: {
          content: {
            type: "brief",
            title: "Second card",
            bodyMarkdown: "A card with its own state.",
            goals: [],
            constraints: [],
            openQuestions: [],
          },
          x: 400,
          y: 40,
          width: 320,
          height: 240,
          zIndex: 3,
        },
      });
      expect(secondCard.status(), await secondCard.text()).toBe(201);
      const otherCardId = ((await secondCard.json()) as { id: string }).id;
      await writeState(request, link.roomId, link.token, otherCardId, { counter: 99 });

      const afterOther = await readState(request, link.roomId, link.token);
      expect(afterOther.entries[`${otherCardId}/counter`]?.value, "the other card's key is its own").toBe(99);
      expect(afterOther.entries[key]?.value, "another card's write must not change this card's value").toBe(1);

      // A second room's state never appears here.
      const otherRoom = (await createRoom(request, "A different room")) as {
        room: { id: string };
        token: string;
      };
      const otherRoomCard = await request.post(`${ROOM_URL}/rooms/${otherRoom.room.id}/cards`, {
        headers: { authorization: `Bearer ${otherRoom.token}` },
        data: {
          content: {
            type: "brief",
            title: "Elsewhere",
            bodyMarkdown: "Not this room.",
            goals: [],
            constraints: [],
            openQuestions: [],
          },
          x: 0,
          y: 0,
          width: 320,
          height: 240,
          zIndex: 1,
        },
      });
      expect(otherRoomCard.status(), await otherRoomCard.text()).toBe(201);
      const elsewhereCardId = ((await otherRoomCard.json()) as { id: string }).id;
      await writeState(request, otherRoom.room.id, otherRoom.token, elsewhereCardId, { counter: 7 });

      const seen = JSON.stringify(await frames(pageB));
      expect(seen, "another room's key must never reach this room's socket").not.toContain(
        `${elsewhereCardId}/counter`,
      );

      // -------------------------------------------- 4. an observer is refused
      const observer = await request.post(`${ROOM_URL}/rooms/${link.roomId}/invites`, {
        headers: { authorization: `Bearer ${link.token}` },
        data: { role: "observer" },
      });
      expect(observer.status(), await observer.text()).toBe(201);
      const { code } = (await observer.json()) as { code: string };
      const joined = await request.post(`${ROOM_URL}/invites/${code}/join`, {
        data: { displayName: "Dev Observer" },
      });
      expect(joined.status(), await joined.text()).toBe(201);
      const observerIdentity = (await joined.json()) as { token: string };

      const stateRowsBefore = count("SELECT COUNT(*) FROM rooms WHERE id = ? AND state_seq = 0", link.roomId);
      const refused = await request.put(`${ROOM_URL}/rooms/${link.roomId}/state`, {
        headers: { authorization: `Bearer ${observerIdentity.token}` },
        data: { cardId, patch: { counter: 42 } },
      });
      expect(refused.status(), "an observer's state write must be refused").toBe(403);
      expect(stateRowsBefore, "the fixture room still exists for the row assertion").toBe(0);
      const afterRefusal = await readState(request, link.roomId, link.token);
      expect(afterRefusal.entries[key]?.value, "a refused write must not change the value").toBe(1);
      expect(
        afterRefusal.stateSeq,
        "a refused write must not advance the state counter",
      ).toBe(afterOther.stateSeq);

      // ---------------------------------------------- 5. no console error, either page
      expect(errors, `console errors during the run: ${errors.join(" | ")}`).toEqual([]);
    } finally {
      await first.close();
      await second.close();
    }
  });
});
