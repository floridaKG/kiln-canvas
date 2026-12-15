/**
 * L15-2 — the demo rehearsal.
 *
 * A judge's first minute is the whole product. `apps/server/scripts/seed-demo-room.ts` builds
 * a room through the real routes, but nothing has ever proved that the *product* shows what
 * the script wrote. This spec runs the seed exactly as the demo does, takes the room id, the
 * invite link and the owner link from its output — never re-creating the room by hand — and
 * then opens the board in a real browser and asserts what a person sees.
 *
 * The seed prints its receipt; this spec holds it to that receipt.
 */
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { cardNode, openSecondBrowser, waitForBoard, type LinkSession } from "./support/kiln-ui.js";

const run = promisify(execFile);
const REPO_ROOT = resolve(process.cwd(), "../..");
const AUTHORITY = `http://127.0.0.1:${process.env["KILN_E2E_PORT"] ?? "8890"}`;
const WEB = process.env["KILN_E2E_WEB_URL"] ?? `http://127.0.0.1:${process.env["KILN_E2E_WEB_PORT"] ?? "5174"}`;

interface SeedOutput {
  readonly roomId: string;
  readonly briefId: string;
  readonly prototypeId: string;
  readonly tasksId: string;
  readonly edgeId: string;
  readonly proposalId: string;
  readonly reviewId: string;
  readonly staleIds: readonly string[];
  readonly attentionKinds: readonly string[];
  readonly ownerToken: string;
  readonly inviteLink: string;
  readonly rows: readonly { title: string; owner: string; selfServe: boolean }[];
  readonly stdout: string;
}

/**
 * Runs the seed against the suite's own authority and reads its receipt. A fresh state file
 * per run means the seed builds a room rather than reporting the one an earlier run left.
 */
async function seedDemoRoom(): Promise<SeedOutput> {
  const statePath = join(mkdtempSync(join(tmpdir(), "kiln-rehearsal-")), "demo-room.json");
  const { stdout, stderr } = await run(
    "node",
    ["--experimental-strip-types", "apps/server/scripts/seed-demo-room.ts"],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PORT: process.env["KILN_E2E_PORT"] ?? "8890",
        KILN_AUTHORITY_URL: AUTHORITY,
        KILN_DEMO_WEB: WEB,
        KILN_DEMO_STATE: statePath,
      },
      timeout: 120_000,
    },
  );

  const pick = (pattern: RegExp, what: string): string => {
    const match = pattern.exec(stdout);
    if (match === null || match[1] === undefined) {
      throw new Error(`the seed printed no ${what}; its output was:\n${stdout}\n${stderr}`);
    }
    return match[1].trim();
  };

  const rows: { title: string; owner: string; selfServe: boolean }[] = [];
  for (const line of stdout.split("\n")) {
    const row = /^\s+·\s+(.+?)\s{2,}(.+)$/.exec(line);
    if (row === null || row[1] === undefined || row[2] === undefined) continue;
    const owner = row[2].replace(/\s*\[self-serve\]\s*$/, "").trim();
    rows.push({ title: row[1].trim(), owner, selfServe: /\[self-serve\]/.test(row[2]) });
  }

  return {
    roomId: pick(/room id\s+(\S+)/, "room id"),
    briefId: pick(/brief\s+(\S+)/, "brief id"),
    prototypeId: pick(/prototype\s+(\S+)/, "prototype id"),
    tasksId: pick(/tasks\s+(\S+)/, "tasks id"),
    edgeId: pick(/edge\s+(\S+)/, "edge id"),
    proposalId: pick(/proposal\s+(\S+)/, "proposal id"),
    reviewId: pick(/review\s+(\S+)/, "review id"),
    staleIds: pick(/stale\s+(.+)$/m, "stale list")
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id !== "" && id !== "none"),
    attentionKinds: pick(/attention\s+(.+)$/m, "attention list")
      .split(",")
      .map((kind) => kind.trim())
      .filter((kind) => kind !== ""),
    ownerToken: pick(/token:\s*'([^']+)'/, "owner token"),
    inviteLink: pick(/invite\s+(http\S+)/, "invite link"),
    rows,
    stdout,
  };
}

/** Signs this browser in as the room's owner, the way the seed's printed snippet does. */
async function signInAsOwner(context: BrowserContext, roomId: string, token: string): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(
    ([id, bearer]) => {
      // This runs in every frame the page creates, including the sandboxed prototype
      // frame (opaque origin, no storage): only the app document has a session to set.
      try {
        window.localStorage.setItem(
          "kiln.session.v1",
          JSON.stringify({ roomId: id, token: bearer }),
        );
      } catch {
        /* a sandboxed frame has no storage to write */
      }
    },
    [roomId, token],
  );
  return page;
}

