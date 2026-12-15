import { describe, expect, it } from 'vitest';
import {
  BriefRevisionDiff,
  CardContent,
  PrototypeRevisionDiff,
  RevisionComparison,
  RevisionDiff,
  TasksRevisionDiff,
  diffCardContent,
} from '../src/index.js';
import { OBJ_BRIEF, REV_2, revision1, revision3 } from './fixtures.js';

const brief = (overrides: Record<string, unknown> = {}): CardContent =>
  CardContent.parse({
    type: 'brief',
    title: 'Onboarding brief',
    bodyMarkdown: '# Onboarding',
    goals: [{ id: 'itm_0001', label: 'Three steps', done: false }],
    constraints: [{ id: 'itm_0002', label: 'Works at 390px', done: true }],
    openQuestions: [],
    ...overrides,
  });

const prototype = (overrides: Record<string, unknown> = {}): CardContent =>
  CardContent.parse({
    type: 'prototype',
    title: 'Onboarding mock',
    source: { html: '<main/>', css: 'body { margin: 0; }', js: 'void 0;' },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
    ],
    ...overrides,
  });

const tasks = (rows: unknown[]): CardContent =>
  CardContent.parse({ type: 'tasks', title: 'Onboarding tasks', rows });

const taskRow = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  title: `Row ${id}`,
  owner: null,
  status: 'todo',
  acceptanceCriteria: [],
  ...overrides,
});

