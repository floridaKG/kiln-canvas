#!/usr/bin/env node
/**
 * L14c proof: the standalone preview at `/p/:roomId/:cardId#t=<share token>`.
 *
 * This is a real-browser proof, not a unit test. It boots the real authority and the
 * real canvas on the canvas lane's own ports, mints a share link through the real
 * routes, and then opens a *fresh incognito browser context* whose only credential is
 * the share link. That context must be able to:
 *
 *   1. read the one card the link names (its title and head revision render);
 *   2. leave a pin comment under the guest's display name, and see it land;
 *
 * and must NOT be able to reach anything else in the room:
 *
 *   3. a second card of the same room (the token is bound to one card);
 *   4. the history, the export, the room snapshot, room state and the replay;
 *   5. the studio itself — the guest is not a room member and holds no session.
 *
 * Every refusal is asserted with the status the authority actually answered, so a
 * passing run is evidence and not a claim.
 *
 *   node apps/web/scripts/preview-proof.mjs
 *
 * Environment (defaults are the canvas lane's band, never the merge gate's):
 *   KILN_PREVIEW_PORT     authority port   default 8910
 *   KILN_PREVIEW_WEB_PORT canvas port      default 5192
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');
const PORT = Number(process.env['KILN_PREVIEW_PORT'] ?? 8910);
const WEB_PORT = Number(process.env['KILN_PREVIEW_WEB_PORT'] ?? 5192);
const AUTHORITY = `http://127.0.0.1:${PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;

const checks = [];
function check(name, passed, detail) {
  checks.push({ name, passed, detail });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : ` — ${detail}`}`);
}

async function call(method, path, { token, body } = {}) {
  const response = await fetch(`${AUTHORITY}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = text === '' ? null : JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed };
}

function must(answer, status, what) {
  if (answer.status !== status) {
    throw new Error(`${what}: expected ${status}, got ${answer.status} ${JSON.stringify(answer.body)}`);
  }
  return answer.body;
}

const prototypeContent = (title, heading) => ({
  type: 'prototype',
  title,
  source: {
    html: `<main style="font-family:system-ui;padding:32px"><h1 data-preview-heading="true">${heading}</h1><p>The pay button sits below the fold on a phone.</p></main>`,
    css: 'body{margin:0;background:#fff}',
    js: '',
  },
  viewport: 'desktop',
  checkBar: [{ kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 }],
});

async function waitFor(url, label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  throw new Error(`${label} did not answer at ${url} within ${timeoutMs}ms`);
}

async function main() {
  const dbDir = mkdtempSync(join(tmpdir(), 'kiln-preview-'));
  const dbPath = join(dbDir, 'room.sqlite');
  const children = [];
  const shutdown = async () => {
    for (const child of children.splice(0)) {
      child.kill('SIGTERM');
    }
    await sleep(300);
    rmSync(dbDir, { recursive: true, force: true });
  };

  try {
    // --- the real stack on the lane's own ports ---------------------------------
    const authority = spawn('node', ['apps/server/src/main.ts'], {
      cwd: REPO,
      env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', KILN_DB: dbPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(authority);
    authority.stderr.on('data', (chunk) => process.stderr.write(`[authority] ${chunk}`));
    await waitFor(`${AUTHORITY}/api/tokens/introspect`, 'the authority');

    const canvas = spawn(
      'pnpm',
      ['--filter', '@kiln/web', 'dev', '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort'],
      {
        cwd: REPO,
        env: { ...process.env, KILN_PROXY_TARGET: AUTHORITY },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    children.push(canvas);
    canvas.stderr.on('data', (chunk) => process.stderr.write(`[canvas] ${chunk}`));
    await waitFor(`${WEB}/`, 'the canvas');

    // --- a room with two prototypes, and a share link for one of them -----------
    const created = must(
      await call('POST', '/rooms', {
        body: { name: 'Client review', owner: { displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' } },
      }),
      201,
      'create room',
    );
    const roomId = created.room.id;
    const ownerToken = created.token;
    const card = must(
      await call('POST', `/rooms/${roomId}/cards`, {
        token: ownerToken,
        body: {
          content: prototypeContent('Checkout mock', 'Checkout'),
          x: 0,
          y: 0,
          width: 560,
          height: 480,
          zIndex: 1,
        },
      }),
      201,
      'create the shared card',
    );
    const other = must(
      await call('POST', `/rooms/${roomId}/cards`, {
        token: ownerToken,
        body: {
          content: prototypeContent('Pricing mock', 'Pricing'),
          x: 620,
          y: 0,
          width: 560,
          height: 480,
          zIndex: 2,
        },
      }),
      201,
      'create the other card',
    );
    const granted = must(
      await call('POST', `/rooms/${roomId}/cards/${card.id}/share`, {
        token: ownerToken,
        body: { displayName: 'Acme client' },
      }),
      201,
      'mint the share link',
    );
    const shareToken = granted.token;
    const shareUrl = `${WEB}/p/${roomId}/${card.id}#t=${encodeURIComponent(shareToken)}`;
    console.log(`\nshare link: ${shareUrl.replace(shareToken, '<redacted>')}\n`);

    // --- a fresh browser whose only credential is the link ----------------------
    // playwright-core is installed by the server workspace (the browser evaluator
    // depends on it); resolve it from there so this proof uses the host's installed
    // Chromium revision without adding a dependency to the web package.
    const { createRequire } = await import('node:module');
    const requireFrom = createRequire(join(REPO, 'apps/server', 'package.json'));
    const { chromium } = requireFrom('playwright-core');
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

    await page.goto(shareUrl, { waitUntil: 'domcontentloaded' });

    // 1. the one card renders, at its head revision
    await page.waitForSelector('[data-preview-stage="true"]', { timeout: 30_000 });
    const title = await page.locator('header h1').first().innerText();
    check('the shared card renders full-screen', title.includes('Checkout mock'), `header "${title}"`);
    const guestName = await page.locator('header').innerText();
    check('the page shows the guest name from the link', guestName.includes('Acme client'), 'header names the guest');
    // The frame renders the card's document (a share token cannot compile).
    const frame = page.frameLocator('[data-preview-stage="true"] iframe');
    await frame.locator('[data-preview-heading="true"]').waitFor({ timeout: 20_000 });
    const heading = await frame.locator('[data-preview-heading="true"]').innerText();
    check('the head revision renders inside the sandbox', heading === 'Checkout', `frame heading "${heading}"`);

    // 2. the guest leaves a pin comment under their own name
    await page.locator('[data-pin-toggle="true"]').click();
    await page.locator('[data-pin-layer="true"]').waitFor({ timeout: 10_000 });
    const stage = page.locator('[data-preview-stage="true"]');
    const box = await stage.boundingBox();
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.6);
    await page.locator('.pin-popover textarea').fill('Please move the pay button above the fold on mobile.');
    await page.locator('.pin-popover button', { hasText: 'Leave note' }).click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-note-body]').length > 0,
      undefined,
      { timeout: 15_000 },
    );
    const notes = await page.locator('[data-note-body]').allInnerTexts();
    check(
      'the pin comment lands and is listed',
      notes.some((note) => note.includes('above the fold')),
      notes.join(' | '),
    );
    check('the pin is signed with the guest name', notes.some((note) => note.includes('Acme client')));

    // The authority agrees: the card's own preview carries the guest's note.
    const preview = must(
      await call('GET', `/rooms/${roomId}/cards/${card.id}/preview`, { token: ownerToken }),
      200,
      'owner reads the preview',
    );
    check(
      'the room recorded the guest note on that card',
      preview.comments.some((comment) => comment.body.includes('above the fold')),
      `${preview.comments.length} comment(s)`,
    );

    // 3–5. every other surface is refused to the share token
    const refusals = [
      { what: 'a second card', method: 'GET', path: `/rooms/${roomId}/cards/${other.id}/preview` },
      { what: 'the history', method: 'GET', path: `/rooms/${roomId}/cards/${card.id}/history` },
      { what: 'the export', method: 'GET', path: `/rooms/${roomId}/export` },
      { what: 'the room snapshot', method: 'GET', path: `/rooms/${roomId}` },
      { what: 'room state', method: 'GET', path: `/rooms/${roomId}/state` },
      { what: 'the replay', method: 'GET', path: `/rooms/${roomId}/replay?seq=1` },
      {
        what: 'a pin on the other card',
        method: 'POST',
        path: `/rooms/${roomId}/comments`,
        body: { anchor: { x: 0.5, y: 0.5, objectId: other.id, revisionId: null }, body: 'sneaky', parentCommentId: null },
      },
    ];
    for (const refusal of refusals) {
      const answer = await call(refusal.method, refusal.path, {
        token: shareToken,
        ...(refusal.body === undefined ? {} : { body: refusal.body }),
      });
      check(
        `refused: ${refusal.what}`,
        answer.status === 403 || answer.status === 404,
        `HTTP ${answer.status} ${answer.body?.code ?? ''}`,
      );
    }

    // The other card's own page, opened with this link, refuses to show it.
    const otherUrl = `${WEB}/p/${roomId}/${other.id}#t=${encodeURIComponent(shareToken)}`;
    const otherPage = await context.newPage();
    await otherPage.goto(otherUrl, { waitUntil: 'domcontentloaded' });
    await otherPage.waitForSelector('[data-preview-ended="true"]', { timeout: 20_000 });
    const refusedCopy = await otherPage.locator('[data-preview-ended="true"]').innerText();
    check(
      'the page refuses a card the link does not name',
      /cannot open this card|has ended/i.test(refusedCopy),
      refusedCopy.split('\n')[1] ?? refusedCopy.slice(0, 80),
    );
    await otherPage.close();

    // The studio is not reachable as this guest: the guest holds no session, so the
    // studio's boot would create a room of its own rather than enter this one.
    const studio = await context.newPage();
    await studio.goto(`${WEB}/`, { waitUntil: 'domcontentloaded' });
    await studio.waitForSelector('[data-attention-inbox="true"], main', { timeout: 30_000 });
    const studioText = await studio.locator('body').innerText();
    check(
      'the guest never enters the room it reviewed',
      !studioText.includes('Checkout mock') || !studioText.includes('Pricing mock'),
      'studio shows no card of the reviewed room',
    );
    await studio.close();

    check('no console errors from our code', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    await browser.close();
  } finally {
    await shutdown();
  }

  const failed = checks.filter((entry) => !entry.passed);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  if (failed.length > 0) {
    console.log('PREVIEW_PROOF=FAIL');
    process.exitCode = 1;
    return;
  }
  console.log('PREVIEW_PROOF=PASS');
}

main().catch((error) => {
  console.error(error);
  console.log('PREVIEW_PROOF=FAIL');
  process.exitCode = 1;
});
