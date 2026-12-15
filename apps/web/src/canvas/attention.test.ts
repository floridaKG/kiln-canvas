import { describe, expect, it } from 'vitest';
import {
  AttentionReport,
  BriefCard,
  CausalEdge,
  CheckId,
  EdgeId,
  ItemId,
  ObjectId,
  PinComment,
  PrototypeCard,
  Revision,
  RevisionId,
  RoomId,
  SharedRevisionPayload,
  SponsorId,
  TasksCard,
  evaluateStaleness,
  type BriefContent,
  type TasksContent,
} from '@kiln/protocol';
import { alexHuman, mayaHuman } from '../room/fixtures';
import {
  attentionRows,
  attentionSummary,
  canProposeFromPin,
  forwardRippleRequest,
  reverseRippleRequest,
  reverseRippleTargets,
  staleReason,
  staleReasonsByObject,
  visibleAttention,
} from './attention';

const ROOM = RoomId.parse('room_kiln01');
const BRIEF = ObjectId.parse('obj_brief09');
const PROTO = ObjectId.parse('obj_proto09');
const TASKS = ObjectId.parse('obj_tasks09');
const REV_BRIEF_1 = RevisionId.parse('rev_0901');
const REV_BRIEF_2 = RevisionId.parse('rev_0902');
const REV_PROTO_1 = RevisionId.parse('rev_0903');
const REV_TASKS_1 = RevisionId.parse('rev_0904');
const EDGE_DRIVES = EdgeId.parse('edg_0901');
const EDGE_REVISES = EdgeId.parse('edg_0902');
const ALEX = SponsorId.parse('spn_alex01');

const NOW = '2026-12-15T09:00:00.000Z';

const prototypeContent = {
  type: 'prototype' as const,
  title: 'Signup hero',
  source: { html: '<main></main>', css: '', js: '' },
  viewport: 'desktop' as const,
  checkBar: [
    {
      kind: 'console-error' as const,
      checkId: CheckId.parse('chk_0901'),
      label: 'No console errors',
      maxErrors: 0,
    },
  ],
};

const briefContent: BriefContent = {
  type: 'brief',
  title: 'Onboarding brief',
  bodyMarkdown: 'Ship a three-step signup.',
  goals: [],
  constraints: [],
  openQuestions: [],
};

const tasksContent: TasksContent = {
  type: 'tasks',
  title: 'Build plan',
  rows: [
    {
      id: ItemId.parse('itm_0901'),
      title: 'Build the responsive hero step',
      owner: null,
      status: 'todo',
      acceptanceCriteria: [],
    },
  ],
};

const cards = [
  BriefCard.parse({ ...briefContent, id: BRIEF, roomId: ROOM, ownerSponsorId: ALEX, x: 0, y: 0, width: 400, height: 300, zIndex: 1, createdAt: NOW, updatedAt: NOW }),
  PrototypeCard.parse({ ...prototypeContent, id: PROTO, roomId: ROOM, ownerSponsorId: ALEX, x: 500, y: 0, width: 580, height: 500, zIndex: 2, createdAt: NOW, updatedAt: NOW, lastCheckRunId: null }),
  TasksCard.parse({ ...tasksContent, id: TASKS, roomId: ROOM, ownerSponsorId: ALEX, x: 1100, y: 0, width: 400, height: 300, zIndex: 1, createdAt: NOW, updatedAt: NOW }),
];

const revisions = [
  Revision.parse({ revisionId: REV_BRIEF_1, objectId: BRIEF, parentRevisionId: null, seq: 1, author: alexHuman, payload: SharedRevisionPayload.parse(briefContent), createdAt: NOW }),
  Revision.parse({ revisionId: REV_BRIEF_2, objectId: BRIEF, parentRevisionId: REV_BRIEF_1, seq: 2, author: alexHuman, payload: SharedRevisionPayload.parse({ ...briefContent, title: 'Onboarding brief v2' }), createdAt: NOW }),
  Revision.parse({ revisionId: REV_PROTO_1, objectId: PROTO, parentRevisionId: null, seq: 1, author: mayaHuman, payload: SharedRevisionPayload.parse(prototypeContent), createdAt: NOW }),
  Revision.parse({ revisionId: REV_TASKS_1, objectId: TASKS, parentRevisionId: null, seq: 1, author: alexHuman, payload: SharedRevisionPayload.parse(tasksContent), createdAt: NOW }),
];

