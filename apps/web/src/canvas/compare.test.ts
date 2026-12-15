import { describe, expect, it } from 'vitest';
import {
  AgentSessionId,
  diffCardContent,
  HumanActor,
  ItemId,
  ObjectId,
  Proposal,
  ProposalId,
  Revision,
  RevisionId,
  RoomId,
  ScopedToken,
  SharedRevisionPayload,
  SponsorId,
  TokenId,
  type BriefContent,
  type CompareResult,
  type ProposalComparison,
  type RevisionComparison,
  type StaleBaseConflict,
} from '@kiln/protocol';
import { alexAgent, alexHuman, alexSponsor, FIXTURE_NOW, mayaHuman } from '../room/fixtures';
import { RoomApiError } from '../room/roomApi';
import type { SessionInfo } from '../room/reducer';
import { promotionGate } from './promotion';
import {
  boardCompareBlocker,
  boardComparePair,
  compareView,
  decideWithRecompare,
  decisionControls,
  decisionRequestFor,
  historyComparePair,
  revisionsOf,
} from './compare';

const ROOM = RoomId.parse('room_kiln01');
const OBJ = ObjectId.parse('obj_brief09');
const REV_1 = RevisionId.parse('rev_0101');
const REV_2 = RevisionId.parse('rev_0102');
const REV_3 = RevisionId.parse('rev_0103');
const PRP = ProposalId.parse('prp_0101');

const baseBrief: BriefContent = {
  type: 'brief',
  title: 'Onboarding brief',
  bodyMarkdown: 'Ship a three-step signup.',
  goals: [{ id: ItemId.parse('itm_goal1'), label: 'Cut signup to three steps', done: false }],
  constraints: [{ id: ItemId.parse('itm_cons1'), label: 'Holds up at 390px', done: true }],
  openQuestions: [{ id: ItemId.parse('itm_ques1'), label: 'Do we need SSO?', done: false }],
};

/** Only the title and one goal moved; body, constraints and open questions did not. */
const movedBrief: BriefContent = {
  ...baseBrief,
  title: 'Onboarding brief v2',
  goals: [{ id: ItemId.parse('itm_goal1'), label: 'Cut signup to three steps', done: true }],
};

function revisionOf(
  revisionId: RevisionId,
  seq: number,
  content: BriefContent,
  parent: RevisionId | null,
): Revision {
  return Revision.parse({
    revisionId,
    objectId: OBJ,
    parentRevisionId: parent,
    seq,
    author: seq === 1 ? alexHuman : mayaHuman,
    payload: SharedRevisionPayload.parse(content),
    createdAt: FIXTURE_NOW,
  });
}

const rev1 = revisionOf(REV_1, 1, baseBrief, null);
const rev2 = revisionOf(REV_2, 2, movedBrief, REV_1);
const rev3 = revisionOf(REV_3, 3, { ...movedBrief, bodyMarkdown: 'Ship a two-step signup.' }, REV_2);

/** The comparison the authority answers for rev1 -> rev2. */
function revisionComparison(left: Revision, right: Revision): RevisionComparison {
  return {
    objectId: OBJ,
    left,
    right,
    diff: diffCardContent(left.payload, right.payload),
  };
}

function proposalComparison(): ProposalComparison {
  const proposal = Proposal.parse({
    id: PRP,
    roomId: ROOM,
    objectId: OBJ,
    baseRevisionId: REV_2,
    payload: SharedRevisionPayload.parse({
      ...movedBrief,
      title: 'Onboarding brief v3',
      openQuestions: [{ id: ItemId.parse('itm_ques1'), label: 'Do we need SSO at launch?', done: false }],
    }),
    author: { ...alexAgent, agentSessionId: AgentSessionId.parse('ags_alex01') },
    origin: { kind: 'direct' },
    status: 'open',
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
  });
  const proposed = proposal.payload;
  return {
    objectId: OBJ,
    baseRevision: rev2,
    proposal,
    diff: diffCardContent(rev2.payload, proposed),
  };
}

function humanSession(scopes: ScopedToken['scopes']): SessionInfo {
  return {
    actor: alexHuman,
    sponsor: alexSponsor,
    token: ScopedToken.parse({
      tokenId: TokenId.parse('tok_human9'),
      sponsorId: SponsorId.parse('spn_alex01'),
      roomId: ROOM,
      scopes,
      issuedAt: FIXTURE_NOW,
      expiresAt: '2026-12-15T20:00:00.000Z',
    }),
  };
}

