import {
  BriefContent,
  PrototypeSource,
  type ChecklistItem,
  type LiveCheck,
  type RevisionSource,
} from '@kiln/protocol';
import { newCheckId, newItemId } from '../ids.ts';

/**
 * Turning imported text into the two cards the room shows.
 *
 * The brief is a real brief, not a text dump: the title is the document's own
 * heading, the body is the text, and the requirement lines are the document's own
 * bullets, so the checklist starts out meaning something. The prototype is a seed
 * that renders the brief's opening at any viewport width; it is what the provider is
 * asked to improve, and what the deterministic fallback returns when there is no
 * provider, so an import always lands something a person can look at.
 */

const TITLE_LIMIT = 80;
const BULLET = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*\S)\s*$/;
const QUESTION = /\?\s*$/;

function firstMeaningfulLine(text: string): string {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return '';
}

/** The document's own title: its first markdown heading, else its first line. */
export function titleFrom(text: string, fallback: string): string {
  const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(text);
  const candidate = (heading?.[1] ?? firstMeaningfulLine(text)).replace(/[*_`]/g, '').trim();
  if (candidate.length === 0) return fallback;
  return candidate.length <= TITLE_LIMIT ? candidate : `${candidate.slice(0, TITLE_LIMIT - 1).trimEnd()}…`;
}

function bullets(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split('\n')) {
    const match = BULLET.exec(line);
    if (match === null) continue;
    const label = (match[1] ?? '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
    if (label.length === 0 || label.length > 200) continue;
    found.push(label);
  }
  return found;
}

function items(labels: readonly string[]): ChecklistItem[] {
  return labels.map((label) => ({ id: newItemId(), label, done: false }));
}

/**
 * The brief an import produces. Goals are the document's bullets (a PRD's
 * requirements are its bullets far more often than not), open questions are its
 * question lines, and constraints stay empty rather than being guessed: an empty
 * list is honest, an invented one is not.
 */
export function briefContentFrom(text: string, source: RevisionSource): BriefContent {
  const lines = bullets(text);
  const questions = lines.filter((line) => QUESTION.test(line)).slice(0, 5);
  const goals = lines.filter((line) => !QUESTION.test(line)).slice(0, 8);
  const fallbackTitle =
    source.kind === 'import-url' ? 'Imported page' : source.kind === 'import-note' ? 'Imported note' : 'Imported brief';
  return BriefContent.parse({
    type: 'brief',
    title: titleFrom(text, fallbackTitle),
    bodyMarkdown: text,
    goals: items(goals),
    constraints: [],
    openQuestions: items(questions),
  });
}

/**
 * The check bar an imported prototype starts with: the two assertions that hold for
 * any page a person would accept, measured at the phone width the product promises.
 */
export function importedCheckBar(): LiveCheck[] {
  return [
    {
      kind: 'console-error',
      checkId: newCheckId(),
      label: 'No console errors',
      maxErrors: 0,
    },
    {
      kind: 'overflow',
      checkId: newCheckId(),
      label: 'No horizontal overflow at 390px',
      viewportWidth: 390,
      maxHorizontalOverflowPx: 0,
    },
  ];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The seed the generator is handed: a page that already renders the imported brief,
 * so the first thing the room shows is the user's own content and the provider's job
 * is to improve it rather than to invent it.
 */
export function seedSourceFrom(brief: BriefContent, source: RevisionSource): PrototypeSource {
  const opening = brief.bodyMarkdown
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^#{1,6}\s/.test(line))
    .slice(0, 6)
    .map((line) => `      <p>${escapeHtml(line.replace(BULLET, '$1'))}</p>`)
    .join('\n');
  const requirements =
    brief.goals.length === 0
      ? ''
      : `      <ul>\n${brief.goals.map((goal) => `        <li>${escapeHtml(goal.label)}</li>`).join('\n')}\n      </ul>`;
  const provenance = source.kind === 'import-url' ? 'Imported page' : 'Imported text';
  return PrototypeSource.parse({
    html: [
      `<main class="kiln-import">`,
      `  <header>`,
      `    <p class="kiln-import-source">${provenance}</p>`,
      `    <h1>${escapeHtml(brief.title)}</h1>`,
      `  </header>`,
      `  <section class="kiln-import-body">`,
      opening,
      `  </section>`,
      requirements === '' ? '' : `  <section class="kiln-import-requirements">\n    <h2>What it asks for</h2>\n${requirements}\n  </section>`,
      `</main>`,
    ]
      .filter((line) => line.length > 0)
      .join('\n'),
    css: [
      ':root { color-scheme: light; }',
      'body { margin: 0; font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; color: #16181d; }',
      '.kiln-import { max-width: 100%; box-sizing: border-box; padding: 24px; }',
      '.kiln-import-source { margin: 0 0 4px; font-size: 12px; letter-spacing: .08em; text-transform: uppercase; color: #6b7280; }',
      '.kiln-import h1 { margin: 0 0 16px; font-size: 28px; line-height: 1.2; overflow-wrap: anywhere; }',
      '.kiln-import h2 { margin: 24px 0 8px; font-size: 18px; }',
      '.kiln-import p, .kiln-import li { overflow-wrap: anywhere; }',
      '.kiln-import ul { padding-left: 20px; }',
    ].join('\n'),
    js: '',
  });
}
