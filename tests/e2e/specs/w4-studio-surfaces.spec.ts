import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { AGENT_SCOPES, ROOM_URL, issueAgentToken } from "./support/kiln.js";
import { cardNode, inviteTeammate, openSecondBrowser, waitForBoard } from "./support/kiln-ui.js";
import { headRevision, landRevision, rest } from "./support/hero.js";

/**
 * W4/L12b/L12c studio surfaces, driven in a real Chromium against the real stack:
 *
 *   1. RacePanel synthesize-to-accept: fork a prototype, race it, synthesize the
 *      cherry-pick through POST /rooms/:id/merges/:mergeId/synthesize from the UI,
 *      then have the human owner accept the candidate the server composed.
 *   2. Merge Studio section picker: pick sections from two branches, compose, and
 *      verify the candidate and its check run render honestly (and nothing accepts).
 *   3. Time-Travel scrubber: replay the room at an earlier seq and back to head,
 *      verifying the replayed board reflects what existed then and writes nothing.
 *   4. Approval Queue: batch-accept promotes the passing subset while failing and
 *      stale proposals stay put, and an observer/agent cannot accept.
 *
 * Each test boots its own room through the canvas (POST /rooms), so no test depends
 * on another's cards. Every page in a test is watched for console errors and page
 * errors; each test ends with an empty trap.
 */

const CHECK_BAR = [
  { kind: "console-error", checkId: "chk_studio001", label: "Loads without a console error", maxErrors: 0 },
  {
    kind: "contrast",
    checkId: "chk_studio002",
    label: "The hero heading clears 4.5:1 contrast",
    selector: "#hero",
    minRatio: 4.5,
  },
  {
    kind: "dom-assertion",
    checkId: "chk_studio003",
    label: "The count control is on the page",
    selector: "#bump",
    assertion: "exists",
  },
];

/**
 * A prototype that clears both evaluators the room ships: the visual evaluator a
 * race trial runs (real browser) and the static evaluator the approval queue and
 * merge synthesizer run. The static contrast check resolves colours from rules on
 * the matched element itself, so `#hero` carries its own background-color.
 */
const PROTOTYPE_SOURCE = {
  html: [
    '<main id="app">',
    '  <h1 id="hero">Autoresearch canvas</h1>',
    '  <p class="lede">Two humans, two agents, one board.</p>',
    '  <button id="bump" type="button">Bump the count</button>',
    '  <p id="count">count: 0</p>',
    "</main>",
  ].join("\n"),
  css: [
    "body { margin: 0; font-family: system-ui, sans-serif; background-color: #ffffff; }",
    "#app { padding: 16px; color: #111111; }",
    "#hero { color: #111111; background-color: #ffffff; }",
    "#count { font-variant-numeric: tabular-nums; }",
    ".card { width: 560px; }",
  ].join("\n"),
  js: [
    "let n = 0;",
    "const count = document.getElementById('count');",
    "document.getElementById('bump').addEventListener('click', () => {",
    "  n += 1;",
    "  count.textContent = 'count: ' + n;",
    "});",
  ].join("\n"),
};

const PROTOTYPE_CONTENT = {
  type: "prototype",
  title: "Studio prototype",
  source: PROTOTYPE_SOURCE,
  viewport: "desktop",
  checkBar: CHECK_BAR,
};

/**
 * The check bar a raced card pins. The suite boots the server with the visual
 * evaluator, which measures console errors and overflow in a real browser and
 * reports the static-only kinds as `skipped`; a trial with a skipped check is never
 * kept, so a race that must produce a kept winner uses only browser-measurable
 * checks. `console-error` is also statically resolvable, so the same suite gates
 * the merge synthesizer's candidate.
 */
const RACE_CHECK_BAR = [
  { kind: "console-error", checkId: "chk_race0001", label: "Loads without a console error", maxErrors: 0 },
];

interface ConsoleTrap {
  readonly errors: string[];
  watch(page: Page, who: string): void;
}

function consoleTrap(): ConsoleTrap {
  const errors: string[] = [];
  return {
    errors,
    watch(page: Page, who: string) {
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`${who} console: ${message.text()}`);
      });
      page.on("pageerror", (error) => errors.push(`${who} pageerror: ${error.message}`));
    },
  };
}

interface StoredSession {
  token: string;
  roomId: string;
}

async function storedSession(page: Page): Promise<StoredSession> {
  const session = await page.evaluate(() => {
    const raw = window.localStorage.getItem("kiln.session.v1");
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { token?: string; roomId?: string };
    return parsed.token === undefined || parsed.roomId === undefined
      ? null
      : { token: parsed.token, roomId: parsed.roomId };
  });
  if (session === null) throw new Error("this browser kept no session");
  return session;
}

