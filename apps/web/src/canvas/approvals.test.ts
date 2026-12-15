import { describe, expect, it } from 'vitest';
import {
  acceptanceOutcome,
  acceptedLine,
  approvalBucket,
  approvalGroups,
  approvalSummary,
  checksLabel,
  parseAcceptApprovals,
  parseApprovalQueue,
  readyProposalIds,
  refusalLines,
  type ApprovalEntry,
} from './approvals';

/**
 * Every fixture below is a plain JSON value, built the way the room writes it, and
 * reaches the module through its own parser. Nothing is cast into an `ApprovalEntry`,
 * so a field the parser stops accepting breaks these tests instead of sliding past.
 */

const NOW = '2026-12-16T09:00:00.000Z';

const ROOM = 'room_kl01';
const BRIEF = 'obj_brief01';
const PROTO = 'obj_proto01';
const REV_BRIEF_1 = 'rev_0101';
const REV_PROTO_1 = 'rev_0102';
const REV_LANDED = 'rev_0103';
const ALEX = 'spn_alex01';
const MAYA = 'spn_maya02';

const briefContent = {
  type: 'brief',
  title: 'Onboarding brief',
  bodyMarkdown: 'Ship a three-step signup.',
  goals: [],
  constraints: [],
  openQuestions: [],
};

const prototypeContent = {
  type: 'prototype',
  title: 'Signup hero',
  source: { html: '<main></main>', css: '', js: '' },
  viewport: 'desktop',
  checkBar: [
    { kind: 'console-error', checkId: 'chk_0101', label: 'No console errors', maxErrors: 0 },
  ],
};

const briefCard = {
  ...briefContent,
  id: BRIEF,
  roomId: ROOM,
  ownerSponsorId: ALEX,
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  zIndex: 1,
  createdAt: NOW,
  updatedAt: NOW,
};

const prototypeCard = {
  ...prototypeContent,
  id: PROTO,
  roomId: ROOM,
  ownerSponsorId: ALEX,
  x: 500,
  y: 0,
  width: 580,
  height: 500,
  zIndex: 2,
  createdAt: NOW,
  updatedAt: NOW,
  lastCheckRunId: null,
};

function proposalRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'prp_0101',
    roomId: ROOM,
    objectId: PROTO,
    baseRevisionId: REV_PROTO_1,
    payload: prototypeContent,
    author: { kind: 'human', sponsorId: MAYA },
    origin: { kind: 'direct' },
    status: 'open',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function entryRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    proposal: proposalRaw(),
    card: prototypeCard,
    checks: { status: 'passing', passed: 1, total: 1 },
    baseIsHead: true,
    stale: false,
    ready: true,
    reason: 'every check passes',
    ...overrides,
  };
}

function queueRaw(entries: unknown[]): unknown {
  return { roomId: ROOM, entries };
}

const landedRevision = {
  revisionId: REV_LANDED,
  objectId: PROTO,
  parentRevisionId: REV_PROTO_1,
  seq: 2,
  author: { kind: 'human', sponsorId: ALEX },
  payload: prototypeContent,
  createdAt: NOW,
};

const approvalDecision = {
  id: 'dec_0101',
  objectId: PROTO,
  revisionId: REV_LANDED,
  baseRevisionId: REV_PROTO_1,
  kind: 'approve',
  decidedBy: { kind: 'human', sponsorId: ALEX },
  rationale: 'accepted from the approval queue: prp_0101',
  createdAt: NOW,
};

describe('parseApprovalQueue — the queue is validated, never assumed', () => {
  it('accepts a payload shaped the way the room sends it', () => {
    const queue = parseApprovalQueue(
      queueRaw([entryRaw(), entryRaw({ proposal: proposalRaw({ id: 'prp_0102', objectId: BRIEF, baseRevisionId: REV_BRIEF_1 }), card: briefCard, checks: { status: 'none' } })]),
    );
    expect(queue.roomId).toBe(ROOM);
    expect(queue.entries).toHaveLength(2);
    expect(queue.entries[0]?.proposal.id).toBe('prp_0101');
    expect(queue.entries[0]?.card.type).toBe('prototype');
    expect(queue.entries[1]?.checks).toEqual({ status: 'none' });
    // The room's own sentence survives the parse untouched.
    expect(queue.entries[0]?.reason).toBe('every check passes');
  });

  it('rejects a payload with no roomId', () => {
    expect(() => parseApprovalQueue({ entries: [] })).toThrow();
  });

  it('rejects a non-array entries field', () => {
    expect(() => parseApprovalQueue({ roomId: ROOM, entries: 'prp_0101' })).toThrow();
  });

  it('refuses an unrecognised checks status instead of guessing one', () => {
    expect(() => parseApprovalQueue(queueRaw([entryRaw({ checks: { status: 'flaky', passed: 1, total: 1 } })]))).toThrow(
      /unknown approval check status/,
    );
  });

  it('refuses a ready flag that is not a boolean', () => {
    expect(() => parseApprovalQueue(queueRaw([entryRaw({ ready: 'yes' })]))).toThrow(/ready/);
  });
});