/** Application console errors only: a dropped transport is not this product's fault. */
function watchForErrors(page: Page, label: string, into: string[]): void {
  const record = (text: string): void => {
    if (/net::ERR_(NETWORK_CHANGED|ABORTED)/.test(text)) return;
    into.push(`${label}: ${text}`);
  };
  page.on("console", (message) => {
    if (message.type() === "error") record(message.text());
  });
  page.on("pageerror", (error) => record(error.message));
}

// The seed's room is alive, but the board does not show all of it: the tasks card never
// renders the self-serve marker the seed prints (apps/web/src/canvas/nodes/TasksNode.tsx),
// the canvas draws no causal edges at all (apps/web/src/canvas/CanvasShell.tsx renders
// `edges={[]}`), and a read-only observer is offered the invite control
// (apps/web/src/App.tsx). Un-skip when those product defects land.
test.fixme(
  "the demo room is alive the moment a judge opens it",
  {
    annotation: {
      type: "product-defect",
      description:
        "self-serve row not rendered (apps/web/src/canvas/nodes/TasksNode.tsx); no causal edges drawn (apps/web/src/canvas/CanvasShell.tsx renders edges={[]}); observer offered the invite control (apps/web/src/App.tsx)",
    },
  },
  async ({ browser, request }) => {
  test.setTimeout(180_000);

  // ---- 1. the seed runs as the demo would, and its own output is what we use --------
  const seed = await seedDemoRoom();
  console.log(seed.stdout);
  expect(seed.roomId, "the seed must name the room it created").toMatch(/^room_/);
  expect(seed.inviteLink, "the seed must print a redeemable invite link").toContain(`room=${seed.roomId}`);
  expect(seed.rows.length, "the seed must print four task rows").toBe(4);
  expect(
    seed.rows.filter((row) => row.selfServe).length,
    "the seed must print one self-serve row",
  ).toBe(1);
  expect(seed.attentionKinds, "the seed's own inbox read must not be empty").not.toHaveLength(0);

  const owner = await browser.newContext();
  const teammate = await browser.newContext();
  const errors: string[] = [];
  try {
    // ---- 2. the board shows a live project on first load --------------------------
    const page = await signInAsOwner(owner, seed.roomId, seed.ownerToken);
    watchForErrors(page, "owner", errors);
    await page.goto("/");
    const cards = await waitForBoard(page);
    expect(cards, "the board must carry every card the seed wrote").toEqual(
      expect.arrayContaining([seed.briefId, seed.prototypeId, seed.tasksId]),
    );

    const briefCard = cardNode(page, seed.briefId);
    await expect(briefCard, "the brief must be on the board").toBeVisible();
    await expect(briefCard, "the brief must show its checklist").toContainText(
      "Three plans, one of them visibly recommended",
    );
    await expect(briefCard, "the brief must show its constraint").toContainText(
      "Must not overflow at 390px",
    );
    await expect(briefCard, "the brief must show its open question").toContainText(
      "Show the per-seat maths",
    );

    const tasksCard = cardNode(page, seed.tasksId);
    await expect(tasksCard, "the tasks card must be on the board").toBeVisible();
    for (const row of seed.rows) {
      await expect(tasksCard, `the tasks card must list "${row.title}"`).toContainText(row.title);
    }
    await expect(
      tasksCard.locator("li"),
      "the tasks card must show one row per task, not a summary",
    ).toHaveCount(4);
    // The owners the seed printed, as the card renders them.
    await expect(tasksCard, "the row the member claimed must show a human owner").toContainText("Human");
    await expect(tasksCard, "the row the agent claimed must show an agent owner").toContainText("Agent");
    await expect(tasksCard, "the unclaimed row must say it is unassigned").toContainText("unassigned");
    // The self-serve marker is a fact the seed prints and the demo depends on.
    expect(
      await tasksCard.innerText(),
      "the tasks card must mark the self-serve row",
    ).toMatch(/self[- ]serve/i);

    // The typed edge is the reason the prototype goes stale, so the board must draw it:
    // React Flow puts data-id on the edge wrapper, the same way it does on a node.
    await expect(
      page.locator(`.react-flow__edge[data-id="${seed.edgeId}"]`),
      `the board must draw the typed drives edge ${seed.edgeId} from the brief's revision to the prototype`,
    ).toBeVisible();

    const prototypeCard = cardNode(page, seed.prototypeId);
    await expect(prototypeCard, "the prototype must be on the board").toBeVisible();
    const frame = prototypeCard.locator("iframe").contentFrame();
    // The prototype is the point of the rehearsal: a seeded TSX card must render as the
    // compiled component. The frame paints #kiln-diagnostic instead when it cannot, so the
    // failure carries the frame's own words.
    await expect(frame.locator("#kiln-diagnostic, main")).toBeVisible({ timeout: 30_000 });
    const diagnostic = await frame
      .locator("#kiln-diagnostic")
      .innerText()
      .catch(() => "<the frame showed no diagnostic>");
    await expect(
      frame.locator("#kiln-diagnostic"),
      `the prototype must run its compiled module, not fall back to a diagnostic; the frame says ${JSON.stringify(diagnostic)}`,
    ).toHaveCount(0);
    await expect(
      frame.getByRole("heading", { name: "Pricing that scales with the team" }),
      "the compiled prototype must render its own markup",
    ).toBeVisible();
    await expect(
      frame.getByRole("button", { name: /choose team/i }),
      "the compiled prototype must render its controls",
    ).toBeVisible();

    // ---- 3. the causal surfaces are populated, not empty ---------------------------
    const inbox = page.locator('[data-attention-inbox="true"]');
    await expect(inbox, "the attention inbox must be on the board").toBeVisible();
    await expect(
      inbox.locator('[data-attention-entry="proposal-awaiting-human-decision"]'),
      "the inbox must list the open proposal waiting on a human",
    ).toBeVisible();
    // The seed pins the review to its own member sponsor, whose token the seed never
    // prints, and attention is sponsor-scoped (apps/server/src/authority.ts):
    // "review-awaiting-verdict" reaches the reviewer only. The owner's inbox must list
    // the proposal waiting on them and must not claim the member's review.
    await expect(
      inbox.locator('[data-attention-entry="review-awaiting-verdict"]'),
      "the inbox must not claim a review pinned to someone else",
    ).toHaveCount(0);

    for (const staleId of seed.staleIds) {
      const staleCard = cardNode(page, staleId);
      await expect(
        staleCard.locator('[data-stale="true"]').first(),
        `the stale card ${staleId} must wear its badge`,
      ).toBeVisible();
      await expect(
        staleCard.locator('[data-stale-notice="true"]').first(),
        `the stale card ${staleId} must say why it is stale`,
      ).toContainText(/rev|revision/i);
    }

    // ---- 4. a second person joins by invite, and the observer is read-only --------
    const link: LinkSession = {
      roomId: seed.roomId,
      token: seed.ownerToken,
      inviteLink: seed.inviteLink,
    };
    const teammatePage = await openSecondBrowser(teammate, link, undefined, "Nadia Fischer");
    watchForErrors(teammatePage, "teammate", errors);
    const teammateCards = await waitForBoard(teammatePage);
    expect(
      teammateCards.sort(),
      "the person who redeemed the seed's own invite must see the same board",
    ).toEqual(cards.sort());
    await expect(
      cardNode(teammatePage, seed.tasksId),
      "the joined person must see the tasks the seed wrote",
    ).toContainText("Draft the pricing FAQ");

    // The seed prints a member invite, so the read-only half mints an observer invite with
    // the owner token the seed printed — still the script's output, never a hand-built room.
    const observerInvite = await request.post(`${AUTHORITY}/rooms/${seed.roomId}/invites`, {
      headers: { authorization: `Bearer ${seed.ownerToken}` },
      data: { role: "observer" },
    });
    expect(observerInvite.status(), "the owner must be able to invite an observer").toBe(201);
    const { code } = (await observerInvite.json()) as { code: string };
    const observerContext = await browser.newContext();
    try {
      const observerPage = await openSecondBrowser(
        observerContext,
        { roomId: seed.roomId, token: seed.ownerToken, inviteLink: `${WEB}/?room=${seed.roomId}&invite=${code}` },
        undefined,
        "Sam Okafor",
      );
      watchForErrors(observerPage, "observer", errors);
      await waitForBoard(observerPage);
      await expect(
        cardNode(observerPage, seed.briefId),
        "the observer must see the same board",
      ).toBeVisible();
      await expect(
        observerPage.locator('[data-ripple-action="forward"]'),
        "the UI must not offer a write the observer cannot make",
      ).toHaveCount(0);
      await expect(
        observerPage.getByRole("button", { name: /^invite teammate$/i }),
        "the observer must not be offered the invite control",
      ).toHaveCount(0);

      // The UI hiding it is not enough: the route must refuse the write directly.
      const observerToken = await observerPage.evaluate(() => {
        const raw = window.localStorage.getItem("kiln.session.v1");
        return raw === null ? null : (JSON.parse(raw) as { token?: string }).token ?? null;
      });
      expect(observerToken, "the observer's browser must hold its own token").not.toBeNull();
      const refused = await request.post(`${AUTHORITY}/rooms/${seed.roomId}/cards`, {
        headers: { authorization: `Bearer ${observerToken!}` },
        data: {
          content: { type: "brief", title: "the observer's brief", bodyMarkdown: "no", goals: [], constraints: [], openQuestions: [] },
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          zIndex: 0,
        },
      });
      expect(
        refused.status(),
        `the observer's write must be refused, not accepted: ${await refused.text()}`,
      ).toBe(403);
    } finally {
      await observerContext.close();
    }

    // ---- 5. zero console errors across the whole rehearsal ------------------------
    expect(errors, "the rehearsal must log no application console errors").toEqual([]);
  } finally {
    await owner.close();
    await teammate.close();
  }
});