/** A fresh room through the canvas boot, with the owner's own bearer. */
async function openOwnerBoard(
  browser: Browser,
  trap: ConsoleTrap,
  viewport: { width: number; height: number } = { width: 1440, height: 900 },
): Promise<{ context: BrowserContext; page: Page; session: StoredSession }> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  trap.watch(page, "owner");
  await page.goto("/");
  await waitForBoard(page);
  const session = await storedSession(page);
  return { context, page, session };
}

/** Creates a prototype card through the authority's own REST route. */
async function createPrototypeCard(
  request: APIRequestContext,
  roomId: string,
  token: string,
  content: Record<string, unknown>,
  placement: { x: number; y: number; width: number; height: number; zIndex?: number },
): Promise<{ id: string }> {
  return rest<{ id: string }>(request, "POST", `/rooms/${roomId}/cards`, {
    token,
    data: {
      content,
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      zIndex: placement.zIndex ?? 2,
    },
  });
}

/** Drives a React-controlled range input the way a human drag does. */
async function setRangeValue(input: Locator, value: number): Promise<void> {
  await input.evaluate((element, next) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter === undefined) throw new Error("no native value setter for the scrubber");
    setter.call(element, String(next));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

interface ProposalRow {
  id: string;
  status: string;
  objectId: string;
  baseRevisionId: string;
  author: { kind: string };
  payload: { type: string; title?: string; source?: { html: string; css: string; js: string } };
}

interface FullSnapshot {
  roomId: string;
  seq: number;
  sponsors: Array<{ id: string; displayName: string }>;
  cards: Array<{ id: string; type: string; source?: { html: string; css: string; js: string } }>;
  proposals: ProposalRow[];
  decisions: Array<{ id: string; kind: string }>;
  revisions: Array<{
    revisionId: string;
    objectId: string;
    seq: number;
    parentRevisionId: string | null;
    author: { kind: string; sponsorId?: string };
    payload: { type: string; source?: { html: string; css: string; js: string } };
  }>;
}

function readFullSnapshot(request: APIRequestContext, roomId: string, token: string) {
  return rest<FullSnapshot>(request, "GET", `/rooms/${roomId}`, { token });
}

test.describe.configure({ mode: "serial" });

test("RacePanel synthesizes a cherry-pick through the real synthesize endpoint and the human accepts it", async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000);
  const trap = consoleTrap();
  // A taller window keeps the expanded race panel (in the left selection sidebar)
  // clear of the attention inbox anchored to the canvas's bottom-left.
  const { context, page, session } = await openOwnerBoard(browser, trap, { width: 1440, height: 1200 });
  const { roomId, token } = session;
  try {
    // A prototype of our own, placed to the right of the bootstrapped cards so its
    // expanded race panel never sits under the attention inbox at the canvas's
    // bottom-left. The view is fitted after the card lands so its header is clickable.
    const placed = await createPrototypeCard(
      request,
      roomId,
      token,
      { ...PROTOTYPE_CONTENT, title: "Race source", checkBar: RACE_CHECK_BAR },
      { x: 1700, y: 40, width: 460, height: 420, zIndex: 3 },
    );
    const targetId = placed.id;
    await expect(cardNode(page, targetId), "the prototype must appear on the live board").toBeVisible();
    await page.locator(".react-flow__controls-fitview").click();
    const headBefore = await headRevision(request, roomId, targetId, token);

    // Select the card and open its race panel.
    await cardNode(page, targetId).locator(".card-header").click();
    const variantsToggle = page.getByRole("button", { name: /^variants/i });
    await expect(variantsToggle, "the selected prototype must offer its race panel").toBeVisible();
    await variantsToggle.click();
    const forkButton = page.getByRole("button", { name: /fork & race variants/i });
    await expect(forkButton).toBeEnabled();
    await forkButton.click();

    // The fork races four parameter sets against the room's own check suite.
    await expect(variantsToggle, "the race panel must show the trials it measured").toContainText(
      /[1-9]\d* trials/,
      { timeout: 120_000 },
    );

    const synthesizeButton = page.getByRole("button", { name: /synthesize cherry-pick/i });
    await expect(synthesizeButton, "a kept winner must offer the cherry-pick").toBeEnabled({ timeout: 20_000 });

    // Trigger synthesis from the UI and capture the real endpoint round trip.
    const synthesizeUrl = new RegExp(`/rooms/${roomId}/merges/[^/]+/synthesize$`);
    const synthesizeResponse = page.waitForResponse(
      (response) => response.request().method() === "POST" && synthesizeUrl.test(new URL(response.url()).pathname),
    );
    await synthesizeButton.click();
    const synthesized = await synthesizeResponse;
    expect(synthesized.status(), "POST /merges/:id/synthesize must answer 200").toBe(200);
    const synthBody = (await synthesized.json()) as {
      merge: { id: string; status: string; candidateRevisionId: string | null };
      candidateRevisionId: string | null;
      revision: { revisionId: string };
      run: { status: string; results: Array<{ status: string }> };
    };
    expect(synthBody.candidateRevisionId, "a green synthesis must name its candidate").not.toBeNull();
    expect(synthBody.merge.status, "the merge must move to synthesized").toBe("synthesized");
    expect(synthBody.run.status, "the synthesized candidate must pass the loop's suite").toBe("passed");
    expect(synthBody.merge.candidateRevisionId).toBe(synthBody.candidateRevisionId);

    // The synthesized candidate surfaces as the human-only accept control.
    const acceptButton = page.getByRole("button", { name: /into this card$/i });
    await expect(acceptButton, "the pending cherry-pick must offer a human accept").toBeVisible();

    const acceptUrl = new RegExp(`/rooms/${roomId}/merges/${synthBody.merge.id}/accept$`);
    const acceptResponse = page.waitForResponse(
      (response) => response.request().method() === "POST" && acceptUrl.test(new URL(response.url()).pathname),
    );
    await acceptButton.click();
    const accepted = await acceptResponse;
    expect(accepted.status(), "POST /merges/:id/accept must answer 200").toBe(200);
    const acceptBody = (await accepted.json()) as {
      status: string;
      acceptedBy: { kind: string; sponsorId: string } | null;
      candidateRevisionId: string | null;
    };
    expect(acceptBody.status, "the merge must land as accepted").toBe("accepted");
    expect(acceptBody.acceptedBy?.kind, "only a human may accept a cherry-pick").toBe("human");

    // The accepted revision is the card's new head, parented on the synthesized candidate.
    const headAfter = await headRevision(request, roomId, targetId, token);
    expect(headAfter, "accepting must append a new head revision").not.toBe(headBefore);
    expect(headAfter).not.toBe(synthBody.candidateRevisionId);
    expect(acceptBody.candidateRevisionId, "the accepted merge names the revision it landed").toBe(headAfter);
    const cardHistory = await rest<{
      headRevisionId: string;
      revisions: Array<{
        revisionId: string;
        seq: number;
        parentRevisionId: string | null;
        author: { kind: string };
        payload: { type: string; source?: { html: string } };
      }>;
    }>(request, "GET", `/rooms/${roomId}/cards/${targetId}/history`, { token });
    const landed = cardHistory.revisions.find((entry) => entry.revisionId === headAfter);
    expect(landed, "the accepted head must be in the card's own chain").toBeDefined();
    expect(landed!.parentRevisionId, "the accepted revision's parent is the synthesized candidate").toBe(
      synthBody.candidateRevisionId,
    );
    expect(landed!.author.kind).toBe("human");
    expect(landed!.payload.type).toBe("prototype");

    // The merge branch the synthesizer created carries the accepted revision.
    const roomHistory = await rest<{
      branches: Array<{ id: string; name: string; objectId: string; headRevisionId: string }>;
    }>(request, "GET", `/rooms/${roomId}/history`, { token });
    const mergeBranch = roomHistory.branches.find((branch) => branch.name === `merge ${synthBody.merge.id}`);
    expect(mergeBranch, "synthesis must record a merge branch").toBeDefined();
    expect(mergeBranch!.objectId).toBe(targetId);
    expect(mergeBranch!.headRevisionId, "the merge branch must keep the accepted revision").toBe(headAfter);

    // The live card now carries the accepted content, and the accept control is gone.
    const snapshot = await readFullSnapshot(request, roomId, token);
    const cardNow = snapshot.cards.find((card) => card.id === targetId);
    expect(cardNow, "the target card must still exist").toBeDefined();
    const headRow = snapshot.revisions.find((revision) => revision.revisionId === headAfter);
    expect(headRow?.payload.source?.html, "the head payload must carry prototype source").toContain('id="hero"');
    await expect(acceptButton, "accepting must clear the pending cherry-pick control").toHaveCount(0);

    expect(trap.errors, `the synthesize/accept flow must be console-clean:\n${trap.errors.join("\n")}`).toEqual([]);
  } finally {
    await context.close();
  }
});

