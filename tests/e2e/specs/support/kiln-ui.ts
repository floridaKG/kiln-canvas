import { expect, type APIRequestContext, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { ROOM_URL, issueAgentToken } from "./kiln.js";

/**
 * The two-browser journey, shared by every spec that needs a second person in the
 * room: the owner mints a single-use invite through the header, a teammate redeems
 * it at the join gate, and each browser keeps the bearer the room minted for it.
 *
 * These helpers drive what ships, not a token in a URL: an invite link carries
 * `?room=<id>&invite=<code>` and nothing else, and the owner's own bearer is read
 * from the browser's stored session, which is the only place it lives.
 */

export interface LinkSession {
  roomId: string;
  /** The owner's own bearer, read from this browser's stored session. */
  token: string;
  /** The single-use link the invite modal minted, for the second browser. */
  inviteLink: string;
}

/** The card node React Flow renders for one object id. */
export function cardNode(page: Page, objectId: string) {
  return page.locator(`.react-flow__node[data-id="${objectId}"]`);
}

/**
 * The connection chip in the header; "live" means the socket is open. The header
 * carries several titled spans (invite, agent, sponsor, read-only badges), so the
 * chip is selected by the title it owns rather than by being first.
 */
export function statusChip(page: Page) {
  return page.locator('header span[title^="Room server"], header span[title^="Local hub"]');
}

/** The header control that mints an invite: owner-only by design. */
export function inviteButton(page: Page) {
  return page.getByRole("button", { name: /^invite teammate$/i });
}

/** Waits for a live board with at least one card; returns the card ids. */
export async function waitForBoard(page: Page): Promise<string[]> {
  try {
    // A cold dev server compiles the module graph on the first navigation, so this
    // waits longer than an action timeout; a page that never renders says why.
    await expect(statusChip(page)).toHaveText(/live/i, { timeout: 45_000 });
  } catch {
    const body = await page
      .evaluate(() => document.body.innerText.slice(0, 400))
      .catch(() => "<the page has no body>");
    throw new Error(`the board never went live at ${page.url()}: ${JSON.stringify(body)}`);
  }
  const nodes = page.locator(".react-flow__node");
  await expect(nodes.first()).toBeVisible();
  return (await nodes.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-id") ?? ""),
  )) as string[];
}

/**
 * Clicks a control inside a prototype frame until the control answers.
 *
 * The sandbox paints the card's own markup before the frame is interactive: the
 * loader first asks the app to compile the card, and only when that answers does the
 * legacy renderer inject the prototype's own script and attach its listeners. A
 * click inside that window lands on an inert button and is silently lost, and the
 * frame reports the same `mode`/`rendered` flags either way, so there is nothing
 * earlier to wait on than the effect itself. Poll the effect: an inert click
 * changes nothing and the next one lands, and the first live click is the only one
 * that can move the value.
 */
export async function clickPrototypeControl(
  control: Locator,
  read: () => Promise<string>,
  expected: string,
  timeout = 20_000,
): Promise<void> {
  await expect
    .poll(
      async () => {
        await control.click({ force: true }).catch(() => undefined);
        return (await read().catch(() => "")).trim();
      },
      { timeout, intervals: [250, 500, 1_000, 2_000] },
    )
    .toBe(expected);
}

/**
 * Mints an invite as the owner and returns both halves of what the room now has:
 * the single-use link for a teammate, and the owner's own bearer — read from the
 * browser's stored session, because a link no longer carries one.
 */
