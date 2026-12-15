import {
  KitManifest,
  ProjectKit,
  type BriefContent,
  type Decision,
  type KitChangelogEntry,
  type KitManifestEntry,
  type LiveCheck,
  type ObjectId,
  type ProjectKitPrototype,
  type ProjectKitTasks,
  type ProjectKitTest,
  type Revision,
  type RevisionId,
  type RoomSnapshot,
} from '@kiln/protocol';
import { evaluateChecks } from '../checks/evaluator.ts';

export type ProjectKitOptions = {
  /** Restrict the kit to these cards; everything else in the room is ignored. */
  readonly objectIds?: readonly ObjectId[];
};

function renderChecklist(items: BriefContent['goals'], emptyLine: string): string {
  if (items.length === 0) return `${emptyLine}\n`;
  return items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.label}`).join('\n') + '\n';
}

function renderBrief(brief: BriefContent): string {
  return [
    `## ${brief.title}`,
    '',
    brief.bodyMarkdown.trim().length === 0 ? '_No brief body._' : brief.bodyMarkdown.trim(),
    '',
    '### Goals',
    '',
    renderChecklist(brief.goals, '_None recorded._'),
    '### Constraints',
    '',
    renderChecklist(brief.constraints, '_None recorded._'),
    '### Open questions',
    '',
    renderChecklist(brief.openQuestions, '_None recorded._'),
  ].join('\n');
}

function renderSpec(
  roomName: string,
  briefs: readonly BriefContent[],
  prototypes: readonly ProjectKitPrototype[],
  tasks: readonly ProjectKitTasks[],
  checks: readonly PrototypeChecks[],
): string {
  const header = [
    `# ${roomName}`,
    '',
    'Exported from Kiln. Each card contributes its accepted revision: the revision a',
    'human approved, or the current revision where nothing has been approved yet.',
    '',
    '## Layout',
    '',
    '- `SPEC.md` — this document, built from the room briefs.',
    '- `prototype/index.html`, `prototype/styles.css`, `prototype/app.js` — the accepted prototype source.',
    '- `tasks.json` — the accepted task rows.',
    '- `tests/kiln.spec.ts` — a Playwright test per Check Bar assertion the accepted source passes.',
    '',
    '',
  ].join('\n');

  const inventory = [
    '## Accepted work',
    '',
    prototypes.length === 0
      ? '- No accepted prototype.'
      : prototypes
          .map((prototype) => `- prototype \`${prototype.objectId}\` (revision \`${prototype.revisionId}\`)`)
          .join('\n'),
    tasks.length === 0
      ? '- No accepted task list.'
      : tasks.map((entry) => `- tasks \`${entry.objectId}\` (revision \`${entry.revisionId}\`)`).join('\n'),
    '',
  ].join('\n');

  const protectedChecks = [
    '',
    '## Checks the exported tests protect',
    '',
    checks.length === 0
      ? '- No Check Bar assertion passes on the accepted source, so no test is generated.'
      : checks
          .map((entry) =>
            [
              `### ${entry.prototype.title} (\`${entry.prototype.objectId}\`)`,
              '',
              entry.checks.length === 0
                ? '- Nothing passes yet.'
                : entry.checks.map((check) => `- \`${check.kind}\` — ${check.label}`).join('\n'),
            ].join('\n'),
          )
          .join('\n\n'),
    '',
  ].join('\n');

  const briefSections =
    briefs.length === 0 ? '\n## Brief\n\n_No brief cards._\n' : '\n' + briefs.map(renderBrief).join('\n');
  return `${header}${inventory}${protectedChecks}${briefSections}`;
}

/**
 * The revision a card's accepted state is read from: the revision the most recent
 * human `approve` decision named, or the head revision when nothing has been
 * approved yet. An unapproved revision landed after an approval is *not* shipped,
 * and a proposal (an agent's draft) never is.
 */