test("Merge Studio picks sections across two branches and composes a measured candidate", async ({
  browser,
  request,
}) => {
  test.setTimeout(120_000);
  const trap = consoleTrap();
  const { context, page, session } = await openOwnerBoard(browser, trap);
  const { roomId, token } = session;
  try {
    // Two prototype cards whose TSX each exposes a `head` and a `body` section, with
    // different content, so the compose can prove which branch each section came from.
    const frameTsx = [
      "export default function FramePrototype() {",
      "  return (",
      '    <main id="app">',
      '      <header id="head">Frame head A</header>',
      '      <section id="body">Frame body A</section>',
      "    </main>",
      "  );",
      "}",
    ].join("\n");
    const otherTsx = [
      "export default function OtherPrototype() {",
      "  return (",
      '    <main id="app">',
      '      <header id="head">Other head B</header>',
      '      <section id="body">Other body B</section>',
      "    </main>",
      "  );",
      "}",
    ].join("\n");
    const frameContent = {
      type: "prototype",
      title: "Frame branch",
      source: {
        html: [
          '<main id="app">',
          '  <h1 id="hero">Merge frame</h1>',
          '  <button id="bump" type="button">Bump</button>',
          '  <p id="count">count: 0</p>',
          "</main>",
        ].join("\n"),
        css: "body { background-color: #ffffff; } #hero { color: #111111; background-color: #ffffff; }",
        js: frameTsx,
      },
      viewport: "desktop",
      checkBar: CHECK_BAR,
    };
    const otherContent = {
      type: "prototype",
      title: "Other branch",
      source: {
        html: '<main id="app"><h1 id="hero">Other branch</h1></main>',
        css: "body { background-color: #ffffff; } #hero { color: #111111; background-color: #ffffff; }",
        js: otherTsx,
      },
      viewport: "desktop",
      checkBar: CHECK_BAR,
    };
    const frameCard = await createPrototypeCard(request, roomId, token, frameContent, {
      x: 40,
      y: 700,
      width: 420,
      height: 360,
      zIndex: 3,
    });
    const otherCard = await createPrototypeCard(request, roomId, token, otherContent, {
      x: 520,
      y: 700,
      width: 420,
      height: 360,
      zIndex: 3,
    });
    await expect(cardNode(page, frameCard.id)).toBeVisible();
    await expect(cardNode(page, otherCard.id)).toBeVisible();

    const frameHead = await headRevision(request, roomId, frameCard.id, token);
    const otherHead = await headRevision(request, roomId, otherCard.id, token);

    // A loop on the frame card pins the suite the compose measures against.
    await rest(request, "POST", `/rooms/${roomId}/loops`, {
      token,
      data: { objectId: frameCard.id, metricName: "checks-passing", direction: "maximize", iterationBudget: 12 },
    });

    // One branch per card, both keeping their head revision.
    const frameBranch = await rest<{ id: string; name: string; headRevisionId: string }>(
      request,
      "POST",
      `/rooms/${roomId}/branches`,
      { token, data: { objectId: frameCard.id, name: "frame", fromRevisionId: frameHead } },
    );
    const otherBranch = await rest<{ id: string; name: string; headRevisionId: string }>(
      request,
      "POST",
      `/rooms/${roomId}/branches`,
      { token, data: { objectId: otherCard.id, name: "other", fromRevisionId: otherHead } },
    );

    await page.locator('[data-open-merge-studio="true"]').click();
    const dialog = page.locator('[role="dialog"][aria-labelledby="merge-studio-title"]');
    await expect(dialog, "the Merge Studio modal must open").toBeVisible();

    const sourceSelect = dialog.locator('select[data-merge-branch="source"]');
    const targetSelect = dialog.locator('select[data-merge-branch="target"]');
    await expect(sourceSelect.locator("option"), "both prototype branches must be offered").toHaveCount(3);

    await sourceSelect.selectOption({ value: frameBranch.id });
    const sourceSection = dialog.locator('[data-merge-section="head"][data-side="source"]');
    await expect(sourceSection, "the frame branch's kept sections must load").toBeVisible();
    await sourceSection.click();
    await expect(sourceSection, "the picked frame section must read selected").toHaveAttribute(
      "data-selected",
      "true",
    );

    await targetSelect.selectOption({ value: otherBranch.id });
    const targetSection = dialog.locator('[data-merge-section="body"][data-side="target"]');
    await expect(targetSection, "the other branch's kept sections must load").toBeVisible();
    await targetSection.click();
    await expect(targetSection).toHaveAttribute("data-selected", "true");

    const readyNote = dialog.locator('[data-merge-ready="true"]');
    await expect(readyNote, "picking one section per branch must clear the compose blocker").toBeVisible();
    const composeButton = dialog.locator('[data-merge-compose="true"]');
    await expect(composeButton).toBeEnabled();

    const composeUrl = new RegExp(`/rooms/${roomId}/merges/[^/]+/compose$`);
    const composeResponse = page.waitForResponse(
      (response) => response.request().method() === "POST" && composeUrl.test(new URL(response.url()).pathname),
    );
    await composeButton.click();
    const composed = await composeResponse;
    expect(composed.status(), "POST /merges/:id/compose must answer 200").toBe(200);
    const composeBody = (await composed.json()) as {
      mergeId: string;
      revisionId: string;
      green: boolean;
      sections: Array<{ key: string; fromBranchId: string }>;
      source: { html: string; css: string; js: string };
      run: { status: string; results: Array<{ status: string }> };
    };
    expect(composeBody.green, "the composed candidate must be green").toBe(true);
    expect(composeBody.sections.map((section) => section.key)).toEqual(["head", "body"]);
    expect(composeBody.sections[0]!.fromBranchId).toBe(frameBranch.id);
    expect(composeBody.sections[1]!.fromBranchId).toBe(otherBranch.id);
    expect(composeBody.source.js, "the composed module carries the frame's picked section").toContain(
      "Frame head A",
    );
    expect(composeBody.source.js, "the composed module carries the other branch's picked section").toContain(
      "Other body B",
    );
    expect(composeBody.source.js, "a section that was not picked must not leak into the compose").not.toContain(
      "Frame body A",
    );
    expect(composeBody.source.js).not.toContain("Other head B");
    expect(composeBody.run.status).toBe("passed");

    // The composed result renders in the modal with its sections and measured checks.
    const candidate = dialog.locator('[data-merge-candidate="true"]');
    await expect(candidate, "the composed candidate panel must render").toBeVisible();
    await expect(dialog.locator('[data-merge-candidate-green="true"]')).toHaveText(/green/i);
    await expect(dialog.locator('[data-merge-outcome="true"]')).toContainText(/checks green/i);
    await expect(dialog.locator('[data-merge-run-summary="true"]')).toContainText(/3\/3 checks passed/i);
    await expect(dialog.locator('[data-merge-run-summary="true"]')).toContainText(/run passed/i);
    await expect(dialog.locator('[data-merge-candidate-section="head"]')).toContainText("from frame");
    await expect(dialog.locator('[data-merge-candidate-section="body"]')).toContainText("from other");
    await expect(dialog.locator('[data-merge-check][data-check-status="passed"]')).toHaveCount(3);

    // Composing stores the candidate revision on the target card, but it never accepts:
    // the card's live content stays what it was and no decision is recorded.
    const targetHeadAfter = await headRevision(request, roomId, otherCard.id, token);
    expect(targetHeadAfter, "the stored candidate is the target card's new head revision").toBe(
      composeBody.revisionId,
    );
    const afterCompose = await readFullSnapshot(request, roomId, token);
    const targetCardNow = afterCompose.cards.find((card) => card.id === otherCard.id);
    expect(targetCardNow?.source?.html, "composing must not replace the target card's content").toBe(
      otherContent.source.html,
    );
    expect(afterCompose.decisions, "composing must record no approval decision").toEqual([]);
    const storedCandidate = afterCompose.revisions.find((entry) => entry.revisionId === composeBody.revisionId);
    expect(storedCandidate, "the composed candidate revision must be stored").toBeDefined();
    expect(storedCandidate!.objectId).toBe(otherCard.id);
    expect(storedCandidate!.payload.source?.html, "the stored candidate carries the frame's markup").toBe(
      frameContent.source.html,
    );

    await dialog.getByRole("button", { name: /^done$/i }).click();
    await expect(dialog).toBeHidden();
    expect(trap.errors, `the Merge Studio flow must be console-clean:\n${trap.errors.join("\n")}`).toEqual([]);
  } finally {
    await context.close();
  }
});