describe('typed revision diff', () => {
  it('reports a toggled brief checklist item and nothing else', () => {
    const diff = diffCardContent(
      brief({ goals: [{ id: 'itm_0001', label: 'Three steps', done: false }] }),
      brief({ goals: [{ id: 'itm_0001', label: 'Three steps', done: true }] }),
    );
    if (diff.type !== 'brief') throw new Error('expected a brief diff');
    BriefRevisionDiff.parse(diff);
    expect(diff.goals.toggled).toEqual([
      { id: 'itm_0001', label: 'Three steps', before: false, after: true },
    ]);
    expect(diff.entries).toEqual([
      { path: 'goals[itm_0001].done', kind: 'changed', before: false, after: true },
    ]);
  });

  it('reports added and removed checklist items separately from toggles', () => {
    const diff = diffCardContent(
      brief({ openQuestions: [{ id: 'itm_0003', label: 'Do we need SSO?', done: false }] }),
      brief({ openQuestions: [{ id: 'itm_0004', label: 'Which locale first?', done: false }] }),
    );
    if (diff.type !== 'brief') throw new Error('expected a brief diff');
    expect(diff.openQuestions.added.map((item) => item.id)).toEqual(['itm_0004']);
    expect(diff.openQuestions.removed.map((item) => item.id)).toEqual(['itm_0003']);
    expect(diff.openQuestions.toggled).toEqual([]);
  });

  it('names which prototype source file changed, with both sides', () => {
    const diff = diffCardContent(
      prototype(),
      prototype({ source: { html: '<main/>', css: 'body { margin: 8px; }', js: 'void 0;' } }),
    );
    if (diff.type !== 'prototype') throw new Error('expected a prototype diff');
    PrototypeRevisionDiff.parse(diff);
    expect(diff.source).toEqual({
      css: { before: 'body { margin: 0; }', after: 'body { margin: 8px; }' },
    });
    expect(diff.entries.map((entry) => entry.path)).toEqual(['source.css']);
  });

  it('reports a viewport change and a redefined check separately', () => {
    const diff = diffCardContent(
      prototype(),
      prototype({
        viewport: 'mobile',
        checkBar: [
          { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 3 },
        ],
      }),
    );
    if (diff.type !== 'prototype') throw new Error('expected a prototype diff');
    expect(diff.viewport).toEqual({ before: 'desktop', after: 'mobile' });
    expect(diff.checkBar.changed).toHaveLength(1);
    expect(diff.checkBar.changed[0]?.before).toMatchObject({ maxErrors: 0 });
    expect(diff.checkBar.changed[0]?.after).toMatchObject({ maxErrors: 3 });
    expect(diff.checkBar.reordered).toBe(false);
  });

  it('reports a check bar reorder, because array order is execution order', () => {
    const first = {
      kind: 'console-error' as const,
      checkId: 'chk_0001' as const,
      label: 'No console errors',
      maxErrors: 0,
    };
    const second = {
      kind: 'overflow' as const,
      checkId: 'chk_0002' as const,
      label: 'No horizontal scroll',
      viewportWidth: 390,
      maxHorizontalOverflowPx: 0,
    };
    const diff = diffCardContent(
      prototype({ checkBar: [first, second] }),
      prototype({ checkBar: [second, first] }),
    );
    if (diff.type !== 'prototype') throw new Error('expected a prototype diff');
    expect(diff.checkBar.reordered).toBe(true);
    expect(diff.entries).toEqual([
      {
        path: 'checkBar',
        kind: 'changed',
        before: ['chk_0001', 'chk_0002'],
        after: ['chk_0002', 'chk_0001'],
      },
    ]);
  });

  it('reports tasks rows added, removed and changed field by field', () => {
    const diff = diffCardContent(
      tasks([taskRow('itm_0010'), taskRow('itm_0011')]),
      tasks([taskRow('itm_0010', { status: 'done', title: 'Renamed' }), taskRow('itm_0012')]),
    );
    if (diff.type !== 'tasks') throw new Error('expected a tasks diff');
    TasksRevisionDiff.parse(diff);
    expect(diff.rows.added.map((row) => row.id)).toEqual(['itm_0012']);
    expect(diff.rows.removed.map((row) => row.id)).toEqual(['itm_0011']);
    expect(diff.rows.changed).toEqual([
      {
        id: 'itm_0010',
        fields: [
          { field: 'title', before: 'Row itm_0010', after: 'Renamed' },
          { field: 'status', before: 'todo', after: 'done' },
        ],
      },
    ]);
    expect(diff.entries.map((entry) => entry.path)).toEqual([
      'rows[itm_0010].title',
      'rows[itm_0010].status',
      'rows[itm_0012]',
      'rows[itm_0011]',
    ]);
  });

  it('is empty only when the two payloads are equal', () => {
    const diff = diffCardContent(brief(), brief());
    expect(diff.entries).toEqual([]);
    const titleDiff = diffCardContent(brief(), brief({ title: 'Renamed' }));
    expect(titleDiff.entries).toEqual([
      { path: 'title', kind: 'changed', before: 'Onboarding brief', after: 'Renamed' },
    ]);
  });

  it('refuses to diff two payloads of different card types', () => {
    expect(() => diffCardContent(brief(), tasks([taskRow('itm_0010')]))).toThrow(
      'cannot diff a brief payload against a tasks payload',
    );
  });
});

describe('comparison with a diff', () => {
  it('parses a comparison that carries a typed diff', () => {
    const diff = diffCardContent(revision1.payload, revision3.payload);
    const comparison = RevisionComparison.parse({
      objectId: OBJ_BRIEF,
      left: revision1,
      right: revision3,
      diff,
    });
    expect(RevisionDiff.parse(comparison.diff).type).toBe('brief');
    expect(comparison.left.revisionId).not.toBe(comparison.right.revisionId);
  });

  it('still parses a comparison with no diff, so the field stays additive', () => {
    const comparison = RevisionComparison.parse({
      objectId: OBJ_BRIEF,
      left: revision1,
      right: revision3,
    });
    expect(comparison.diff).toBeUndefined();
    expect(REV_2).not.toBe(revision1.revisionId);
  });

  it('rejects a comparison whose diff is not a typed diff', () => {
    expect(
      RevisionComparison.safeParse({
        objectId: OBJ_BRIEF,
        left: revision1,
        right: revision3,
        diff: { type: 'brief', entries: 'not an array' },
      }).success,
    ).toBe(false);
  });
});
