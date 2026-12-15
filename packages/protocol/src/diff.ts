import { z } from 'zod';
import { ChecklistItem, TaskRow, type CardContent } from './cards.js';
import { LiveCheck } from './checks.js';
import { CheckId, ItemId } from './ids.js';
import { JsonValue } from './primitives.js';

/**
 * How one field moved between two revisions. `added` and `removed` carry only the
 * side that exists; `changed` carries both, so a renderer never has to guess.
 */
export const RevisionChangeKind = z.enum(['added', 'removed', 'changed']);
export type RevisionChangeKind = z.infer<typeof RevisionChangeKind>;

/**
 * One typed change, addressable by `path`. The path is the content's own field path
 * (`source.css`, `goals[itm_0001].done`, `rows[itm_0010].status`), so a client can
 * highlight the exact field a revision moved without re-diffing anything.
 */
export const RevisionDiffEntry = z.strictObject({
  path: z.string().min(1).max(200),
  kind: RevisionChangeKind,
  before: JsonValue.optional(),
  after: JsonValue.optional(),
});
export type RevisionDiffEntry = z.infer<typeof RevisionDiffEntry>;

/** A text field that changed: `title` and `bodyMarkdown` on a brief, source on a prototype. */
export const TextChange = z.strictObject({
  before: z.string(),
  after: z.string(),
});
export type TextChange = z.infer<typeof TextChange>;

/** A checklist entry whose checkbox moved, named by both its label and its state. */
export const ChecklistToggle = z.strictObject({
  id: ItemId,
  label: z.string().min(1).max(200),
  before: z.boolean(),
  after: z.boolean(),
});
export type ChecklistToggle = z.infer<typeof ChecklistToggle>;

/** One checklist (`goals`, `constraints`, `openQuestions`) between two revisions. */
export const ChecklistDiff = z.strictObject({
  added: z.array(ChecklistItem),
  removed: z.array(ChecklistItem),
  toggled: z.array(ChecklistToggle),
});
export type ChecklistDiff = z.infer<typeof ChecklistDiff>;

/** Which of a prototype's three source files moved, with both sides of each. */
export const PrototypeSourceDiff = z.strictObject({
  html: TextChange.optional(),
  css: TextChange.optional(),
  js: TextChange.optional(),
});
export type PrototypeSourceDiff = z.infer<typeof PrototypeSourceDiff>;

/** One check definition whose `checkId` survived but whose rule changed. */
export const CheckBarChange = z.strictObject({
  checkId: CheckId,
  before: LiveCheck,
  after: LiveCheck,
});
export type CheckBarChange = z.infer<typeof CheckBarChange>;

/**
 * A check bar between two revisions. `reordered` is separate from the three lists
 * because array order is execution order: the same checks in a new order is a real
 * change even though nothing was added, removed or redefined.
 */
export const CheckBarDiff = z.strictObject({
  added: z.array(LiveCheck),
  removed: z.array(LiveCheck),
  changed: z.array(CheckBarChange),
  reordered: z.boolean(),
});
export type CheckBarDiff = z.infer<typeof CheckBarDiff>;

export const TaskRowField = z.enum(['title', 'owner', 'status', 'acceptanceCriteria']);
export type TaskRowField = z.infer<typeof TaskRowField>;

/** One field of one task row, with both sides. */
export const TaskRowFieldChange = z.strictObject({
  field: TaskRowField,
  before: JsonValue,
  after: JsonValue,
});
export type TaskRowFieldChange = z.infer<typeof TaskRowFieldChange>;

/** A task row that survived but moved: only the fields that differ are listed. */
export const TaskRowChange = z.strictObject({
  id: ItemId,
  fields: z.array(TaskRowFieldChange).min(1),
});
export type TaskRowChange = z.infer<typeof TaskRowChange>;

export const TaskRowsDiff = z.strictObject({
  added: z.array(TaskRow),
  removed: z.array(TaskRow),
  changed: z.array(TaskRowChange),
});
export type TaskRowsDiff = z.infer<typeof TaskRowsDiff>;

const briefDiffShape = {
  type: z.literal('brief'),
  entries: z.array(RevisionDiffEntry),
  title: TextChange.optional(),
  bodyMarkdown: TextChange.optional(),
  goals: ChecklistDiff,
  constraints: ChecklistDiff,
  openQuestions: ChecklistDiff,
};

const prototypeDiffShape = {
  type: z.literal('prototype'),
  entries: z.array(RevisionDiffEntry),
  title: TextChange.optional(),
  source: PrototypeSourceDiff,
  viewport: TextChange.optional(),
  checkBar: CheckBarDiff,
};

