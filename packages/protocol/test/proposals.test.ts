import { describe, expect, it } from 'vitest';
import { Proposal, ProposalDraft } from '../src/index.js';
import {
  COMMENT_1,
  EDGE_1,
  OBJ_PROTO,
  REV_2,
  alexAgent,
  proposal,
  prototypeContent,
} from './fixtures.js';

describe('proposals', () => {
  it('parses a forward-ripple proposal', () => {
    const parsed = Proposal.parse(proposal);
    expect(parsed.origin.kind).toBe('forward-ripple');
    expect(parsed.status).toBe('open');
  });

  it('parses a reverse-ripple proposal carrying a pin comment', () => {
    const parsed = Proposal.parse({
      ...proposal,
      origin: {
        kind: 'reverse-ripple',
        sourceObjectId: OBJ_PROTO,
        sourceRevisionId: REV_2,
        edgeId: EDGE_1,
        commentId: COMMENT_1,
      },
    });
    expect(parsed.origin.kind).toBe('reverse-ripple');
  });

  it('rejects a proposal draft that claims its own author', () => {
    expect(
      ProposalDraft.safeParse({
        objectId: OBJ_PROTO,
        baseRevisionId: REV_2,
        payload: prototypeContent,
        author: alexAgent,
      }).success,
    ).toBe(false);
  });

  it('rejects an unknown proposal origin', () => {
    expect(
      Proposal.safeParse({ ...proposal, origin: { kind: 'sideways-ripple' } }).success,
    ).toBe(false);
  });
});