test("Time travel scrubs back to an earlier seq and forward to head without writing", async ({ browser, request }) => {
  test.setTimeout(120_000);
  const trap = consoleTrap();
  const { context, page, session } = await openOwnerBoard(browser, trap);
  const { roomId, token } = session;
  try {
    const before = await readFullSnapshot(request, roomId, token);
    const beforeSeq = before.seq;
    expect(beforeSeq, "the bootstrapped room must already have a sequence to scrub to").toBeGreaterThanOrEqual(1);
    const existingCard = before.cards[0]!.id;

    // A card created after `beforeSeq`: present at head, absent when replaying before it.
    const lateCard = await rest<{ id: string }>(request, "POST", `/rooms/${roomId}/cards`, {
      token,
      data: {
        content: {
          type: "brief",
          title: "Landed after the scrub point",
          bodyMarkdown: "This card must not exist at the earlier sequence.",
          goals: [],
          constraints: [],
          openQuestions: [],
        },
        x: 40,
        y: 620,
        width: 360,
        height: 220,
        zIndex: 2,
      },
    });
    await expect(cardNode(page, lateCard.id), "the new card must appear on the live board").toBeVisible();
    const head = await readFullSnapshot(request, roomId, token);
    const headSeq = head.seq;
    expect(headSeq, "creating a card must advance the room head").toBeGreaterThan(beforeSeq);

    await page.locator('[data-open-time-travel="true"]').click();
    const dialog = page.locator('[role="dialog"][aria-labelledby="time-travel-title"]');
    await expect(dialog, "the Time Travel modal must open").toBeVisible();
    await expect(dialog.locator('[data-time-travel-readonly="true"]')).toContainText(/nothing here writes/i);

    const replayBoard = dialog.locator('[data-time-travel-board="true"]');
    const label = dialog.locator('[data-time-travel-label="true"]');
    await expect(replayBoard, "the modal must load the replay at head").toBeVisible({ timeout: 20_000 });
    await expect(replayBoard).toHaveAttribute("data-time-travel-seq", String(headSeq));
    await expect(label).toHaveText(`rev ${headSeq} of ${headSeq} · read-only`);
    await expect(
      replayBoard.locator(`.react-flow__node[data-id="${lateCard.id}"]`),
      "the head replay must show the card that exists now",
    ).toBeVisible();

    // Scrub back to the sequence before the late card landed.
    const scrubber = dialog.locator('input[data-time-travel-scrubber="true"]');
    await expect(scrubber).toHaveValue(String(headSeq));
    await setRangeValue(scrubber, beforeSeq);
    await expect(replayBoard, "the board must replay the requested sequence").toHaveAttribute(
      "data-time-travel-seq",
      String(beforeSeq),
      { timeout: 20_000 },
    );
    await expect(label, "the label must name the sequence being replayed").toHaveText(
      `rev ${beforeSeq} of ${headSeq} · read-only`,
    );
    await expect(
      replayBoard.locator(`.react-flow__node[data-id="${lateCard.id}"]`),
      "a card created after the scrub point must not exist in the earlier replay",
    ).toHaveCount(0);
    await expect(
      replayBoard.locator(`.react-flow__node[data-id="${existingCard}"]`),
      "a card that existed at the scrub point must still be on the replayed board",
    ).toBeVisible();

    // Scrub forward to head again: the late card returns.
    await setRangeValue(scrubber, headSeq);
    await expect(replayBoard, "scrubbing forward must replay head").toHaveAttribute(
      "data-time-travel-seq",
      String(headSeq),
      { timeout: 20_000 },
    );
    await expect(label).toHaveText(`rev ${headSeq} of ${headSeq} · read-only`);
    await expect(replayBoard.locator(`.react-flow__node[data-id="${lateCard.id}"]`)).toBeVisible();

    // Scrubbing is a read: the room's head and rows are untouched.
    const after = await readFullSnapshot(request, roomId, token);
    expect(after.seq, "time travel must never write room state").toBe(headSeq);
    expect(after.cards.some((card) => card.id === lateCard.id)).toBe(true);

    await dialog.getByRole("button", { name: /^done$/i }).click();
    await expect(dialog).toBeHidden();
    expect(trap.errors, `the time-travel flow must be console-clean:\n${trap.errors.join("\n")}`).toEqual([]);
  } finally {
    await context.close();
  }
});