function acceptedRevisions(snapshot: RoomSnapshot): Map<ObjectId, Revision> {
  const heads = new Map<ObjectId, Revision>();
  for (const revision of snapshot.revisions) {
    const current = heads.get(revision.objectId);
    if (current === undefined || revision.seq > current.seq) heads.set(revision.objectId, revision);
  }

  const approvals = new Map<ObjectId, Decision>();
  for (const decision of snapshot.decisions) {
    if (decision.kind !== 'approve') continue;
    const current = approvals.get(decision.objectId);
    if (current === undefined || decision.createdAt >= current.createdAt) {
      approvals.set(decision.objectId, decision);
    }
  }

  const accepted = new Map<ObjectId, Revision>();
  for (const [objectId, head] of heads) {
    const approval = approvals.get(objectId);
    if (approval === undefined) {
      accepted.set(objectId, head);
      continue;
    }
    const approved = snapshot.revisions.find(
      (revision) => revision.revisionId === approval.revisionId && revision.objectId === objectId,
    );
    accepted.set(objectId, approved ?? head);
  }
  return accepted;
}

// --- generated tests -------------------------------------------------------

/** Where a kit's single generated test file lives, relative to the kit root. */
const KIT_TEST_PATH = 'tests/kiln.spec.ts';

type PrototypeChecks = {
  readonly prototype: ProjectKitPrototype;
  /** Kit-relative directory holding this prototype's three source files. */
  readonly directory: string;
  readonly checks: readonly LiveCheck[];
};

const GENERATED_HEADER = `/**
 * Generated by Kiln from the accepted revision's passing Check Bar.
 *
 * One test per assertion the exported source satisfies. The prototype is read
 * from disk on every run, so editing the exported copy changes the result: this
 * is the regression gate the kit exists to hand over.`;

const GENERATED_RUNTIME = `
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The exported prototype, composed the way the sandbox renders it. */
function documentFor(directory: string): string {
  const root = join(KIT_ROOT, directory);
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const css = readFileSync(join(root, 'styles.css'), 'utf8');
  const js = readFileSync(join(root, 'app.js'), 'utf8');
  const withStyle = html.includes('</head>')
    ? html.replace('</head>', '<style>\\n' + css + '\\n</style>\\n</head>')
    : '<style>\\n' + css + '\\n</style>\\n' + html;
  return withStyle.includes('</body>')
    ? withStyle.replace('</body>', '<script>\\n' + js + '\\n</script>\\n</body>')
    : withStyle + '\\n<script>\\n' + js + '\\n</script>';
}

async function open(page: Page, directory: string): Promise<void> {
  await page.setContent(documentFor(directory));
}
`;

const OVERFLOW_HELPER = `
/** Horizontal overflow the browser actually reports, in CSS pixels. */
const OVERFLOW_PX = (): number => {
  const root = document.documentElement;
  return Math.max(0, root.scrollWidth - root.clientWidth);
};
`;

const CONTRAST_HELPER = `
/** WCAG 2.1 contrast ratio of an element's text against its nearest opaque background. */
const CONTRAST_RATIO = (selector: string): number => {
  const parse = (value: string): number[] | null => {
    const match = /rgba?\\(([^)]+)\\)/.exec(value);
    if (match === null) return null;
    const parts = (match[1] ?? '').split(',').map((part) => Number.parseFloat(part.trim()));
    if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) return null;
    return parts;
  };
  const channel = (value: number): number => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (rgb: readonly number[]): number =>
    0.2126 * channel(rgb[0] ?? 0) + 0.7152 * channel(rgb[1] ?? 0) + 0.0722 * channel(rgb[2] ?? 0);
  const element = document.querySelector(selector);
  if (element === null) return 0;
  const foreground = parse(getComputedStyle(element).color);
  let background: number[] | null = null;
  let node: Element | null = element;
  while (node !== null && background === null) {
    const value = parse(getComputedStyle(node).backgroundColor);
    if (value !== null && (value[3] ?? 1) > 0) background = value;
    node = node.parentElement;
  }
  if (foreground === null) return 0;
  const behind = background ?? [255, 255, 255];
  const first = luminance(foreground);
  const second = luminance(behind);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};
`;

