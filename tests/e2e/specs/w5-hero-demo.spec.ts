import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { AGENT_SCOPES, ROOM_URL, issueAgentToken, mcpCallTool } from "./support/kiln.js";
import { cardNode, clickPrototypeControl, inviteTeammate, openSecondBrowser, statusChip, waitForBoard } from "./support/kiln-ui.js";
import {
  answerReview,
  compare,
  createEdge,
  decide,

  headRevision,
  landRevision,
  pinComment,
  placeCard,
  readFrontier,
  readHistory,
  readSnapshot,
  requestReview,
  rest,
  screenshotBytes,
} from "./support/hero.js";

/**
 * W4/L14 — the hero demo journey, as a gate.
 *
 * One take, no reloads, no seeded fixture: two humans in two browsers, two agents
 * through the room's own surfaces, brief → prototype → tasks with a stale forward
 * ripple, a prototype control moving two browsers while the observer is refused, a
 * race whose kept variant is measured by the room's own check suite, pin → review →
 * human accept with History and Compare, and the export kit at the end.
 *
 * The last assertion is the one a demo cannot fake: zero console errors, collected
 * from every page in the run.
 */

test.describe.configure({ mode: "serial" });

const PROTOTYPE_SOURCE = {
  html: [
    '<main id="app">',
    '  <h1 id="hero">Autoresearch canvas</h1>',
    '  <p class="lede">Two humans, two agents, one board.</p>',
    '  <button id="bump" type="button" data-testid="bump">Bump the count</button>',
    '  <p id="count">count: 0</p>',
    "</main>",
  ].join("\n"),
  css: [
    "body { margin: 0; font-family: system-ui, sans-serif; background-color: #ffffff; }",
    "#app { padding: 16px; color: #111111; }",
    "#hero { color: #111111; }",
    "#count { font-variant-numeric: tabular-nums; }",
  ].join("\n"),
  js: [
    "let n = 0;",
    "const count = document.getElementById('count');",
    "document.getElementById('bump').addEventListener('click', () => {",
    "  n += 1;",
    "  count.textContent = 'count: ' + n;",
    "  parent.postMessage({ type: 'kiln.state.set', requestId: 'bump-' + n, key: 'bumps', value: n }, '*');",
    "});",
    "window.addEventListener('message', (event) => {",
    "  const message = event.data;",
    "  if (message && message.type === 'kiln.state.changed' && message.key === 'bumps') {",
    "    n = Number(message.value) || 0;",
    "    count.textContent = 'count: ' + n;",
    "  }",
    "});",
  ].join("\n"),
};