const tasksDiffShape = {
  type: z.literal('tasks'),
  entries: z.array(RevisionDiffEntry),
  title: TextChange.optional(),
  rows: TaskRowsDiff,
};

export const BriefRevisionDiff = z.strictObject(briefDiffShape);
export type BriefRevisionDiff = z.infer<typeof BriefRevisionDiff>;

export const PrototypeRevisionDiff = z.strictObject(prototypeDiffShape);
export type PrototypeRevisionDiff = z.infer<typeof PrototypeRevisionDiff>;

export const TasksRevisionDiff = z.strictObject(tasksDiffShape);
export type TasksRevisionDiff = z.infer<typeof TasksRevisionDiff>;

/**
 * The typed diff a Compare view renders. It is discriminated by the card type, so
 * every branch is the content the client is looking at: a prototype compare cannot
 * arrive with a `rows` field, and the per-type branch already says which source
 * file, checklist or task row moved.
 */
export const RevisionDiff = z.discriminatedUnion('type', [
  BriefRevisionDiff,
  PrototypeRevisionDiff,
  TasksRevisionDiff,
]);
export type RevisionDiff = z.infer<typeof RevisionDiff>;

function json(value: unknown): JsonValue {
  return JsonValue.parse(value);
}

function textChange(entries: RevisionDiffEntry[], path: string, before: string, after: string): TextChange | null {
  if (before === after) return null;
  entries.push({ path, kind: 'changed', before, after });
  return { before, after };
}

function diffChecklist(
  path: string,
  left: readonly ChecklistItem[],
  right: readonly ChecklistItem[],
  entries: RevisionDiffEntry[],
): ChecklistDiff {
  const before = new Map(left.map((item) => [item.id, item]));
  const after = new Map(right.map((item) => [item.id, item]));
  const added: ChecklistItem[] = [];
  const removed: ChecklistItem[] = [];
  const toggled: ChecklistToggle[] = [];

  for (const [id, item] of after) {
    const previous = before.get(id);
    if (previous === undefined) {
      added.push(item);
      entries.push({ path: `${path}[${id}]`, kind: 'added', after: json(item) });
      continue;
    }
    if (previous.done !== item.done) {
      toggled.push({ id: item.id, label: item.label, before: previous.done, after: item.done });
      entries.push({
        path: `${path}[${id}].done`,
        kind: 'changed',
        before: previous.done,
        after: item.done,
      });
    }
    if (previous.label !== item.label) {
      entries.push({
        path: `${path}[${id}].label`,
        kind: 'changed',
        before: previous.label,
        after: item.label,
      });
    }
  }
  for (const [id, item] of before) {
    if (after.has(id)) continue;
    removed.push(item);
    entries.push({ path: `${path}[${id}]`, kind: 'removed', before: json(item) });
  }
  return { added, removed, toggled };
}

function diffCheckBar(
  left: readonly LiveCheck[],
  right: readonly LiveCheck[],
  entries: RevisionDiffEntry[],
): CheckBarDiff {
  const before = new Map(left.map((check) => [check.checkId, check]));
  const after = new Map(right.map((check) => [check.checkId, check]));
  const added: LiveCheck[] = [];
  const removed: LiveCheck[] = [];
  const changed: CheckBarChange[] = [];

  for (const [checkId, check] of after) {
    const previous = before.get(checkId);
    if (previous === undefined) {
      added.push(check);
      entries.push({ path: `checkBar[${checkId}]`, kind: 'added', after: json(check) });
      continue;
    }
    if (JSON.stringify(previous) === JSON.stringify(check)) continue;
    changed.push({ checkId, before: previous, after: check });
    entries.push({
      path: `checkBar[${checkId}]`,
      kind: 'changed',
      before: json(previous),
      after: json(check),
    });
  }
  for (const [checkId, check] of before) {
    if (after.has(checkId)) continue;
    removed.push(check);
    entries.push({ path: `checkBar[${checkId}]`, kind: 'removed', before: json(check) });
  }

  const leftOrder = left.map((check) => check.checkId).join(',');
  const rightOrder = right.map((check) => check.checkId).join(',');
  const reordered = added.length === 0 && removed.length === 0 && leftOrder !== rightOrder;
  if (reordered) {
    entries.push({
      path: 'checkBar',
      kind: 'changed',
      before: json(left.map((check) => check.checkId)),
      after: json(right.map((check) => check.checkId)),
    });
  }
  return { added, removed, changed, reordered };
}

const TASK_ROW_FIELDS: readonly TaskRowField[] = [
  'title',
  'owner',
  'status',
  'acceptanceCriteria',
];