export async function readRoomLink(page: Page): Promise<LinkSession> {
  const button = inviteButton(page);
  await expect(button, "only the room's owner may invite").toBeEnabled();
  await button.click();

  const dialog = page.getByRole("dialog", { name: /invite a teammate/i });
  await expect(dialog).toBeVisible();
  // Pick the role explicitly rather than trusting the default.
  await dialog.getByRole("radio", { name: /member/i }).click();
  await expect(dialog.getByRole("radio", { name: /member/i })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: /create link/i }).click();

  const linkNode = dialog.locator("[data-invite-link]");
  await expect(linkNode).toBeVisible();
  const link = await linkNode.getAttribute("data-invite-link");
  expect(link, "the modal must expose the invite link it minted").toBeTruthy();
  const url = new URL(link!);
  const roomId = url.searchParams.get("room");
  const code = url.searchParams.get("invite");
  expect(roomId, `invite link ${link} must name a room`).toBeTruthy();
  expect(code, `invite link ${link} must carry the single-use code`).toBeTruthy();
  expect(
    url.searchParams.get("token"),
    "an invite link must never carry a bearer: that is how the owner's token used to leak",
  ).toBeNull();

  await dialog.getByRole("button", { name: /^done$/i }).click();
  await expect(dialog).toBeHidden();

  // The owner's own bearer lives in this browser's stored session and nowhere else.
  const token = await page.evaluate(() => {
    const raw = window.localStorage.getItem("kiln.session.v1");
    if (raw === null) throw new Error("no stored session");
    return (JSON.parse(raw) as { token?: string }).token ?? null;
  });
  expect(token, "the owner's token must come from the browser's own session").toBeTruthy();
  return { roomId: roomId!, token: token!, inviteLink: link! };
}

/**
 * Opens the invite link in a second browser and joins through the gate: the code
 * proves the owner invited this browser, the typed name makes it a sponsor of its
 * own, and the token it keeps is the one the room minted for it.
 */
export async function openSecondBrowser(
  context: BrowserContext,
  link: LinkSession,
  page?: Page,
  displayName = "Bea Second",
): Promise<Page> {
  const opened = page ?? (await context.newPage());
  await opened.goto(link.inviteLink);
  const gate = opened.getByLabel("Your display name");
  try {
    // A cold dev server compiles the module graph on the first navigation, so the
    // gate can take longer than the default action timeout to appear.
    await gate.waitFor({ state: "visible", timeout: 30_000 });
  } catch {
    const body = await opened.evaluate(() => document.body.innerText.slice(0, 300));
    throw new Error(`the invite link did not open the join gate at ${opened.url()}: ${JSON.stringify(body)}`);
  }
  await gate.fill(displayName);
  await opened.getByRole("button", { name: /join the board/i }).click();
  return opened;
}

/**
 * Mints a single-use invite at the role the caller names and returns the link. The
 * hero journey needs both roles: a member who may write, and an observer who may not.
 */
export async function inviteTeammate(page: Page, role: "member" | "observer"): Promise<string> {
  const button = inviteButton(page);
  await expect(button, "only the room's owner may invite").toBeEnabled();
  await button.click();

  const dialog = page.getByRole("dialog", { name: /invite a teammate/i });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("radio", { name: new RegExp(`^${role}`, "i") }).click();
  await expect(dialog.getByRole("radio", { name: new RegExp(`^${role}`, "i") })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await dialog.getByRole("button", { name: /create link/i }).click();

  const linkNode = dialog.locator("[data-invite-link]");
  await expect(linkNode).toBeVisible();
  const link = await linkNode.getAttribute("data-invite-link");
  expect(link, "the modal must expose the invite link it minted").toBeTruthy();
  expect(new URL(link!).searchParams.get("token"), "an invite link must never carry a bearer").toBeNull();

  await dialog.getByRole("button", { name: /^done$/i }).click();
  await expect(dialog).toBeHidden();
  return link!;
}

/** Mints an agent token for the room, acting as the human who owns it. */
export async function mintAgent(request: APIRequestContext, link: LinkSession): Promise<string> {
  const agent = await issueAgentToken(
    request,
    link.roomId,
    link.token,
    ["room:read", "object:read", "object:write", "revision:propose", "review:request"],
    "w1-two-browser",
  );
  return agent.token;
}