const conflict: StaleBaseConflict = {
  type: 'conflict',
  status: 409,
  code: 'stale-base-revision',
  objectId: OBJ,
  baseRevisionId: REV_2,
  currentRevisionId: REV_3,
  message: `base revision ${REV_2} is superseded by ${REV_3}`,
};

describe('compareView — the server owns the diff', () => {
  it('collapses an unchanged section and opens a changed one', () => {
    const view = compareView(revisionComparison(rev1, rev2));
    const byId = new Map(view.sections.map((section) => [section.id, section]));

    expect(byId.get('title')?.changed).toBe(true);
    expect(byId.get('goals')?.changed).toBe(true);
    // Neither field moved, so neither section may read as changed.
    expect(byId.get('bodyMarkdown')?.changed).toBe(false);
    expect(byId.get('constraints')?.changed).toBe(false);
    expect(byId.get('openQuestions')?.changed).toBe(false);
    expect(view.changedCount).toBe(2);
  });

  it('renders the toggle the server named, not a comparison of its own', () => {
    const view = compareView(revisionComparison(rev1, rev2));
    const goals = view.sections.find((section) => section.id === 'goals');
    expect(goals?.lines).toEqual([
      { kind: 'changed', label: 'Cut signup to three steps', before: '☐', after: '☑' },
    ]);
  });

  it('fails if the modal derives a diff from two payloads the server sent without one', () => {
    // The payloads differ in title, goals and body. With no typed diff the view must
    // show no sections at all: anything it computed itself would be a client diff.
    const withoutDiff: RevisionComparison = { objectId: OBJ, left: rev1, right: rev2 };
    const view = compareView(withoutDiff);
    expect(view.sections).toEqual([]);
    expect(view.changedCount).toBe(0);
    // The card type is still named, from the payload the comparison carries.
    expect(view.type).toBe('brief');
  });

  it('presents a proposal as not landed, never as accepted', () => {
    const view = compareView(proposalComparison());
    expect(view.proposalId).toBe(PRP);
    expect(view.right.kind).toBe('proposal');
    expect(view.right.seq).toBeNull();
    expect(view.right.status).toBe('open');
    expect(view.right.revisionId).toBe(REV_2);
    expect(view.left.kind).toBe('revision');
    expect(view.left.seq).toBe(2);
    expect(view.sections.find((section) => section.id === 'title')?.changed).toBe(true);
  });
});

describe('decision controls — Accept is a human act', () => {
  it('offers Accept and Decline to a human holding the approve scope', () => {
    const gate = promotionGate(humanSession(['room:read', 'revision:approve', 'revision:decline']), 'approve');
    expect(decisionControls(gate)).toEqual({ kind: 'actions' });
  });

  it('fails if an agent actor can reach Accept, even holding every scope', () => {
    const agentSession: SessionInfo = {
      actor: { ...alexAgent, agentSessionId: AgentSessionId.parse('ags_alex01') },
      sponsor: alexSponsor,
      token: ScopedToken.parse({
        tokenId: TokenId.parse('tok_agent9'),
        sponsorId: SponsorId.parse('spn_alex01'),
        roomId: ROOM,
        scopes: ['room:read', 'object:read', 'revision:propose', 'revision:approve', 'revision:decline'],
        issuedAt: FIXTURE_NOW,
        expiresAt: '2026-12-15T20:00:00.000Z',
      }),
    };
    const controls = decisionControls(promotionGate(agentSession, 'approve'));
    expect(controls.kind).toBe('reason');
    if (controls.kind !== 'reason') throw new Error('unreachable');
    expect(controls.reason).toBe('human-only');
    expect(controls.message).toContain('Only a human');
  });

  it('names the missing scope rather than pretending the button is disabled', () => {
    const controls = decisionControls(promotionGate(humanSession(['room:read']), 'approve'));
    if (controls.kind !== 'reason') throw new Error('expected a reason');
    expect(controls.reason).toBe('missing-scope');
    expect(controls.message).toContain('revision:approve');
  });
});

describe('decisionRequestFor — what the server is asked', () => {
  it('approves the right-hand revision against the one on the left', () => {
    expect(decisionRequestFor(revisionComparison(rev2, rev3), 'approve', 'green')).toEqual({
      objectId: OBJ,
      revisionId: REV_3,
      baseRevisionId: REV_3,
      kind: 'approve',
      rationale: 'green',
    });
  });

  it('names the proposal so the server can close it, never a revision that landed', () => {
    const request = decisionRequestFor(proposalComparison(), 'decline', 'drops the framing');
    expect(request.proposalId).toBe(PRP);
    expect(request.revisionId).toBe(REV_2);
    expect(request.kind).toBe('decline');
  });
});