describe('readyProposalIds — only what the room can actually accept', () => {
  const queue = parseApprovalQueue(
    queueRaw([
      entryRaw({ proposal: proposalRaw({ id: 'prp_0101' }) }),
      entryRaw({
        proposal: proposalRaw({ id: 'prp_0102' }),
        checks: { status: 'failing', passed: 0, total: 1, failing: ['No console errors: failed'] },
        ready: false,
        reason: 'its checks are failing',
      }),
      entryRaw({ proposal: proposalRaw({ id: 'prp_0103' }), checks: { status: 'none' }, ready: false }),
      entryRaw({ proposal: proposalRaw({ id: 'prp_0104' }) }),
    ]),
  );

  it('returns the ready ids in the order the server sent them', () => {
    expect(readyProposalIds(queue)).toEqual(['prp_0101', 'prp_0104']);
  });

  it('never returns a failing or unchecked entry, whatever its ready flag says', () => {
    const lying = parseApprovalQueue(
      queueRaw([
        entryRaw({ proposal: proposalRaw({ id: 'prp_0105' }), checks: { status: 'none' }, ready: true }),
        entryRaw({
          proposal: proposalRaw({ id: 'prp_0106' }),
          checks: { status: 'failing', passed: 0, total: 1, failing: ['No console errors: failed'] },
          ready: true,
        }),
      ]),
    );
    expect(readyProposalIds(lying)).toEqual([]);
  });

  it('never returns a stale entry even when a server bug marks it ready', () => {
    const buggy = parseApprovalQueue(
      queueRaw([
        entryRaw({
          proposal: proposalRaw({ id: 'prp_0107' }),
          baseIsHead: false,
          stale: true,
          ready: true,
          reason: 'the card moved past the revision this proposal was drafted on',
        }),
      ]),
    );
    expect(readyProposalIds(buggy)).toEqual([]);
  });
});

describe('approvalGroups — staleness outranks a failing check, and order is the server’s', () => {
  const queue = parseApprovalQueue(
    queueRaw([
      entryRaw({ proposal: proposalRaw({ id: 'prp_0201' }), checks: { status: 'none' }, ready: false }),
      entryRaw({ proposal: proposalRaw({ id: 'prp_0202' }) }),
      entryRaw({
        proposal: proposalRaw({ id: 'prp_0203' }),
        checks: { status: 'failing', passed: 0, total: 1, failing: ['No console errors: failed'] },
        ready: false,
      }),
      entryRaw({ proposal: proposalRaw({ id: 'prp_0204' }), baseIsHead: false, stale: true, ready: false }),
      entryRaw({ proposal: proposalRaw({ id: 'prp_0205' }) }),
      entryRaw({
        proposal: proposalRaw({ id: 'prp_0206' }),
        checks: { status: 'failing', passed: 0, total: 1, failing: ['No console errors: failed'] },
        ready: false,
      }),
    ]),
  );
  const ids = (entries: readonly ApprovalEntry[]): string[] => entries.map((entry) => String(entry.proposal.id));

  it('buckets each entry by stale, then failing, then none, then passing', () => {
    const groups = approvalGroups(queue);
    expect(ids(groups.stale)).toEqual(['prp_0204']);
    expect(ids(groups.failing)).toEqual(['prp_0203', 'prp_0206']);
    expect(ids(groups.unchecked)).toEqual(['prp_0201']);
    expect(ids(groups.ready)).toEqual(['prp_0202', 'prp_0205']);
  });

  it('buckets a stale entry as stale even when its checks are failing', () => {
    const stale = parseApprovalQueue(
      queueRaw([
        entryRaw({
          baseIsHead: false,
          stale: true,
          ready: false,
          checks: { status: 'failing', passed: 0, total: 1, failing: ['No console errors: failed'] },
        }),
      ]),
    );
    const entry = stale.entries[0];
    if (entry === undefined) throw new Error('expected one entry');
    expect(approvalBucket(entry)).toBe('stale');
  });

  it('buckets a passing entry as ready only when it is not stale', () => {
    const entries = parseApprovalQueue(
      queueRaw([
        entryRaw(),
        entryRaw({ proposal: proposalRaw({ id: 'prp_0207' }), baseIsHead: false, stale: true, ready: false }),
      ]),
    ).entries;
    expect(entries.map((entry) => approvalBucket(entry))).toEqual(['ready', 'stale']);
  });

  it('loses no entry when the queue is split', () => {
    const groups = approvalGroups(queue);
    const total = groups.ready.length + groups.unchecked.length + groups.failing.length + groups.stale.length;
    expect(total).toBe(queue.entries.length);
  });
});

