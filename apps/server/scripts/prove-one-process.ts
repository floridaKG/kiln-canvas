#!/usr/bin/env node
/**
 * The L15 spine a judge walks, driven in a real Chromium against the ONE-PROCESS build
 * (`scripts/serve-production.sh`): the authority serving the built canvas, not a Vite dev
 * server and not a proxy.
 *
 * The run asserts what a person would see and do:
 *   1. the judge link opens the join gate, a name is enough, and the board renders live;
 *   2. a SECOND browser joins on the same link (that is what a multi-use judge link is
 *      for) and sees the same cards;
 *   3. the first browser pins a comment on the prototype, and the second sees it arrive
 *      without a reload;
 *   4. neither browser logged a console error.
 *
 * Environment:
 *   KILN_JUDGE_LINK            the judge link the demo seeder printed (required)
 *   PLAYWRIGHT_BROWSERS_PATH   where Chromium lives (playwright-core reads it itself)
 *
 * Exit code is 0 only when every step above held; the summary on stdout is JSON.
 */
import { chromium, type Page } from 'playwright-core';

const linkEnv = process.env['KILN_JUDGE_LINK'];
if (linkEnv === undefined || linkEnv.trim() === '') {
  throw new Error('KILN_JUDGE_LINK is required: it is the link the demo seeder printed');
}
const link: string = linkEnv;

const failures: string[] = [];
const consoleErrors: string[] = [];
const notes: string[] = [];

function watch(page: Page, who: string): void {
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${who}: ${message.text()}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`${who}: pageerror ${error.message}`));
}

/** The board is live when the header chip says so and at least one card is rendered. */
async function waitForBoard(page: Page, who: string): Promise<string[]> {
  await page.locator('.react-flow__node').first().waitFor({ state: 'visible', timeout: 30_000 });
  const chip = page.locator('header span[title]').first();
  await chip.waitFor({ state: 'visible', timeout: 30_000 });
  const text = (await chip.textContent()) ?? '';
  if (!/live/i.test(text)) failures.push(`${who}: the connection chip reads "${text.trim()}", not live`);
  return page.locator('.react-flow__node').evaluateAll((elements) =>
    elements.map((element) => {
      // This package's tsconfig has no DOM lib (the authority is not a browser), so the
      // one DOM method this proof needs is named here instead of widening the project.
      const node = element as unknown as { getAttribute(name: string): string | null };
      return node.getAttribute('data-id') ?? '';
    }),
  );
}

/** A fresh browser has no session, so the gate asks for a name; then the board loads. */
async function join(page: Page, displayName: string, who: string): Promise<string[]> {
  watch(page, who);
  await page.goto(link, { waitUntil: 'domcontentloaded' });
  const gate = page.getByLabel('Your display name');
  if ((await gate.count()) > 0) {
    await gate.fill(displayName);
    await page.getByRole('button', { name: /join the board/i }).click();
  } else {
    notes.push(`${who}: no join gate (a session was already stored)`);
  }
  return waitForBoard(page, who);
}

/** Pin a comment on the prototype through the UI a person uses, not through the API. */
async function pinComment(page: Page, body: string): Promise<void> {
  // The footer control reads "Pin comment (N)" once the card has any pin on it.
  await page.getByRole('button', { name: /pin comment/i }).first().click();
  await page.getByLabel('Pin comment surface').first().click({ position: { x: 40, y: 60 } });
  await page.getByPlaceholder('What should change here?').fill(body);
  await page.locator('.pin-popover').getByRole('button', { name: /^pin$/i }).click();
}

/** One step that records its own failure, so a timeout still reports the console count. */
async function step(name: string, work: () => Promise<unknown>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
    failures.push(`${name}: ${message ?? 'failed'}`);
    return false;
  }
}

async function markerWith(page: Page, body: string): Promise<boolean> {
  const marker = page.locator(`.pin-marker[title*="${body}"]`);
  try {
    await marker.first().waitFor({ state: 'visible', timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const body = 'L15 proof: this price is hard to read on a phone';

const browser = await chromium.launch({ headless: true });
try {
  const first = await browser.newContext();
  const pageA = await first.newPage();
  let cardsA: string[] = [];
  const joinedA = await step('browser A joins the judge link', async () => {
    cardsA = await join(pageA, 'Alex Judge', 'browser A');
  });

  const second = await browser.newContext();
  const pageB = await second.newPage();
  let cardsB: string[] = [];
  const joinedB = await step('browser B joins the same link', async () => {
    cardsB = await join(pageB, 'Bea Judge', 'browser B');
  });

  // Both browsers must be looking at one room, or "multiplayer" is a claim.
  if (joinedA && joinedB) {
    const sameCards =
      cardsA.length > 0 &&
      JSON.stringify([...cardsA].sort()) === JSON.stringify([...cardsB].sort());
    if (!sameCards) {
      failures.push(
        `the two browsers see different cards: A=${cardsA.join(',')} B=${cardsB.join(',')}`,
      );
    }
    notes.push(`cards: ${cardsA.length} (A) / ${cardsB.length} (B)`);
  }

  const pinned = await step('browser A pins a comment', () => pinComment(pageA, body));
  if (pinned) {
    const seenByAuthor = await markerWith(pageA, body);
    if (!seenByAuthor) failures.push('browser A: the pin marker did not appear after pinning');
    // No reload on B: this is the socket, not a fetch.
    const seenByPeer = await markerWith(pageB, body);
    if (!seenByPeer) failures.push('browser B: the pin did not arrive from browser A without a reload');
    notes.push(`pin visible: author=${seenByAuthor} peer=${seenByPeer}`);
  }
} finally {
  await browser.close();
}

if (consoleErrors.length > 0) failures.push(`${consoleErrors.length} console error(s)`);

console.log(
  JSON.stringify(
    {
      ok: failures.length === 0,
      link,
      consoleErrors: consoleErrors.length,
      consoleErrorSamples: consoleErrors.slice(0, 5),
      failures,
      notes,
    },
    null,
    2,
  ),
);
process.exit(failures.length === 0 ? 0 : 1);