describe('decideWithRecompare — a 409 shows the stale sides instead of retrying', () => {
  it('fails if a stale decision retries, and re-reads the comparison exactly once', async () => {
    const current = revisionComparison(rev1, rev2);
    const moved = revisionComparison(rev2, rev3);
    const attempts: string[] = [];
    let reloads = 0;

    const outcome = await decideWithRecompare({
      result: current,
      kind: 'approve',
      rationale: 'looks right',
      record: async (request) => {
        attempts.push(request.revisionId);
        throw new RoomApiError(409, 'stale-base-revision', conflict.message, conflict);
      },
      reload: async () => {
        reloads += 1;
        return moved;
      },
    });

    // One attempt, one refetch: the same base is never sent twice.
    expect(attempts).toEqual([REV_2]);
    expect(reloads).toBe(1);
    expect(outcome.kind).toBe('stale');
    if (outcome.kind !== 'stale') throw new Error('unreachable');
    expect(outcome.sides).toEqual({ baseRevisionId: REV_2, currentRevisionId: REV_3 });
    expect(outcome.conflict.message).toContain('superseded');
    // The view now on screen is the refetched one, whose sides are rev2 -> rev3.
    expect(compareView(outcome.result).left.revisionId).toBe(REV_2);
    expect(compareView(outcome.result).right.revisionId).toBe(REV_3);
  });

  it('records once and does not refetch when the decision lands', async () => {
    let reloads = 0;
    let records = 0;
    const outcome = await decideWithRecompare({
      result: revisionComparison(rev1, rev2),
      kind: 'decline',
      rationale: 'not yet',
      record: async () => {
        records += 1;
      },
      reload: async () => {
        reloads += 1;
        return revisionComparison(rev1, rev2);
      },
    });
    expect(records).toBe(1);
    expect(reloads).toBe(0);
    expect(outcome.kind).toBe('decided');
    expect(outcome.request.kind).toBe('decline');
  });

  it('propagates a refusal that is not a moved base, so a 403 is never read as stale', async () => {
    await expect(
      decideWithRecompare({
        result: revisionComparison(rev1, rev2),
        kind: 'approve',
        rationale: 'agent attempt',
        record: async () => {
          throw new RoomApiError(403, 'forbidden', 'agent cannot approve', null);
        },
        reload: async () => revisionComparison(rev1, rev2),
      }),
    ).rejects.toThrow('agent cannot approve');
  });
});

describe('reaching Compare from the board', () => {
  it('offers the newest revision against the one before it', () => {
    const pair = boardComparePair([rev3, rev1, rev2]);
    expect(pair?.left.revisionId).toBe(REV_2);
    expect(pair?.right.revisionId).toBe(REV_3);
  });

  it('refuses a card with one revision and says why', () => {
    expect(boardComparePair([rev1])).toBeNull();
    expect(boardCompareBlocker([rev1])).toContain('one revision');
    expect(boardCompareBlocker([])).toContain('no revisions');
    expect(boardCompareBlocker([rev1, rev2])).toBeNull();
  });

  it('only counts the card it was asked about', () => {
    expect(revisionsOf([rev1, rev2, rev3], OBJ)).toHaveLength(3);
    expect(revisionsOf([rev1, rev2], 'obj_other')).toEqual([]);
  });

  it('compares a history row with the server-named head, and never with itself', () => {
    const history = { objectId: OBJ, headRevisionId: REV_3, revisions: [rev1, rev2, rev3] };
    const pair = historyComparePair(history, rev1);
    expect(pair?.left.revisionId).toBe(REV_1);
    expect(pair?.right.revisionId).toBe(REV_3);
    expect(historyComparePair(history, rev3)).toBeNull();
    expect(historyComparePair({ ...history, headRevisionId: null }, rev1)).toBeNull();
  });
});

describe('the compare result union', () => {
  it('reads a proposal comparison as a proposal, not as two revisions', () => {
    const result: CompareResult = proposalComparison();
    const view = compareView(result);
    expect(view.left.seq).toBe(2);
    expect(view.right.proposalId).toBe(PRP);
    // An agent's proposal keeps the agent author, so the sponsor is not credited alone.
    expect(view.right.author.kind).toBe('agent');
  });

  it('keeps the human author of a landed revision human', () => {
    const view = compareView(revisionComparison(rev1, rev2));
    const author = view.left.author as HumanActor;
    expect(author.kind).toBe('human');
  });
});