test("Approval Queue batch-accepts the passing subset and refuses observers and agents", async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);
  const trap = consoleTrap();
  const { context, page, session } = await openOwnerBoard(browser, trap);
  const { roomId, token } = session;
  let observerContext: BrowserContext | null = null;
  try {
    // An observer joins through the real invite flow, so the room's role scopes
    // are the ones the authority minted, not a hand-built token.
    const observerLink = await inviteTeammate(page, "observer");
    observerContext = await browser.newContext();
    const observer = await openSecondBrowser(
      observerContext,
      { roomId: "", token: "", inviteLink: observerLink },
      undefined,
      "Dev Rao",
    );
    trap.watch(observer, "observer");
    await waitForBoard(observer);
    const observerToken = (await storedSession(observer)).token;

    const agent = await issueAgentToken(request, roomId, token, AGENT_SCOPES, "Ada's Agent");

    // One prototype card, then a second revision so an older base can be made stale.
    const placed = await createPrototypeCard(request, roomId, token, PROTOTYPE_CONTENT, {
      x: 40,
      y: 700,
      width: 460,
      height: 420,
      zIndex: 3,
    });
    const cardId = placed.id;
    await expect(cardNode(page, cardId)).toBeVisible();
    const baseHead = await headRevision(request, roomId, cardId, token);
    const movedHead = await landRevision(
      request,
      roomId,
      cardId,
      token,
      { ...PROTOTYPE_CONTENT, title: "Studio prototype v2" },
      baseHead,
    );
    const currentHead = movedHead.revisionId;
    expect(currentHead).not.toBe(baseHead);

    // Passing: every check passes under the static evaluator the queue runs.
    const passingPayload = {
      ...PROTOTYPE_CONTENT,
      source: {
        ...PROTOTYPE_SOURCE,
        html: PROTOTYPE_SOURCE.html.replace("Two humans, two agents, one board.", "Approved headline."),
      },
    };
    // Failing: the asserted control is gone, so the dom-assertion check fails.
    const failingPayload = {
      ...PROTOTYPE_CONTENT,
      title: "Studio prototype (failing)",
      source: {
        ...PROTOTYPE_SOURCE,
        html: PROTOTYPE_SOURCE.html.replace('<button id="bump" type="button">', '<button type="button">'),
      },
    };

    const createProposal = (payload: Record<string, unknown>, baseRevisionId: string) =>
      rest<{ id: string; status: string }>(request, "POST", `/rooms/${roomId}/proposals`, {
        token: agent.token,
        data: { draft: { objectId: cardId, baseRevisionId, payload }, origin: { kind: "direct" } },
      });

    const passing = await createProposal(passingPayload, currentHead);
    expect(passing.status).toBe("open");
    const failing = await createProposal(failingPayload, currentHead);
    expect(failing.status).toBe("open");
    // Stale: drafted on the revision the card has already moved past.
    const stale = await createProposal(passingPayload, baseHead);
    expect(stale.status).toBe("open");

    // The authority's own queue: one ready, one failing, one stale, and the observer
    // has no backlog to decide because the card is not theirs.
    const queue = await rest<{
      entries: Array<{
        proposal: { id: string };
        checks: { status: string; passed?: number; total?: number; failing?: string[] };
        stale: boolean;
        ready: boolean;
        baseIsHead: boolean;
      }>;
    }>(request, "GET", `/rooms/${roomId}/approvals`, { token });
    expect(queue.entries, "the owner's queue must carry all three proposals").toHaveLength(3);
    const passingEntry = queue.entries.find((entry) => entry.proposal.id === passing.id);
    const failingEntry = queue.entries.find((entry) => entry.proposal.id === failing.id);
    const staleEntry = queue.entries.find((entry) => entry.proposal.id === stale.id);
    expect(passingEntry, "the passing proposal must be queued").toBeDefined();
    expect(passingEntry!.ready).toBe(true);
    expect(passingEntry!.stale).toBe(false);
    expect(passingEntry!.checks.status).toBe("passing");
    expect(failingEntry, "the failing proposal must be queued").toBeDefined();
    expect(failingEntry!.ready).toBe(false);
    expect(failingEntry!.checks.status).toBe("failing");
    expect(failingEntry!.checks.failing?.length ?? 0).toBeGreaterThan(0);
    expect(staleEntry, "the stale proposal must be queued").toBeDefined();
    expect(staleEntry!.stale).toBe(true);
    expect(staleEntry!.ready).toBe(false);
    const observerQueue = await rest<{ entries: unknown[] }>(request, "GET", `/rooms/${roomId}/approvals`, {
      token: observerToken,
    });
    expect(observerQueue.entries, "an observer is not the decider, so the queue is empty for them").toEqual([]);

    // Even when the owner explicitly names the non-passing ids, the room refuses them
    // with its own reason codes and writes nothing. Run this while the failing
    // proposal's base is still the head, so its refusal names the failing checks.
    const beforeRefusal = await readFullSnapshot(request, roomId, token);
    const explicitRefusal = await rest<{
      accepted: unknown[];
      refused: Array<{ proposalId: string; code: string }>;
    }>(request, "POST", `/rooms/${roomId}/approvals/accept`, {
      token,
      data: { proposalIds: [failing.id, stale.id] },
    });
    expect(explicitRefusal.accepted, "no non-passing proposal may be accepted").toEqual([]);
    expect(explicitRefusal.refused.map((entry) => entry.code)).toEqual(["checks-failing", "stale-base"]);
    const afterRefusal = await readFullSnapshot(request, roomId, token);
    expect(afterRefusal.seq, "a fully refused batch must not advance the room").toBe(beforeRefusal.seq);
    expect(afterRefusal.proposals.find((proposal) => proposal.id === failing.id)?.status).toBe("open");
    expect(afterRefusal.proposals.find((proposal) => proposal.id === stale.id)?.status).toBe("open");

    // The owner opens the Approval Queue from the header.
    await page.locator('[data-open-approvals="true"]').click();
    const dialog = page.locator('[role="dialog"][aria-labelledby="approvals-title"]');
    await expect(dialog, "the Approval Queue modal must open").toBeVisible();
    const passingRow = dialog.locator(`[data-approval-entry="${passing.id}"]`);
    const failingRow = dialog.locator(`[data-approval-entry="${failing.id}"]`);
    const staleRow = dialog.locator(`[data-approval-entry="${stale.id}"]`);
    await expect(passingRow, "the passing proposal must render").toBeVisible({ timeout: 20_000 });
    await expect(failingRow, "the failing proposal must render").toBeVisible();
    await expect(staleRow, "the stale proposal must render").toBeVisible();
    await expect(passingRow).toHaveAttribute("data-approval-bucket", "ready");
    await expect(failingRow).toHaveAttribute("data-approval-bucket", "failing");
    await expect(staleRow).toHaveAttribute("data-approval-bucket", "stale");
    await expect(dialog.locator('[data-approval-summary="true"]')).toHaveText(
      "3 proposals waiting · 1 ready to accept",
    );

    const acceptButton = dialog.locator('[data-approval-accept="true"]');
    await expect(acceptButton, "the batch button must name the passing subset only").toHaveText(
      "Accept 1 passing",
    );
    await expect(acceptButton).toBeEnabled();

    // One click: the request carries the passing id and nothing else.
    const acceptResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/rooms/${roomId}/approvals/accept`,
    );
    await acceptButton.click();
    const acceptedResponse = await acceptResponse;
    expect(acceptedResponse.status()).toBe(200);
    const acceptRequest = acceptedResponse.request().postDataJSON() as { proposalIds: string[] };
    expect(acceptRequest.proposalIds, "the batch must carry only the passing proposal").toEqual([passing.id]);
    const acceptBody = (await acceptedResponse.json()) as {
      accepted: Array<{
        proposalId: string;
        revision: { revisionId: string; author: { kind: string }; payload: { source?: { html: string } } };
        decision: { kind: string };
      }>;
      refused: Array<{ proposalId: string; code: string }>;
    };
    expect(acceptBody.accepted.map((entry) => entry.proposalId)).toEqual([passing.id]);
    expect(acceptBody.refused).toEqual([]);
    expect(acceptBody.accepted[0]!.revision.author.kind).toBe("human");
    expect(acceptBody.accepted[0]!.decision.kind).toBe("approve");
    expect(acceptBody.accepted[0]!.revision.payload.source?.html).toContain("Approved headline.");

    // The modal reports the outcome and the queue re-reads without the accepted row.
    const outcome = dialog.locator('[data-approval-outcome="true"]');
    await expect(outcome).toContainText("1 accepted · 0 refused");
    await expect(outcome).toContainText("1 proposal accepted");
    await expect(passingRow, "the accepted row must leave the backlog").toHaveCount(0, { timeout: 20_000 });
    await expect(failingRow, "the failing proposal must stay in the backlog").toBeVisible();
    await expect(staleRow, "the stale proposal must stay in the backlog").toBeVisible();
    await expect(acceptButton, "nothing passing remains to accept").toBeDisabled();
    await expect(acceptButton).toHaveText("Accept 0 passing");

    // The authority agrees: only the passing proposal moved, and its payload is the head.
    const afterAccept = await readFullSnapshot(request, roomId, token);
    const statusOf = (id: string) => afterAccept.proposals.find((proposal) => proposal.id === id)?.status;
    expect(statusOf(passing.id), "the passing proposal must be accepted").toBe("accepted");
    expect(statusOf(failing.id), "the failing proposal must be untouched").toBe("open");
    expect(statusOf(stale.id), "the stale proposal must be untouched").toBe("open");
    const newHeadId = await headRevision(request, roomId, cardId, token);
    expect(newHeadId, "the accepted proposal must land a new revision").toBe(
      acceptBody.accepted[0]!.revision.revisionId,
    );
    expect(newHeadId).not.toBe(currentHead);
    const headRow = afterAccept.revisions.find((revision) => revision.revisionId === newHeadId);
    expect(headRow?.author.kind).toBe("human");
    expect(headRow?.payload.source?.html).toContain("Approved headline.");

    await dialog.getByRole("button", { name: /^done$/i }).click();
    await expect(dialog).toBeHidden();

    // Observer: the UI offers no accept control and says why, and the REST route
    // accepts nothing from them.
    await observer.locator('[data-open-approvals="true"]').click();
    const observerDialog = observer.locator('[role="dialog"][aria-labelledby="approvals-title"]');
    await expect(observerDialog, "the observer's Approval Queue must open read-only").toBeVisible();
    await expect(observerDialog.locator('[data-approval-blocked="true"]')).toContainText(/lacks revision:approve/i);
    await expect(observerDialog.locator('[data-approval-accept="true"]')).toHaveCount(0);
    const observerAttempt = await rest<{
      accepted: unknown[];
      refused: Array<{ proposalId: string; code: string }>;
    }>(request, "POST", `/rooms/${roomId}/approvals/accept`, {
      token: observerToken,
      data: { proposalIds: [failing.id] },
    });
    expect(observerAttempt.accepted, "an observer cannot accept any proposal").toEqual([]);
    expect(observerAttempt.refused[0]?.code).toBe("not-yours-to-decide");
    await observerDialog.getByRole("button", { name: /^done$/i }).click();
    await expect(observerDialog).toBeHidden();

    // Agent: the authority refuses before it reads any id, naming the human-only rule.
    const agentAttempt = await request.fetch(`${ROOM_URL}/rooms/${roomId}/approvals/accept`, {
      method: "POST",
      headers: { authorization: `Bearer ${agent.token}`, "content-type": "application/json" },
      data: { proposalIds: [failing.id] },
    });
    expect(agentAttempt.status(), "an agent token must be refused the batch accept").toBe(403);
    expect(await agentAttempt.text()).toContain("human-only-action");

    const finalState = await readFullSnapshot(request, roomId, token);
    expect(finalState.proposals.find((proposal) => proposal.id === failing.id)?.status).toBe("open");
    expect(finalState.proposals.find((proposal) => proposal.id === stale.id)?.status).toBe("open");

    expect(trap.errors, `the approval queue flow must be console-clean:\n${trap.errors.join("\n")}`).toEqual([]);
  } finally {
    await context.close();
    if (observerContext !== null) await observerContext.close();
  }
});
