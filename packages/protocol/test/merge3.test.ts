import { describe, expect, it } from 'vitest';
import { mergeCardContent, type CardContent, type ObjectId, type RevisionId } from '../src/index.js';

const base: CardContent = {
  type: 'brief',
  title: 'T',
  bodyMarkdown: 'b',
  goals: [{ id: 'itm_1' as never, label: 'A', done: false }],
  constraints: [],
  openQuestions: [],
};
const mk = (over: Record<string, unknown>): CardContent =>
  JSON.parse(JSON.stringify({ ...base, ...over })) as CardContent;
const ids = {
  objectId: 'obj_0000000000000001' as ObjectId,
  baseRevisionId: 'rev_0000000000000001' as RevisionId,
  headRevisionId: 'rev_0000000000000002' as RevisionId,
};

describe('three-way merge', () => {
  it('merges independent additions on both sides', () => {
    const r = mergeCardContent({ ...ids, base, proposal: mk({ goals: [...base.goals, { id: 'itm_2', label: 'P', done: false }] }), head: mk({ goals: [...base.goals, { id: 'itm_3', label: 'H', done: true }] }) });
    if ('conflict' in r) throw new Error(JSON.stringify(r.conflict.sections));
    expect((r.merged as { goals: { id: string }[] }).goals.map((g) => g.id).sort()).toEqual(['itm_1', 'itm_2', 'itm_3']);
  });
  it('keeps a toggle on one side and an addition on the other', () => {
    const r = mergeCardContent({ ...ids, base, proposal: mk({ goals: [...base.goals, { id: 'itm_2', label: 'P', done: false }] }), head: mk({ goals: [{ id: 'itm_1', label: 'A', done: true }] }) });
    if ('conflict' in r) throw new Error(JSON.stringify(r.conflict.sections));
    const goals = (r.merged as { goals: { id: string; done: boolean }[] }).goals;
    expect(goals.find((g) => g.id === 'itm_1')?.done).toBe(true);
    expect(goals.some((g) => g.id === 'itm_2')).toBe(true);
  });
  it('conflicts when both sides edit the same text field', () => {
    const r = mergeCardContent({ ...ids, base, proposal: mk({ bodyMarkdown: 'mine' }), head: mk({ bodyMarkdown: 'theirs' }) });
    if (!('conflict' in r)) throw new Error('expected a conflict');
    expect(r.conflict.sections).toEqual([{ path: 'bodyMarkdown', base: 'b', proposal: 'mine', head: 'theirs' }]);
  });
  it('accepts the same removal on both sides', () => {
    const r = mergeCardContent({ ...ids, base, proposal: mk({ goals: [] }), head: mk({ goals: [] }) });
    if ('conflict' in r) throw new Error(JSON.stringify(r.conflict.sections));
    expect((r.merged as { goals: unknown[] }).goals).toEqual([]);
  });
  it('conflicts when one side removes what the other edits', () => {
    const r = mergeCardContent({ ...ids, base, proposal: mk({ goals: [] }), head: mk({ goals: [{ id: 'itm_1', label: 'A renamed', done: true }] }) });
    if (!('conflict' in r)) throw new Error('expected a conflict');
    expect(r.conflict.sections[0]?.path).toBe('goals[itm_1]');
  });
});