/** The brief drove the prototype at rev 1; the brief has since moved to rev 2. */
const edges = [
  CausalEdge.parse({ id: EDGE_DRIVES, roomId: ROOM, relation: 'drives', from: { kind: 'revision', objectId: BRIEF, revisionId: REV_BRIEF_1 }, to: { kind: 'object', objectId: PROTO }, createdAt: NOW }),
  CausalEdge.parse({ id: EDGE_REVISES, roomId: ROOM, relation: 'revises', from: { kind: 'revision', objectId: PROTO, revisionId: REV_PROTO_1 }, to: { kind: 'object', objectId: TASKS }, createdAt: NOW }),
];

const heads = new Map([
  [BRIEF, REV_BRIEF_2],
  [PROTO, REV_PROTO_1],
  [TASKS, REV_TASKS_1],
]);

const stale = evaluateStaleness(edges, heads, NOW);

function pinnedComment(revisionId: RevisionId): PinComment {
  return PinComment.parse({
    id: 'cmt_0901',
    roomId: ROOM,
    anchor: { x: 0.5, y: 0.4, objectId: PROTO, revisionId },
    author: mayaHuman,
    body: 'CTA sits below the fold at 390px.',
    parentCommentId: null,
    resolved: false,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

describe('stale derivation — an upstream edit marks the downstream card', () => {
  it('fails if a moved brief stops marking the prototype stale', () => {
    expect(stale).toHaveLength(1);
    expect(String(stale[0]?.objectId)).toBe(String(PROTO));
    expect(String(stale[0]?.sourceObjectId)).toBe(String(BRIEF));
    // The revision that caused it is the brief's *new* head, not the edge's base.
    expect(String(stale[0]?.staleSinceRevisionId)).toBe(String(REV_BRIEF_2));
  });

  it('fails if a brief edit that has not landed is treated as staleness', () => {
    const unmoved = evaluateStaleness(edges, new Map([[BRIEF, REV_BRIEF_1], [PROTO, REV_PROTO_1], [TASKS, REV_TASKS_1]]), NOW);
    expect(unmoved).toHaveLength(0);
  });

  it('names the source card and both revisions in the reason a human reads', () => {
    const record = stale[0];
    if (record === undefined) throw new Error('expected a staleness record');
    const reason = staleReason(record, edges, cards, revisions);
    expect(reason).toContain('brief "Onboarding brief"');
    expect(reason).toContain('moved to rev 2');
    expect(reason).toContain('reconciled at rev 1');
  });

  it('maps each stale card to its own reason, keyed by the dependent card', () => {
    const reasons = staleReasonsByObject(stale, edges, cards, revisions);
    expect([...reasons.keys()]).toEqual([String(PROTO)]);
    expect(reasons.get(String(PROTO))).toContain('moved to rev 2');
  });
});

describe('forward ripple request — the exact shape the route accepts', () => {
  it('names the upstream card and the revision that moved, and no content', () => {
    const record = stale[0];
    if (record === undefined) throw new Error('expected a staleness record');
    const request = forwardRippleRequest(record);
    expect(request).toEqual({ sourceObjectId: String(BRIEF), sourceRevisionId: String(REV_BRIEF_2) });
    // A caller that could name the dependent or the payload could claim the ripple.
    expect(Object.keys(request).sort()).toEqual(['sourceObjectId', 'sourceRevisionId']);
  });

  it('fails if the request names the edge base instead of the revision that moved', () => {
    const record = stale[0];
    if (record === undefined) throw new Error('expected a staleness record');
    expect(forwardRippleRequest(record).sourceRevisionId).not.toBe(String(REV_BRIEF_1));
  });
});

describe('reverse ripple — a pin comment proposes back to the brief and tasks', () => {
  it('sends only the comment id, so the targets stay the authority’s to derive', () => {
    expect(reverseRippleRequest(pinnedComment(REV_PROTO_1))).toEqual({ commentId: 'cmt_0901' });
  });

  it('lists the upstream brief and tasks the comment will be proposed to', () => {
    const targets = reverseRippleTargets(edges, String(PROTO), cards);
    // The brief drove the prototype, so the brief is what the pin teaches.
    expect(targets.map((card) => card.type)).toEqual(['brief']);
  });

  it('offers the affordance only when the pin is anchored to a revision', () => {
    expect(canProposeFromPin(pinnedComment(REV_PROTO_1))).toBe(true);
    const unanchored = PinComment.parse({
      id: 'cmt_0902',
      roomId: ROOM,
      anchor: { x: 0.5, y: 0.4, objectId: PROTO, revisionId: null },
      author: mayaHuman,
      body: 'loose note',
      parentCommentId: null,
      resolved: false,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(canProposeFromPin(unanchored)).toBe(false);
  });
});

describe('attention inbox — a superseded pin reads as stale, not as a live request', () => {
  const report = AttentionReport.parse({
    roomId: ROOM,
    sponsorId: ALEX,
    actor: alexHuman,
    entries: [
      {
        kind: 'review-awaiting-verdict',
        objectId: PROTO,
        revisionId: REV_PROTO_1,
        reviewId: 'rvw_0901',
        verdict: 'pending',
        requestedBy: mayaHuman,
        createdAt: NOW,
      },
      {
        kind: 'proposal-awaiting-human-decision',
        objectId: BRIEF,
        revisionId: REV_BRIEF_2,
        proposalId: 'prp_0901',
        origin: { kind: 'reverse-ripple', sourceObjectId: PROTO, sourceRevisionId: REV_PROTO_1, edgeId: EDGE_DRIVES, commentId: 'cmt_0901' },
        author: mayaHuman,
        createdAt: NOW,
      },
    ],
  });

  it('keeps the exact revision each entry was pinned to', () => {
    const rows = attentionRows(report.entries, cards, revisions, edges);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.revisionId)).toEqual([String(REV_PROTO_1), String(REV_BRIEF_2)]);
    expect(rows.map((row) => row.revisionSeq)).toEqual([1, 2]);
  });

  it('fails if an entry loses its revision binding when the tab has not seen it', () => {
    const unseen = AttentionReport.parse({
      ...report,
      entries: [{ ...report.entries[0], revisionId: 'rev_0999' }],
    });
    const rows = attentionRows(unseen.entries, cards, revisions, edges);
    // The binding survives an unknown revision: it is reported, not dropped.
    expect(rows[0]?.revisionId).toBe('rev_0999');
    expect(rows[0]?.revisionKnown).toBe(false);
    // An unseen revision is not evidence of supersession, so it is not claimed.
    expect(rows[0]?.superseded).toBe(false);
    // Nor is it shown as a live request the human can act on.
    expect(rows[0]?.unconfirmed).toBe(true);
    expect(rows[0]?.action.kind).toBe('focus');
  });

  it('reports a pin the head has moved past as superseded, with the head named', () => {
    // The prototype is now at rev 1 and the review was pinned to rev 1, so move the
    // prototype's head forward to make that review stale.
    const REV_PROTO_2 = RevisionId.parse('rev_0905');
    const moved = [
      ...revisions,
      Revision.parse({ revisionId: REV_PROTO_2, objectId: PROTO, parentRevisionId: REV_PROTO_1, seq: 2, author: mayaHuman, payload: SharedRevisionPayload.parse(prototypeContent), createdAt: NOW }),
    ];
    const rows = attentionRows(report.entries, cards, moved, edges);
    const review = rows[0];
    expect(review?.superseded).toBe(true);
    expect(review?.headRevisionId).toBe(String(REV_PROTO_2));
    expect(review?.headSeq).toBe(2);
    // A superseded entry cannot offer the live action; it offers the card instead.
    expect(review?.action.kind).toBe('focus');
    expect(attentionSummary(rows)).toContain('superseded');
  });

  it('offers the review’s live action while its pinned revision is still the head', () => {
    const rows = attentionRows(report.entries, cards, revisions, edges);
    expect(rows[0]?.superseded).toBe(false);
    expect(rows[0]?.action.kind).toBe('compare-pinned');
    expect(rows[1]?.action).toEqual({ kind: 'compare-proposal', label: 'Review proposal', proposalId: 'prp_0901' });
  });

  it('says plainly when nothing needs the sponsor', () => {
    expect(attentionRows([], cards, revisions, edges)).toHaveLength(0);
    expect(attentionSummary([])).toBe('nothing needs you');
  });
});

describe('the inbox is sponsor-scoped on the client too', () => {
  const report = AttentionReport.parse({ roomId: ROOM, sponsorId: ALEX, actor: alexHuman, entries: [] });

  it('fails if a second sponsor renders another sponsor’s report', () => {
    expect(visibleAttention(report, String(ALEX))).toEqual([]);
    // Maya holds the same report object (a shared cache, a stale tab) and sees nothing.
    expect(visibleAttention(report, 'spn_maya02')).toEqual([]);
  });

  it('renders the report for the sponsor it was issued to', () => {
    const withEntry = AttentionReport.parse({
      ...report,
      entries: [
        { kind: 'stale-card', objectId: PROTO, revisionId: REV_PROTO_1, edgeId: EDGE_DRIVES, sourceObjectId: BRIEF, staleSinceRevisionId: REV_BRIEF_2, detectedAt: NOW },
      ],
    });
    expect(visibleAttention(withEntry, String(ALEX))).toHaveLength(1);
    expect(visibleAttention(withEntry, 'spn_maya02')).toHaveLength(0);
    expect(visibleAttention(withEntry, null)).toHaveLength(0);
  });
});

describe('a stale proposal', () => {
  // L13d added this fourth entry kind. The inbox's switches are exhaustive over the
  // protocol union, so a future kind is a compile error rather than a silent
  // `undefined` reason at runtime — that is the enforcement, not a runtime fallback.
  // Parsed through the report schema so the entry is the shape the room really sends,
  // branded ids included, rather than a cast the compiler cannot check.
  const staleProposal = AttentionReport.parse({
    roomId: ROOM,
    sponsorId: ALEX,
    actor: alexHuman,
    entries: [
      {
        kind: 'stale-proposal',
        objectId: PROTO,
        revisionId: REV_PROTO_1,
        proposalId: 'prp_0909',
        baseRevisionId: REV_PROTO_1,
        headRevisionId: REV_PROTO_1,
        author: mayaHuman,
        origin: { kind: 'direct' },
        reason: 'the room moved under this proposal',
        detectedAt: NOW,
      },
    ],
  }).entries[0];

  it('keeps its revision binding, repeats the room\'s reason, and offers the comparison', () => {
    if (staleProposal === undefined) throw new Error('expected the report to carry the entry');
    const rows = attentionRows([staleProposal], cards, revisions, edges);
    const row = rows[0];
    if (row === undefined) throw new Error('expected a row for the stale proposal');
    // The binding survives: the entry is still pinned to the revision it was raised on.
    expect(row.revisionId).toBe(String(REV_PROTO_1));
    // The reason the room sent is what the human reads, not a re-worded summary.
    expect(row.reason).toBe('the room moved under this proposal');
    // Rebasing belongs to the author or card owner, so the inbox hands the human to
    // the comparison rather than offering an action this tab cannot complete.
    expect(row.action.kind).toBe('compare-proposal');
  });
});
