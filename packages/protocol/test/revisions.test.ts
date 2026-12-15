import { describe, expect, it } from 'vitest';
import { Branch, type RevisionChainResult, Revision, validateRevisionChain } from '../src/index.js';
import {
  BRANCH_1,
  NOW,
  OBJ_PROTO,
  ROOM,
  REV_1,
  REV_2,
  REV_4,
  alexAgent,
  makeRevision,
  revision1,
  revision2,
  revision3,
} from './fixtures.js';

function codes(result: RevisionChainResult): string[] {
  return result.ok ? [] : result.errors.map((error) => error.code);
}

describe('revisions', () => {
  it('parses a landed revision and freezes it', () => {
    const parsed = Revision.parse(revision2);
    expect(parsed.seq).toBe(2);
    expect(parsed.parentRevisionId).toBe(REV_1);
    expect(Object.isFrozen(parsed)).toBe(true);
  });

  it('rejects a landed revision carrying a rewrite field', () => {
    expect(Revision.safeParse({ ...revision1, mutatedAt: NOW }).success).toBe(false);
    expect(
      Revision.safeParse({
        ...revision2,
        payload: { ...revision2.payload, privateNotes: 'internal' },
      }).success,
    ).toBe(false);
  });

  it('rejects a landed revision without a server-assigned sequence', () => {
    const { seq: _seq, ...withoutSeq } = revision1;
    expect(Revision.safeParse(withoutSeq).success).toBe(false);
  });

  it('parses a branch that forks a prototype revision', () => {
    const branch = Branch.parse({
      id: BRANCH_1,
      roomId: ROOM,
      objectId: OBJ_PROTO,
      name: 'race-a',
      parentRevisionId: REV_1,
      headRevisionId: revision3.revisionId,
      createdBy: alexAgent,
      createdAt: NOW,
    });
    expect(branch.headRevisionId).toBe(revision3.revisionId);
  });

  it('accepts a contiguous chain and returns its head', () => {
    const result = validateRevisionChain([revision3, revision1, revision2]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.head?.revisionId).toBe('rev_0003');
  });

  it('rejects a chain with a missing parent', () => {
    const result = validateRevisionChain([revision1, revision3]);
    expect(result.ok).toBe(false);
    expect(codes(result)).toContain('missing-parent');
  });

  it('rejects a chain with a sequence gap', () => {
    const jumped = makeRevision({ revisionId: REV_4, seq: 3, parentRevisionId: REV_1 });
    const result = validateRevisionChain([revision1, jumped]);
    expect(result.ok).toBe(false);
    expect(codes(result)).toContain('sequence-gap');
    expect(codes(result)).toContain('parent-sequence-mismatch');
  });

  it('rejects a chain mixing revisions from two cards', () => {
    const otherCard = makeRevision({
      revisionId: REV_2,
      seq: 2,
      parentRevisionId: REV_1,
      objectId: OBJ_PROTO,
    });
    const result = validateRevisionChain([revision1, otherCard]);
    expect(result.ok).toBe(false);
    expect(codes(result)).toContain('mixed-objects');
  });
});
