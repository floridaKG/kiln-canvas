import { describe, expect, it } from 'vitest';
import { Decision, RevisionComparison } from '../src/index.js';
import {
  OBJ_BRIEF,
  OBJ_PROTO,
  REV_2,
  alexAgent,
  comparison,
  decision,
  revision1,
  revision3,
} from './fixtures.js';

describe('decisions', () => {
  it('parses a human decision that names the base revision it approved', () => {
    const parsed = Decision.parse(decision);
    expect(parsed.decidedBy.kind).toBe('human');
    expect(parsed.baseRevisionId).toBe(REV_2);
  });

  it('rejects an agent-signed decision', () => {
    expect(Decision.safeParse({ ...decision, decidedBy: alexAgent }).success).toBe(false);
  });

  it('rejects a decision that does not name its base revision', () => {
    expect(Decision.safeParse({ ...decision, baseRevisionId: undefined }).success).toBe(false);
  });

  it('parses a same-card comparison and rejects a cross-card one', () => {
    expect(RevisionComparison.parse(comparison).right.revisionId).toBe(revision3.revisionId);
    expect(
      RevisionComparison.safeParse({ objectId: OBJ_PROTO, left: revision1, right: revision3 }).success,
    ).toBe(false);
    expect(OBJ_BRIEF).toBe(comparison.objectId);
  });
});