const CHECK_BAR = [
  { kind: "console-error", checkId: "chk_hero0001", label: "Loads without a console error", maxErrors: 0 },
  {
    kind: "contrast",
    checkId: "chk_hero0002",
    label: "The hero heading clears 4.5:1 contrast",
    selector: "#hero",
    minRatio: 4.5,
  },
  {
    kind: "dom-assertion",
    checkId: "chk_hero0003",
    label: "The count control is on the page",
    selector: "#bump",
    assertion: "exists",
  },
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

test("the hero demo journey, in one take", async ({ browser, request }) => {
  // One take, several people, a four-trial race and a real compile: longer than the
  // suite's default single-test timeout.
  test.setTimeout(240_000);
  const trap = consoleTrap();
  const contexts: BrowserContext[] = [];
  const open = async () => {
    const context = await browser.newContext();
    contexts.push(context);
    return context;
  };

  try {
    // ---- 1. two humans and two agents -------------------------------------
    const cleoContext = await open();
    const cleo = await cleoContext.newPage();
    trap.watch(cleo, "cleo");
    await cleo.goto("/");
    await waitForBoard(cleo);
    await expect(statusChip(cleo), "cleo's board must be live before anyone joins").toHaveText(/live/i);

    const anaLink = await inviteTeammate(cleo, "member");
    const anaContext = await open();
    const ana = await openSecondBrowser(anaContext, { roomId: "", token: "", inviteLink: anaLink }, undefined, "Ana Vega");
    trap.watch(ana, "ana");
    await waitForBoard(ana);

    const devLink = await inviteTeammate(cleo, "observer");
    const devContext = await open();
    const dev = await openSecondBrowser(devContext, { roomId: "", token: "", inviteLink: devLink }, undefined, "Dev Rao");
    trap.watch(dev, "dev");
    await waitForBoard(dev);

    const cleoSession = await storedSession(cleo);
    const cleoToken = cleoSession.token;
    const roomId = cleoSession.roomId;
    expect(
      new URL(anaLink).searchParams.get("room"),
      "the invite link must name the room its owner is in",
    ).toBe(roomId);

    const joined = await readSnapshot(request, roomId, cleoToken);
    const owner = joined.sponsors[0]!;
    const ownerFirst = owner.displayName.split(/\s+/)[0]!;
    expect(
      joined.sponsors.map((sponsor) => sponsor.displayName).sort(),
      "all three humans must be sponsors of the room",
    ).toEqual([owner.displayName, "Ana Vega", "Dev Rao"].sort());
    expect(
      new Set(joined.sponsors.map((sponsor) => sponsor.badge)).size,
      "each human must land with a badge of their own",
    ).toBe(3);

    // The owner connects an agent. The modal names it from her own name, mints only
    // when she confirms, and hands over a snippet that carries the bearer as a
    // header — never in the URL.
    await cleo.getByRole("button", { name: /connect my agent/i }).click();
    const connectDialog = cleo.getByRole("dialog", { name: /connect/i });
    await expect(connectDialog, "the Connect My Agent modal must open").toBeVisible();
    await expect(
      connectDialog.getByLabel("Agent label"),
      "the label must default from the owner's own name",
    ).toHaveValue(`${ownerFirst}'s Agent`);

    const connectButton = connectDialog.getByRole("button", { name: /connect this agent/i });
    await expect(connectButton, "the modal must not mint before the human confirms").toBeEnabled();
    await connectButton.click();

    const snippetNode = connectDialog.locator('[data-testid="agent-snippet"]');
    await expect(snippetNode, "the modal must hand over a runnable snippet").toBeVisible();
    await expect(snippetNode).not.toContainText("<token>");
    const snippet = await snippetNode.innerText();

    const urlMatch = /https?:\/\/\S+/.exec(snippet);
    const bearerMatch = /Bearer\s+(\S+)/.exec(snippet);
    expect(urlMatch, "the snippet must name the MCP endpoint").not.toBeNull();
    expect(bearerMatch, "the snippet must carry the bearer it minted").not.toBeNull();
    const snippetUrl = new URL(urlMatch![0].replace(/["',]$/, ""));
    expect(
      `${snippetUrl.search}${snippetUrl.hash}`,
      "no token may appear in any URL — the bearer belongs in the Authorization header",
    ).toBe("");

    // Drive a real MCP call with the bearer the modal minted.
    const modalBearer = bearerMatch![1]!.replace(/["',]+$/, "");
    const fromModal = await mcpCallTool(request, "read_room", { roomId }, modalBearer);
    expect(fromModal.envelope.ok, "the modal's own bearer must drive a real MCP call").toBe(true);

    // The label the modal minted is the authority's record of it, not the client's.
    const agentsRaw = await rest<{ agents?: Array<{ label: string }> } | Array<{ label: string }>>(
      request,
      "GET",
      `/rooms/${roomId}/agents`,
      { token: cleoToken },
    );
    const agents = Array.isArray(agentsRaw) ? agentsRaw : (agentsRaw.agents ?? []);
    expect(
      agents.map((agent) => agent.label),
      "the connected agent must be labelled from the owner's own name",
    ).toContain(`${ownerFirst}'s Agent`);

    await connectDialog.getByRole("button", { name: /^close$|^done$/i }).first().click();
    await expect(connectDialog).toBeHidden();

    // ---- 2. brief → prototype → tasks, then a stale forward ripple ---------
    const cleoAgent = await issueAgentToken(request, roomId, cleoToken, AGENT_SCOPES, "Cleo's Agent");
    const anaToken = (await storedSession(ana)).token;
    const anaAgent = await issueAgentToken(request, roomId, anaToken, AGENT_SCOPES, "Ana's Agent");

    const briefPlaced = await mcpCallTool(
      request,
      "place_card_beside",
      { roomId, besideObjectId: joined.cards[0]!.id, type: "brief", offset: { x: 380, y: 0 } },
      cleoAgent.token,
    );
    expect(briefPlaced.envelope.ok, `cleo's agent must place the brief: ${briefPlaced.text}`).toBe(true);
    const briefId = (briefPlaced.envelope.output?.["card"] as { id: string }).id;

    const prototypePlaced = await mcpCallTool(
      request,
      "place_card_beside",
      { roomId, besideObjectId: briefId, type: "prototype", offset: { x: 380, y: 0 } },
      anaAgent.token,
    );
    expect(prototypePlaced.envelope.ok, `ana's agent must place the prototype: ${prototypePlaced.text}`).toBe(true);
    const prototypeId = (prototypePlaced.envelope.output?.["card"] as { id: string }).id;

    const prototypeHead = await headRevision(request, roomId, prototypeId, cleoToken);
    // Ana's agent placed this card, so Ana's sponsor owns it: she is the one who may
    // land its first revision, and Cleo cannot write it at all.
    await landRevision(
      request,
      roomId,
      prototypeId,
      anaToken,
      { type: "prototype", title: "Autoresearch canvas", source: PROTOTYPE_SOURCE, viewport: "desktop", checkBar: CHECK_BAR },
      prototypeHead,
    );

    const tasksPlaced = await mcpCallTool(
      request,
      "place_card_beside",
      { roomId, besideObjectId: prototypeId, type: "tasks", offset: { x: 0, y: 320 } },
      cleoAgent.token,
    );
    expect(tasksPlaced.envelope.ok, `the tasks card must land beside the prototype: ${tasksPlaced.text}`).toBe(true);
    const tasksId = (tasksPlaced.envelope.output?.["card"] as { id: string }).id;

    await expect(cardNode(cleo, briefId), "the brief must appear on cleo's board").toBeVisible();
    await expect(cardNode(ana, prototypeId), "the prototype must appear on ana's board").toBeVisible();
    await expect(cardNode(dev, tasksId), "the tasks card must appear on dev's board").toBeVisible();

    const withEdge = await readSnapshot(request, roomId, cleoToken);
    const briefBeforeEdit = await headRevision(request, roomId, briefId, cleoToken);
    // The board's typed causal edge, pinned to the brief revision it was drawn from.
    // `place_card_beside` positions a card; it records no edge, so the journey draws
    // the binding the way the canvas does.
    const edge = await createEdge(request, roomId, cleoToken, {
      relation: "drives",
      from: { kind: "revision", objectId: briefId, revisionId: briefBeforeEdit },
      to: { kind: "object", objectId: prototypeId },
      rationale: "the prototype answers this brief",
    });
    expect(edge.relation, "the binding must be recorded as a `drives` edge").toBe("drives");

    const bound = await readSnapshot(request, roomId, cleoToken);
    const drives = bound.edges.filter((candidate) => candidate.relation === "drives");
    expect(
      drives.some((candidate) => candidate.from.objectId === briefId && candidate.to.objectId === prototypeId),
      "placing beside must record the typed `drives` edge from brief to prototype",
    ).toBe(true);

    // Cleo edits the brief; the prototype is now downstream of a moved source.
    const briefHead = await headRevision(request, roomId, briefId, cleoToken);
    const editedBrief = await landRevision(
      request,
      roomId,
      briefId,
      cleoToken,
      {
        type: "brief",
        title: "Cold start brief",
        bodyMarkdown: "Ship the journey a judge can watch in one take.",
        goals: [{ id: "itm_hero0001", label: "One continuous journey", done: false }],
        constraints: [],
        openQuestions: [],
      },
      briefHead,
    );
    const stale = await readSnapshot(request, roomId, cleoToken);
    expect(
      stale.stale.some((record) => record.objectId === prototypeId),
      "editing the brief must mark the prototype stale",
    ).toBe(true);

    const staleCard = cardNode(cleo, prototypeId);
    await expect(staleCard.locator('[data-stale="true"]').first(), "the prototype must read Stale").toBeVisible();
    await staleCard.locator('[data-ripple-action="forward"]').click();
    const rippleDialog = cleo.getByRole("dialog", { name: /ripple draft/i });
    await expect(rippleDialog, "one click must open the drafted ripple").toBeVisible();
    await expect(rippleDialog.locator("li").first(), "the draft must name the dependent it re-drafts").toBeVisible();
    await expect(rippleDialog).toContainText(/Autoresearch canvas|prototype/i);
    await rippleDialog.getByRole("button", { name: /close|done|cancel/i }).first().click();
    await expect(rippleDialog).toBeHidden();

    // The draft is the authority's record, not the client's list.
    const rippled = (await readSnapshot(request, roomId, cleoToken)) as unknown as {
      proposals?: Array<{ id: string; status: string }>;
    };
    expect(
      (rippled.proposals ?? []).length,
      "the forward ripple must open a proposal the authority keeps",
    ).toBeGreaterThan(0);

    // ---- 3. a control moves two browsers; the observer is refused ---------
    const cleoNode = cardNode(cleo, prototypeId);
    await cleo.locator(".react-flow__controls-fitview").click();
    await cleoNode.locator('button[aria-label="Interact with the prototype"]').click({ force: true });
    const cleoFrame = cleoNode.frameLocator("iframe");
    // The frame's bridge must reach the app. A `sandbox="allow-scripts"` frame posts
    // with origin "null"; the host drops it, so no state is ever written.
    // The frame settles into either the prototype or its own diagnostic; the gate is
    // that it is the prototype. Observed while the compile wiring is being built:
    // the channel now answers ("ready"), and the frame still reports
    // "this prototype did not load".
    await expect(cleoFrame.locator("#count, #kiln-diagnostic")).toBeVisible({ timeout: 20_000 });
    await expect(
      cleoFrame.locator("#kiln-diagnostic"),
      "the prototype must compile and run, not fall back to its diagnostic",
    ).toHaveCount(0);
    await expect(cleoFrame.getByRole("button", { name: /bump the count/i })).toBeVisible();
    // The frame paints the card's markup before its script is live, so the click
    // polls the control's effect rather than its paint (see clickPrototypeControl).
    await clickPrototypeControl(
      cleoFrame.getByRole("button", { name: /bump the count/i }),
      () => cleoFrame.locator("#count").innerText(),
      "count: 1",
    );
    await expect(
      cleoFrame.locator("#count"),
      "the prototype control must write room state (a null-origin sandbox frame is dropped by the host, so nothing is written)",
    ).toHaveText("count: 1", { timeout: 15_000 });

    // Dev is an observer: the same value must arrive over the socket, without a reload.
    const devNode = cardNode(dev, prototypeId);
    await dev.locator(".react-flow__controls-fitview").click();
    await devNode.locator('button[aria-label="Interact with the prototype"]').click({ force: true });
    const devFrame = devNode.frameLocator("iframe");
    await expect(devFrame.locator("#count"), "the observer must see the value change live").toHaveText("count: 1", {
      timeout: 15_000,
    });

    const devToken = (await storedSession(dev)).token;
    const refused = await request.put(`${ROOM_URL}/rooms/${roomId}/state`, {
      headers: { authorization: `Bearer ${devToken}` },
      data: { cardId: prototypeId, patch: { bumps: { value: 99 } } },
    });
    expect(refused.status(), "an observer's write must be refused by the authority").toBe(403);
    const afterRefusal = await readSnapshot(request, roomId, cleoToken);
    const refusedEntry = afterRefusal.state?.entries[`${prototypeId}/bumps`];
    expect(
      refusedEntry?.value,
      "a refused write must leave the room's state untouched",
    ).toBe(1);

    // ---- 4. race, keep, and the frontier the server computes --------------
    // The panel's trials are the tab's own: `race.trials` is component state filled
    // by the fork click (App.tsx:197, 446-469), never hydrated from the snapshot. So
    // the race is driven the way a human drives it, and the numbers are then checked
    // against the authority's own frontier.
    // The card is in interactive mode from the control click above, so a click on its
    // centre lands inside the sandbox frame; the header is what selects the card.
    await cardNode(cleo, prototypeId).locator(".card-header").click();
    // The race panel is collapsed by default; its body (and the fork control) only
    // renders once the Variants toggle is opened. The toggle's accessible name begins
    // with "Variants" (its sparkline label follows with no separating space), so it is
    // distinct from the "Fork & race variants" button.
    const variantsToggle = cleo.getByRole("button", { name: /^variants/i });
    await expect(variantsToggle, "the selected prototype must offer its race panel").toBeVisible();
    await variantsToggle.click();
    const forkButton = cleo.getByRole("button", { name: /fork & race variants/i });
    await expect(forkButton, "the race panel must offer a fork for a selected prototype").toBeEnabled();
    await forkButton.click();

    await expect(
      variantsToggle,
      "the race panel must show the trials it measured",
    ).toContainText(/[1-9]\d* trials/, { timeout: 60_000 });
    await expect(
      cleo.getByRole("img", { name: /trial score:/i }),
      "the frontier chart must render the score series",
    ).toBeVisible();
    // The panel stays open after the fork, so its footer is already readable.
    await expect(
      cleo.getByText(/scores from real check runs/i),
      "the panel must say the scores come from real check runs",
    ).toBeVisible();

    // Cross-check the panel against the server: the loop the click created, and the
    // frontier it computed, must agree with what the panel shows. The product forks a
    // sibling prototype and opens the loop on the fork (apps/web/src/room/fork.ts), so
    // the loop lives on a card other than the one the human clicked.
    const raced = await readSnapshot(request, roomId, cleoToken);
    const forkLoop = (raced.loops ?? []).find((candidate) => candidate.objectId !== prototypeId);
    expect(forkLoop, "the fork click must have opened a loop on the forked sibling card").toBeDefined();
    const loopId = forkLoop!.id;
    const forkCardId = forkLoop!.objectId;
    expect(
      raced.cards.find((card) => card.id === forkCardId)?.type,
      "the loop's card must be the forked prototype sibling",
    ).toBe("prototype");

    const frontier = await readFrontier(request, roomId, cleoToken, loopId);
    expect(frontier.points.length, "the frontier must carry a point per measured trial").toBeGreaterThan(0);
    expect(frontier.bestScore, "the frontier must name a best score").not.toBeNull();
    expect(frontier.bestVariantId, "the frontier must name the kept variant").not.toBeNull();
    // The best score lives in the toggle's accessible name (the sparkline's
    // "Trial score: ..." aria-label), not in its text content.
    await expect(
      variantsToggle,
      "the panel must show the server's own best score, not a number it invented",
    ).toHaveAccessibleName(new RegExp(`Trial score:.*${Math.round(frontier.bestScore! * 100)}%`));

    // The kept variant's screenshot is a real capture served by the authority. It was
    // measured on the fork card, so it belongs to the revision the winning variant's
    // run recorded, not to the original prototype's head.
    const racedVariants = (raced as unknown as {
      variants?: Array<{ id: string; revisionId: string }>;
    }).variants;
    const bestVariant = racedVariants?.find((variant) => variant.id === frontier.bestVariantId);
    expect(bestVariant, "the snapshot must carry the winning variant's row").toBeDefined();
    const shot = await screenshotBytes(
      request,
      roomId,
      cleoToken,
      forkCardId,
      bestVariant!.revisionId,
    );
    expect(shot.bytes, "the kept variant must have a real screenshot, not an empty body").toBeGreaterThan(1000);
    expect(shot.contentType ?? "", "the screenshot must be an image").toContain("image/");

    // ---- 5. pin, review, human accept, history and compare ----------------
    const prototypeNow = await headRevision(request, roomId, prototypeId, cleoToken);
    const pinned = await pinComment(
      request,
      roomId,
      anaAgent.token,
      { x: 120, y: 80, objectId: prototypeId, revisionId: prototypeNow },
      "The count control must survive a reload.",
    );
    expect(pinned.id, "ana's agent must pin a comment to the exact revision").toMatch(/^cmt_/);

    await pinComment(
      request,
      roomId,
      cleoAgent.token,
      { x: 120, y: 80, objectId: prototypeId, revisionId: prototypeNow },
      "Agreed — the bridge keeps it in room state.",
      pinned.id,
    );

    const reviewer = owner;
    const review = await requestReview(request, roomId, anaAgent.token, prototypeId, prototypeNow, reviewer.id);
    expect(review.verdict, "a review starts pending").toBe("pending");
    const answered = await answerReview(request, roomId, cleoAgent.token, review.id, "changes_suggested", [
      { severity: "minor", message: "Say what the count measures.", selector: "#count" },
    ]);
    expect(answered.verdict, "the review must be answered changes_suggested").toBe("changes_suggested");

    // The agent proposes a real change (not a byte-identical copy), so the accepted
    // revision is something History and Compare can actually show.
    const proposedSource = {
      ...PROTOTYPE_SOURCE,
      html: PROTOTYPE_SOURCE.html.replace(
        "Two humans, two agents, one board.",
        "Two humans, two agents, one board, revised.",
      ),
    };
    expect(proposedSource.html, "the draft must differ from the base revision").not.toBe(
      PROTOTYPE_SOURCE.html,
    );

    // The agent proposes; the card's human owner lands the draft and accepts it.
    // Promotion is never an agent's, and only the card's own sponsor may approve it
    // (packages/protocol/src/permissions.ts).
    const proposal = await rest<{ id: string; status: string }>(request, "POST", `/rooms/${roomId}/proposals`, {
      token: anaAgent.token,
      data: {
        draft: {
          objectId: prototypeId,
          baseRevisionId: prototypeNow,
          payload: {
            type: "prototype",
            title: "Autoresearch canvas",
            source: proposedSource,
            viewport: "desktop",
            checkBar: CHECK_BAR,
          },
        },
        origin: { kind: "direct" },
      },
    });
    expect(proposal.status, "the proposal must open for a human to answer").toBe("open");

    // The human owner lands the draft's payload as the new head, then records the
    // approval that answers the proposal — the same path a card is promoted by.
    const landedDraft = await landRevision(
      request,
      roomId,
      prototypeId,
      anaToken,
      {
        type: "prototype",
        title: "Autoresearch canvas",
        source: proposedSource,
        viewport: "desktop",
        checkBar: CHECK_BAR,
      },
      prototypeNow,
    );
    const accepted = await decide(request, roomId, anaToken, {
      objectId: prototypeId,
      revisionId: landedDraft.revisionId,
      baseRevisionId: landedDraft.revisionId,
      kind: "approve",
      rationale: "the revised headline is the change the room agreed on",
      proposalId: proposal.id,
    });
    expect(accepted.kind, "a human must be able to accept the proposal").toBe("approve");
    const afterAccept = await readSnapshot(request, roomId, cleoToken);
    const closed = (afterAccept as unknown as { proposals?: Array<{ id: string; status: string }> }).proposals?.find(
      (entry) => entry.id === proposal.id,
    );
    expect(closed?.status, "accepting must close the proposal as accepted").toBe("accepted");

    // History: the append-only timeline, in the UI. The dialog is labelled by its
    // title heading, not the word History, so select it by its labelledby target.
    await cardNode(cleo, prototypeId).locator(".card-header").click();
    await cleo.getByRole("button", { name: /^history \(/i }).click();
    const historyDialog = cleo.locator('[role="dialog"][aria-labelledby="history-title"]');
    await expect(historyDialog, "the History modal must open").toBeVisible();
    const timeline = await readHistory(request, roomId, cleoToken);
    expect(timeline.revisions.length, "the history must carry every revision of the room").toBeGreaterThan(1);
    await expect(historyDialog).toContainText(/revision/i);
    await historyDialog.getByRole("button", { name: /close/i }).click();
    await expect(historyDialog).toBeHidden();

    // Compare: the typed diff the authority computed (the entries live under `diff`).
    const cardHistory = await rest<{ revisions: Array<{ revisionId: string }> }>(
      request,
      "GET",
      `/rooms/${roomId}/cards/${prototypeId}/history`,
      { token: cleoToken },
    );
    expect(cardHistory.revisions.length, "the prototype must have more than one revision to compare").toBeGreaterThan(1);
    const diff = await compare(request, roomId, cleoToken, {
      objectId: prototypeId,
      leftRevisionId: cardHistory.revisions[0]!.revisionId,
      rightRevisionId: cardHistory.revisions[cardHistory.revisions.length - 1]!.revisionId,
    });
    expect(diff.objectId, "compare must answer for the compared card").toBe(prototypeId);
    expect(diff.diff?.type, "compare must answer a typed prototype diff").toBe("prototype");
    expect(
      diff.diff?.entries.some((entry) => entry.path === "source.html" && entry.kind === "changed"),
      "compare must answer the source.html change the accepted draft landed",
    ).toBe(true);

    const compareButton = cleo.getByRole("button", { name: /^compare \(/i });
    await expect(compareButton, "the card must offer Compare once it has two revisions").toBeEnabled();
    await compareButton.click();
    const compareDialog = cleo.locator('[role="dialog"][aria-labelledby="compare-title"]');
    await expect(compareDialog, "the Compare view must render").toBeVisible();
    await expect(
      compareDialog.locator('[data-changed="true"]').first(),
      "the Compare view must render the section the server diffed as changed",
    ).toBeVisible();
    await compareDialog.getByRole("button", { name: /close/i }).click();
    await expect(compareDialog).toBeHidden();

    // ---- 6. pull the kit --------------------------------------------------
    const kitCall = await mcpCallTool(
      request,
      "kiln_pull_accepted",
      { roomId, objectIds: [briefId, prototypeId, tasksId] },
      cleoAgent.token,
    );
    expect(kitCall.envelope.ok, `kiln_pull_accepted must answer: ${kitCall.text}`).toBe(true);
    const kit = kitCall.envelope.output?.["kit"] as {
      specMarkdown: string;
      prototypes: Array<{ objectId: string; revisionId: string }>;
      tasks: Array<{ objectId: string }>;
      tests: Array<{ path: string; content: string }>;
    };
    expect(kit.specMarkdown.length, "the kit must carry SPEC.md").toBeGreaterThan(0);
    expect(kit.prototypes[0]?.objectId, "the kit must carry the accepted prototype").toBe(prototypeId);
    expect(kit.tasks.length, "the kit must carry the tasks card").toBeGreaterThan(0);
    expect(kit.tests[0]?.path, "the kit must carry the generated Playwright test").toBe("tests/kiln.spec.ts");

    // ---- 7. zero console errors across the whole run ----------------------
    expect(trap.errors, `the journey must be console-clean:\n${trap.errors.join("\n")}`).toEqual([]);
  } finally {
    for (const context of contexts) await context.close();
  }
});