function diffTaskRows(
  left: readonly TaskRow[],
  right: readonly TaskRow[],
  entries: RevisionDiffEntry[],
): TaskRowsDiff {
  const before = new Map(left.map((row) => [row.id, row]));
  const after = new Map(right.map((row) => [row.id, row]));
  const added: TaskRow[] = [];
  const removed: TaskRow[] = [];
  const changed: TaskRowChange[] = [];

  for (const [id, row] of after) {
    const previous = before.get(id);
    if (previous === undefined) {
      added.push(row);
      entries.push({ path: `rows[${id}]`, kind: 'added', after: json(row) });
      continue;
    }
    const fields: TaskRowFieldChange[] = [];
    for (const field of TASK_ROW_FIELDS) {
      if (JSON.stringify(previous[field]) === JSON.stringify(row[field])) continue;
      const change: TaskRowFieldChange = {
        field,
        before: json(previous[field]),
        after: json(row[field]),
      };
      fields.push(change);
      entries.push({
        path: `rows[${id}].${field}`,
        kind: 'changed',
        before: change.before,
        after: change.after,
      });
    }
    if (fields.length > 0) changed.push({ id, fields });
  }
  for (const [id, row] of before) {
    if (after.has(id)) continue;
    removed.push(row);
    entries.push({ path: `rows[${id}]`, kind: 'removed', before: json(row) });
  }
  return { added, removed, changed };
}

/**
 * Two payloads of one card, as the typed diff a Compare view renders. The entries
 * list is ordered deterministically (title, then the content in payload order), and
 * a change to the payload that no per-field rule names still yields one entry, so a
 * diff is empty only when the two payloads are equal.
 */
export function diffCardContent(left: CardContent, right: CardContent): RevisionDiff {
  if (left.type !== right.type) {
    throw new Error(`cannot diff a ${left.type} payload against a ${right.type} payload`);
  }
  const entries: RevisionDiffEntry[] = [];
  const title = textChange(entries, 'title', left.title, right.title);

  if (left.type === 'brief' && right.type === 'brief') {
    const bodyMarkdown = textChange(
      entries,
      'bodyMarkdown',
      left.bodyMarkdown,
      right.bodyMarkdown,
    );
    const goals = diffChecklist('goals', left.goals, right.goals, entries);
    const constraints = diffChecklist('constraints', left.constraints, right.constraints, entries);
    const openQuestions = diffChecklist(
      'openQuestions',
      left.openQuestions,
      right.openQuestions,
      entries,
    );
    return BriefRevisionDiff.parse({
      type: 'brief',
      entries: finish(left, right, entries),
      ...(title === null ? {} : { title }),
      ...(bodyMarkdown === null ? {} : { bodyMarkdown }),
      goals,
      constraints,
      openQuestions,
    });
  }

  if (left.type === 'prototype' && right.type === 'prototype') {
    const source: { html?: TextChange; css?: TextChange; js?: TextChange } = {};
    for (const file of ['html', 'css', 'js'] as const) {
      const change = textChange(entries, `source.${file}`, left.source[file], right.source[file]);
      if (change !== null) source[file] = change;
    }
    const viewport =
      left.viewport === right.viewport
        ? null
        : textChange(entries, 'viewport', left.viewport, right.viewport);
    const checkBar = diffCheckBar(left.checkBar, right.checkBar, entries);
    return PrototypeRevisionDiff.parse({
      type: 'prototype',
      entries: finish(left, right, entries),
      ...(title === null ? {} : { title }),
      source,
      ...(viewport === null ? {} : { viewport }),
      checkBar,
    });
  }

  if (left.type === 'tasks' && right.type === 'tasks') {
    const rows = diffTaskRows(left.rows, right.rows, entries);
    return TasksRevisionDiff.parse({
      type: 'tasks',
      entries: finish(left, right, entries),
      ...(title === null ? {} : { title }),
      rows,
    });
  }

  // Unreachable: `left.type === right.type` narrows to one branch above. The throw
  // keeps the compiler honest if a fourth card type is ever added.
  throw new Error(`no diff rule for card type ${left.type}`);
}

/**
 * A guard, not a rule: if the payloads differ and no per-field rule named why (a new
 * field with no rule yet), the diff still says so rather than reporting "no change".
 */
function finish(
  left: CardContent,
  right: CardContent,
  entries: RevisionDiffEntry[],
): RevisionDiffEntry[] {
  if (entries.length === 0 && JSON.stringify(left) !== JSON.stringify(right)) {
    return [{ path: 'payload', kind: 'changed', before: json(left), after: json(right) }];
  }
  return entries;
}