const A11Y_HELPER = `
/** The room's deterministic a11y subset, measured on the rendered document. */
const A11Y_VIOLATIONS = (): number => {
  const named = (element: Element): boolean => {
    const label = (element.getAttribute('aria-label') ?? element.getAttribute('title') ?? '').trim();
    return label.length > 0;
  };
  const labelledBy = (element: Element): boolean => {
    const id = element.getAttribute('id');
    if (id === null || id.length === 0) return false;
    return Array.from(document.querySelectorAll('label')).some(
      (label) => label.getAttribute('for') === id,
    );
  };
  const text = (element: Element): string => (element.textContent ?? '').replace(/\\s+/g, ' ').trim();
  let violations = 0;
  const selector = 'img, button, a, input, textarea, select';
  for (const element of Array.from(document.querySelectorAll(selector))) {
    const tag = element.tagName.toLowerCase();
    if (tag === 'img') {
      if ((element.getAttribute('alt') ?? '').trim().length === 0) violations += 1;
      continue;
    }
    if (tag === 'button' || tag === 'a') {
      if (text(element).length === 0 && !named(element)) violations += 1;
      continue;
    }
    if (tag === 'input') {
      const type = (element.getAttribute('type') ?? 'text').toLowerCase();
      if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset') continue;
    }
    if (!named(element) && !labelledBy(element)) violations += 1;
  }
  return violations;
};
`;

/** A single-quoted TypeScript string literal, safe for any selector or label. */
function literal(value: string): string {
  return JSON.stringify(value);
}

function renderTest(check: LiveCheck, directory: string): readonly string[] {
  const dir = literal(directory);
  switch (check.kind) {
    case 'console-error':
      return [
        `test(${literal(check.label)}, async ({ page }) => {`,
        '  const problems: string[] = [];',
        '  page.on("console", (message) => {',
        '    if (message.type() === "error") problems.push(message.text());',
        '  });',
        '  page.on("pageerror", (error) => problems.push(error.message));',
        `  await open(page, ${dir});`,
        '  expect(problems.length, problems.join("\\n")).toBeLessThanOrEqual(0);',
        '});',
      ];
    case 'overflow':
      return [
        `test(${literal(check.label)}, async ({ page }) => {`,
        `  await page.setViewportSize({ width: ${check.viewportWidth}, height: 900 });`,
        `  await open(page, ${dir});`,
        '  const overflow = await page.evaluate(OVERFLOW_PX);',
        `  expect(overflow, overflow + "px past ${check.viewportWidth}px").toBeLessThanOrEqual(${check.maxHorizontalOverflowPx});`,
        '});',
      ];
    case 'contrast':
      return [
        `test(${literal(check.label)}, async ({ page }) => {`,
        `  await open(page, ${dir});`,
        `  const ratio = await page.evaluate(CONTRAST_RATIO, ${literal(check.selector)});`,
        `  expect(Number(ratio.toFixed(2))).toBeGreaterThanOrEqual(${check.minRatio});`,
        '});',
      ];
    case 'a11y':
      return [
        `test(${literal(check.label)}, async ({ page }) => {`,
        `  await open(page, ${dir});`,
        '  const violations = await page.evaluate(A11Y_VIOLATIONS);',
        `  expect(violations, violations + " unnamed control(s)").toBeLessThanOrEqual(${check.maxViolations});`,
        '});',
      ];
    case 'dom-assertion': {
      const selector = literal(check.selector);
      const expected = check.expected ?? '';
      switch (check.assertion) {
        case 'exists':
          return [
            `test(${literal(check.label)}, async ({ page }) => {`,
            `  await open(page, ${dir});`,
            `  expect(await page.locator(${selector}).count()).toBeGreaterThan(0);`,
            '});',
          ];
        case 'not-exists':
          return [
            `test(${literal(check.label)}, async ({ page }) => {`,
            `  await open(page, ${dir});`,
            `  expect(await page.locator(${selector}).count()).toBe(0);`,
            '});',
          ];
        case 'text-equals':
          return [
            `test(${literal(check.label)}, async ({ page }) => {`,
            `  await open(page, ${dir});`,
            `  const text = ((await page.locator(${selector}).first().textContent()) ?? "").replace(/\\s+/g, " ").trim();`,
            `  expect(text).toBe(${literal(expected.trim())});`,
            '});',
          ];
        case 'count-at-least': {
          const count = Number.parseInt(expected, 10);
          return [
            `test(${literal(check.label)}, async ({ page }) => {`,
            `  await open(page, ${dir});`,
            `  expect(await page.locator(${selector}).count()).toBeGreaterThanOrEqual(${Number.isFinite(count) ? count : 1});`,
            '});',
          ];
        }
      }
    }
  }
}

/**
 * The generated spec. Deterministic by construction: no timestamps, no absolute
 * paths, and every ordering comes from the snapshot (cards in order, checks in
 * check-bar order), so two pulls of one revision are byte-identical.
 */
