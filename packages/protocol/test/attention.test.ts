import { describe, expect, it } from 'vitest';
import {
  ATTENTION_ENTRY_ORDER,
  AttentionEntry,
  AttentionReport,
  RippleResponse,
} from '../src/index.js';
import {
  COMMENT_1,
  EDGE_1,
  NOW,
  OBJ_BRIEF,
  OBJ_PROTO,
  PROPOSAL_1,
  REVIEW_1,
  REV_2,
  REV_3,
  ROOM,
  SPN_ALEX,
  alexAgent,
  alexHuman,
  proposal,
} from './fixtures.js';

const staleEntry = {
  kind: 'stale-card' as const,
  objectId: OBJ_PROTO,
  revisionId: REV_2,
  edgeId: EDGE_1,
  sourceObjectId: OBJ_BRIEF,
  staleSinceRevisionId: REV_3,
  detectedAt: NOW,
};

const reviewEntry = {
  kind: 'review-awaiting-verdict' as const,
  objectId: OBJ_PROTO,
  revisionId: REV_2,
  reviewId: REVIEW_1,
  verdict: 'pending' as const,
  requestedBy: alexAgent,
  createdAt: NOW,
};

const proposalEntry = {
  kind: 'proposal-awaiting-human-decision' as const,
  objectId: OBJ_PROTO,
  revisionId: REV_2,
  proposalId: PROPOSAL_1,
  origin: proposal.origin,
  author: alexAgent,
  createdAt: NOW,
};

describe('attention entries', () => {
  it('parses one entry of each kind, every one naming its revision', () => {
    for (const entry of [staleEntry, reviewEntry, proposalEntry]) {
      const parsed = AttentionEntry.parse(entry);
      expect(parsed.revisionId).toMatch(/^rev_/);
    }
  });

  it('names the promotion kind as a human act', () => {
    expect(proposalEntry.kind).toContain('human');
    expect(ATTENTION_ENTRY_ORDER).toContain('proposal-awaiting-human-decision');
  });

  it('rejects an entry with no revision id', () => {
    const { revisionId: _dropped, ...withoutRevision } = staleEntry;
    expect(AttentionEntry.safeParse(withoutRevision).success).toBe(false);
  });

  it('rejects a kind outside the vocabulary and an extra field', () => {
    expect(
      AttentionEntry.safeParse({ ...staleEntry, kind: 'merge-awaiting-human-accept' }).success,
    ).toBe(false);
    expect(AttentionEntry.safeParse({ ...reviewEntry, verdict: 'approved' }).success).toBe(false);
    expect(AttentionEntry.safeParse({ ...staleEntry, note: 'extra' }).success).toBe(false);
  });
});

describe('attention report', () => {
  it('parses a sponsor-scoped report', () => {
    const report = AttentionReport.parse({
      roomId: ROOM,
      sponsorId: SPN_ALEX,
      actor: alexHuman,
      entries: [staleEntry, reviewEntry, proposalEntry],
    });
    expect(report.entries).toHaveLength(3);
    expect(report.actor.kind).toBe('human');
  });

  it('carries the acting agent, so an agent inbox is distinguishable from its human', () => {
    const report = AttentionReport.parse({
      roomId: ROOM,
      sponsorId: SPN_ALEX,
      actor: alexAgent,
      entries: [proposalEntry],
    });
    expect(report.actor.kind).toBe('agent');
  });

  it('rejects a report with no sponsor scope', () => {
    expect(
      AttentionReport.safeParse({ roomId: ROOM, actor: alexHuman, entries: [] }).success,
    ).toBe(false);
  });
});

describe('ripple response', () => {
  it('parses the proposals a ripple produced and the ids it wrote', () => {
    const parsed = RippleResponse.parse({
      proposals: [proposal],
      createdProposalIds: [PROPOSAL_1],
    });
    expect(parsed.proposals).toHaveLength(1);
    expect(parsed.createdProposalIds).toEqual([PROPOSAL_1]);
  });

  it('parses a repeat click that wrote nothing', () => {
    const parsed = RippleResponse.parse({ proposals: [proposal], createdProposalIds: [] });
    expect(parsed.createdProposalIds).toEqual([]);
  });

  it('rejects an id that is not a proposal id, and a field the shape does not have', () => {
    expect(
      RippleResponse.safeParse({ proposals: [proposal], createdProposalIds: [COMMENT_1] }).success,
    ).toBe(false);
    expect(
      RippleResponse.safeParse({ proposals: [proposal], createdProposalIds: [], created: true })
        .success,
    ).toBe(false);
  });
});