describe('the queue speaks honestly about what a human can clear now', () => {
  it('names both the backlog and the acceptable part of it', () => {
    const queue = parseApprovalQueue(
      queueRaw([
        entryRaw({ proposal: proposalRaw({ id: 'prp_0301' }) }),
        entryRaw({ proposal: proposalRaw({ id: 'prp_0302' }) }),
        entryRaw({
          proposal: proposalRaw({ id: 'prp_0303' }),
          checks: { status: 'failing', passed: 0, total: 1, failing: ['No console errors: failed'] },
          ready: false,
        }),
      ]),
    );
    expect(approvalSummary(queue)).toBe('3 proposals waiting · 2 ready to accept');
  });

  it('says so when nothing is ready, rather than implying a bulk accept is available', () => {
    const queue = parseApprovalQueue(
      queueRaw([entryRaw({ proposal: proposalRaw({ id: 'prp_0304' }), checks: { status: 'none' }, ready: false })]),
    );
    expect(approvalSummary(queue)).toBe('1 proposal waiting · nothing ready to accept');
  });

  it('says plainly when the queue is empty', () => {
    expect(approvalSummary(parseApprovalQueue(queueRaw([])))).toBe('Nothing is waiting for your decision');
  });

  it('does not count a stale entry a bug marked ready', () => {
    const queue = parseApprovalQueue(
      queueRaw([entryRaw({ proposal: proposalRaw({ id: 'prp_0305' }), baseIsHead: false, stale: true, ready: true })]),
    );
    expect(approvalSummary(queue)).toBe('1 proposal waiting · nothing ready to accept');
  });

  it('reads the check counts the room measured', () => {
    expect(checksLabel({ status: 'passing', passed: 3, total: 3 })).toBe('3/3 checks pass');
    expect(checksLabel({ status: 'failing', passed: 1, total: 3, failing: ['a: failed', 'b: failed'] })).toBe('1/3 checks pass');
    expect(checksLabel({ status: 'none' })).toBe('no checks to run');
  });
});

describe('a batch accept reports both halves', () => {
  const mixed = parseAcceptApprovals({
    roomId: ROOM,
    accepted: [{ proposalId: 'prp_0401', revision: landedRevision, decision: approvalDecision }],
    refused: [
      {
        proposalId: 'prp_0402',
        code: 'stale-base',
        reason: `it was drafted on ${REV_PROTO_1} and the head is now ${REV_LANDED}`,
      },
      {
        proposalId: 'prp_0403',
        code: 'checks-failing',
        reason: 'checks failing: No console errors: failed',
      },
    ],
  });

  it('counts a mixed response and names both numbers', () => {
    const outcome = acceptanceOutcome(mixed);
    expect(outcome.acceptedCount).toBe(1);
    expect(outcome.refusedCount).toBe(2);
    expect(outcome.message).toContain('1');
    expect(outcome.message).toContain('2');
    expect(outcome.message).toBe('1 accepted · 2 refused');
  });

  it('keeps the server’s refusal reason unchanged', () => {
    expect(refusalLines(mixed)).toEqual([
      `prp_0402: it was drafted on ${REV_PROTO_1} and the head is now ${REV_LANDED}`,
      'prp_0403: checks failing: No console errors: failed',
    ]);
  });

  it('names how many landed, and says so plainly when none did', () => {
    expect(acceptedLine(mixed)).toBe('1 proposal accepted');
    const allRefused = parseAcceptApprovals({ roomId: ROOM, accepted: [], refused: mixed.refused });
    expect(acceptedLine(allRefused)).toBe('no proposals were accepted');
    expect(acceptanceOutcome(allRefused).message).toBe('0 accepted · 2 refused');
    expect(refusalLines(allRefused)).toHaveLength(2);
  });

  it('rejects a response whose accepted entry lost its revision', () => {
    expect(() =>
      parseAcceptApprovals({
        roomId: ROOM,
        accepted: [{ proposalId: 'prp_0401', decision: approvalDecision }],
        refused: [],
      }),
    ).toThrow();
  });

  it('rejects a refused entry with no reason, because a bare code explains nothing', () => {
    expect(() =>
      parseAcceptApprovals({
        roomId: ROOM,
        accepted: [],
        refused: [{ proposalId: 'prp_0402', code: 'stale-base' }],
      }),
    ).toThrow(/reason/);
  });
});