function renderTestFile(entries: readonly PrototypeChecks[]): string {
  const kinds = new Set(entries.flatMap((entry) => entry.checks.map((check) => check.kind)));
  const lines: string[] = [GENERATED_HEADER];

  for (const entry of entries) {
    lines.push(' *', ` * ${entry.prototype.objectId} — ${entry.prototype.title} (revision ${entry.prototype.revisionId})`);
    for (const check of entry.checks) lines.push(` *   - ${check.kind}: ${check.label}`);
  }
  lines.push(' */', GENERATED_RUNTIME.trimEnd(), '');

  if (kinds.has('overflow')) lines.push(OVERFLOW_HELPER.trimEnd(), '');
  if (kinds.has('contrast')) lines.push(CONTRAST_HELPER.trimEnd(), '');
  if (kinds.has('a11y')) lines.push(A11Y_HELPER.trimEnd(), '');

  for (const entry of entries) {
    lines.push(`test.describe(${literal(`${entry.prototype.title} (${entry.prototype.objectId})`)}, () => {`);
    for (const check of entry.checks) {
      for (const line of renderTest(check, entry.directory)) lines.push(`  ${line}`);
      lines.push('');
    }
    if (lines.at(-1) === '') lines.pop();
    lines.push('});', '');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Pure function over a room snapshot: the Export Kit the user downloads and the
 * `kiln_pull_accepted` tool returns. It reads accepted revision payloads only, so
 * nothing a client keeps private and nothing unapproved can reach the kit.
 *
 * The kit's test file is built from the accepted revision's own Check Bar, run
 * through the same deterministic evaluator the room measures with: an assertion
 * that fails or cannot be evaluated on the exported source is never emitted as a
 * passing test.
 */
export function buildProjectKit(snapshot: RoomSnapshot, options: ProjectKitOptions = {}): ProjectKit {
  const only = options.objectIds === undefined ? null : new Set<ObjectId>(options.objectIds);
  const accepted = acceptedRevisions(snapshot);
  const briefs: BriefContent[] = [];
  const prototypes: ProjectKitPrototype[] = [];
  const tasks: ProjectKitTasks[] = [];

  for (const card of snapshot.cards) {
    if (only !== null && !only.has(card.id)) continue;
    const revision = accepted.get(card.id);
    if (revision === undefined) continue;
    const payload = revision.payload;
    switch (payload.type) {
      case 'brief':
        briefs.push(payload);
        break;
      case 'prototype':
        prototypes.push({
          objectId: card.id,
          revisionId: revision.revisionId,
          title: payload.title,
          source: payload.source,
          viewport: payload.viewport,
          checkBar: payload.checkBar,
        });
        break;
      case 'tasks':
        tasks.push({
          objectId: card.id,
          revisionId: revision.revisionId,
          title: payload.title,
          rows: payload.rows,
        });
        break;
    }
  }

  const single = prototypes.length === 1;
  const entries: PrototypeChecks[] = prototypes.map((prototype) => {
    const passed = new Set(
      evaluateChecks(prototype.source, prototype.checkBar)
        .filter((outcome) => outcome.status === 'passed')
        .map((outcome) => outcome.checkId),
    );
    return {
      prototype,
      directory: single ? 'prototype' : `prototype/${prototype.objectId}`,
      checks: prototype.checkBar.filter((check) => passed.has(check.checkId)),
    };
  });

  const tested = entries.filter((entry) => entry.checks.length > 0);
  const tests: ProjectKitTest[] =
    tested.length === 0 ? [] : [{ path: KIT_TEST_PATH, content: renderTestFile(tested) }];

  return ProjectKit.parse({
    specMarkdown: renderSpec(snapshot.room.name, briefs, prototypes, tasks, entries),
    prototypes,
    tasks,
    tests,
  });
}

// --- the manifest and the delta --------------------------------------------

/**
 * The accepted revision per card, sorted by object id. This is the token a client keeps
 * and hands back as `since`, so two manifests of one room state compare equal without
 * the client parsing the kit.
 */
export function buildKitManifest(snapshot: RoomSnapshot): KitManifest {
  const entries: KitManifestEntry[] = [];
  for (const [objectId, revision] of acceptedRevisions(snapshot)) {
    entries.push({ objectId, revisionId: revision.revisionId });
  }
  entries.sort((a, b) => a.objectId.localeCompare(b.objectId));
  return KitManifest.parse({ roomId: snapshot.roomId, entries });
}

/** A refusal the route turns into a named 4xx; never a silent full pull. */
export type KitManifestRefusal =
  | { readonly kind: 'invalid'; readonly reason: string }
  | { readonly kind: 'unknown-revision'; readonly reason: string }
  | { readonly kind: 'foreign-room'; readonly reason: string };

export type KitDeltaResult =
  | {
      readonly ok: true;
      readonly kit: ProjectKit;
      readonly manifest: KitManifest;
      readonly changelog: readonly KitChangelogEntry[];
    }
  | { readonly ok: false; readonly refusal: KitManifestRefusal };

/**
 * The pull after a pull. `since` is the raw manifest a client kept: it is parsed here so
 * a manifest that no longer parses, names a revision this room never had, or comes from
 * another room is refused by name instead of answered with everything. Only the cards
 * whose accepted revision moved are built, and each one gets a changelog line naming the
 * revision it moved from, the revision it moved to, who accepted it and how.
 */
export function buildKitDelta(
  snapshot: RoomSnapshot,
  since: unknown,
  options: ProjectKitOptions = {},
): KitDeltaResult {
  const parsed = KitManifest.safeParse(since);
  if (!parsed.success) {
    return {
      ok: false,
      refusal: {
        kind: 'invalid',
        reason: 'that `since` value is not a kit manifest; pass the manifest a previous pull returned',
      },
    };
  }
  if (parsed.data.roomId !== snapshot.roomId) {
    return {
      ok: false,
      refusal: {
        kind: 'foreign-room',
        reason: `that manifest is for room ${parsed.data.roomId}, not for ${snapshot.roomId}`,
      },
    };
  }
  const known = new Map<string, Revision>();
  for (const revision of snapshot.revisions) known.set(revision.revisionId, revision);
  for (const entry of parsed.data.entries) {
    const revision = known.get(entry.revisionId);
    if (revision === undefined || revision.objectId !== entry.objectId) {
      return {
        ok: false,
        refusal: {
          kind: 'unknown-revision',
          reason: `manifest revision ${entry.revisionId} is not a revision of card ${entry.objectId} in this room`,
        },
      };
    }
  }

  const accepted = acceptedRevisions(snapshot);
  const before = new Map<string, string>();
  for (const entry of parsed.data.entries) before.set(entry.objectId, entry.revisionId);
  const only = options.objectIds === undefined ? null : new Set<ObjectId>(options.objectIds);
  const changed: ObjectId[] = [];
  const changelog: KitChangelogEntry[] = [];
  for (const [objectId, revision] of accepted) {
    if (only !== null && !only.has(objectId)) continue;
    const previous = before.get(objectId);
    if (previous === revision.revisionId) continue;
    changed.push(objectId);
    const approval = latestApprovalFor(snapshot, objectId, revision.revisionId);
    changelog.push({
      objectId,
      fromRevisionId: previous === undefined ? null : (previous as RevisionId),
      toRevisionId: revision.revisionId,
      // Who accepted it: the human who approved that revision, or — when the card's
      // head was never approved — the revision's own author, with no decision and no
      // origin, which the entry says rather than inventing one.
      acceptedBy: approval === null ? revision.author.sponsorId : approval.decidedBy.sponsorId,
      acceptedAt: approval === null ? revision.createdAt : approval.createdAt,
      decisionId: approval === null ? null : approval.id,
      origin: approval === null ? null : (approval.origin ?? null),
    });
  }
  changelog.sort((a, b) => a.objectId.localeCompare(b.objectId));
  return {
    ok: true,
    kit: buildProjectKit(snapshot, { objectIds: changed }),
    manifest: buildKitManifest(snapshot),
    changelog,
  };
}

/** The approval decision that names this exact revision, newest first, if any. */
function latestApprovalFor(
  snapshot: RoomSnapshot,
  objectId: ObjectId,
  revisionId: RevisionId,
): Decision | null {
  let found: Decision | null = null;
  for (const decision of snapshot.decisions) {
    if (decision.kind !== 'approve') continue;
    if (decision.objectId !== objectId || decision.revisionId !== revisionId) continue;
    if (found === null || decision.createdAt >= found.createdAt) found = decision;
  }
  return found;
}
