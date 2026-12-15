import { describe, expect, it } from 'vitest';
import { CausalEdge, evaluateStaleness } from '../src/index.js';
import { LATER, OBJ_BRIEF, OBJ_PROTO, REV_1, REV_3, driveEdge } from './fixtures.js';

describe('typed causal edges', () => {
  it('parses a drives edge from a brief revision to a prototype', () => {
    const parsed = CausalEdge.parse(driveEdge);
    expect(parsed.relation).toBe('drives');
    if (parsed.from.kind === 'revision') expect(parsed.from.revisionId).toBe(REV_1);
  });

  it('rejects an unknown edge relation', () => {
    expect(CausalEdge.safeParse({ ...driveEdge, relation: 'inspires' }).success).toBe(false);
  });

  it('rejects a self edge', () => {
    expect(
      CausalEdge.safeParse({
        ...driveEdge,
        to: { kind: 'revision', objectId: OBJ_BRIEF, revisionId: REV_1 },
      }).success,
    ).toBe(false);
  });

  it('marks the dependent card stale once the source revision is superseded', () => {
    const stale = evaluateStaleness([driveEdge], new Map([[OBJ_BRIEF, REV_3]]), LATER);
    expect(stale).toHaveLength(1);
    expect(stale[0]?.objectId).toBe(OBJ_PROTO);
    expect(stale[0]?.staleSinceRevisionId).toBe(REV_3);
  });

  it('leaves the dependent card fresh while the source revision is still the head', () => {
    expect(evaluateStaleness([driveEdge], new Map([[OBJ_BRIEF, REV_1]]), LATER)).toEqual([]);
  });
});
