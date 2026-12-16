import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RoomId, ScopedToken, SponsorId, TokenId, scopesForRole, type ActorIdentity } from '@kiln/protocol';
import {
  parseAcceptApprovals,
  parseApprovalQueue,
  readyProposalIds,
  refusalLines,
  type AcceptApprovalsResponse,
  type ApprovalQueue,
} from '../canvas/approvals';
import type { AgentLabelMap } from '../canvas/attribution';
import { promotionGate, type PromotionGate } from '../canvas/promotion';
import { alexAgent, alexHuman, alexSponsor, FIXTURE_NOW, mayaSponsor } from '../room/fixtures';
import type { SessionInfo } from '../room/reducer';
import { ApprovalQueueModal, type ApprovalQueueModalProps } from './ApprovalQueueModal';

/**
 * Every queue below is plain JSON fed through the room's own parser, the way the
 * authority writes it. Nothing is cast into an `ApprovalEntry`, so these tests
 * assert what a human reads off the dialog: which group a proposal lands in, the
 * room's own reason, and which ids the single Accept button is allowed to carry.
 */

const NOW = '2026-12-16T09:00:00.000Z';
const ROOM = 'room_kl01';
const PROTO = 'obj_proto01';
const REV_PROTO_1 = 'rev_0102';
const REV_LANDED = 'rev_0103';
const ALEX = 'spn_alex01';
const MAYA = 'spn_maya02';

const prototypeContent = {
  type: 'prototype',
  title: 'Signup hero',
  source: { html: '<main></main>', css: '', js: '' },
  viewport: 'desktop',
  checkBar: [
    { kind: 'console-error', checkId: 'chk_0101', label: 'No console errors', maxErrors: 0 },
  ],
};

function cardRaw(title: string): Record<string, unknown> {
  return {
    ...prototypeContent,
    title,
    id: PROTO,
    roomId: ROOM,
    ownerSponsorId: ALEX,
    x: 0,
    y: 0,
    width: 580,
    height: 500,
    zIndex: 2,
    createdAt: NOW,
    updatedAt: NOW,
    lastCheckRunId: null,
  };
}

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
    card: cardRaw('Signup hero'),
    checks: { status: 'passing', passed: 1, total: 1 },
    baseIsHead: true,
    stale: false,
    ready: true,
    reason: 'every check passes',
    ...overrides,
  };
}

function queueOf(entries: unknown[]): ApprovalQueue {
  return parseApprovalQueue({ roomId: ROOM, entries });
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
  rationale: 'accepted from the approval queue: prp_0401',
  createdAt: NOW,
};

const STALE_REASON = `it was drafted on ${REV_PROTO_1} and the head is now ${REV_LANDED}`;
const FAILING_REASON = 'its checks are failing';
const UNCHECKED_REASON = 'no checks have run against this proposal';
const STALE_ENTRY_REASON = 'the card moved past the revision this proposal was drafted on';

/** A human owner's gate, the way the page derives it from the connected session. */
const ownerGate: PromotionGate = { enabled: true };

function sessionWith(actor: ActorIdentity, scopes: readonly ScopedToken['scopes'][number][]): SessionInfo {
  return {
    actor,
    sponsor: alexSponsor,
    token: ScopedToken.parse({
      tokenId: TokenId.parse('tok_human1'),
      sponsorId: SponsorId.parse('spn_alex01'),
      roomId: RoomId.parse('room_kiln01'),
      scopes: [...scopes],
      issuedAt: FIXTURE_NOW,
      expiresAt: '2026-12-15T20:00:00.000Z',
    }),
  };
}

const AGENT_LABELS: AgentLabelMap = new Map<string, string>([['ags_alex01', 'Review Agent']]);

function render(overrides: Partial<ApprovalQueueModalProps> = {}): string {
  const props: ApprovalQueueModalProps = {
    queue: null,
    loading: false,
    error: null,
    gate: ownerGate,
    busy: false,
    outcome: null,
    sponsors: [alexSponsor, mayaSponsor],
    agentLabels: AGENT_LABELS,
    onReload: () => {},
    onAccept: () => {},
    onClose: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(createElement(ApprovalQueueModal, props));
}

/** The opening tag of the one batch accept button, or null when none was rendered. */
function acceptButtonTag(markup: string): string | null {
  const match = /<button[^>]*data-approval-accept="true"[^>]*>/.exec(markup);
  return match === null ? null : match[0];
}

function acceptButtonLabel(markup: string): string | null {
  const match = /<button[^>]*data-approval-accept="true"[^>]*>([^<]*)<\/button>/.exec(markup);
  return match === null ? null : (match[1] ?? '');
}

function entryRowTag(markup: string, proposalId: string): string | null {
  const match = new RegExp(`<li[^>]*data-approval-entry="${proposalId}"[^>]*>`).exec(markup);
  return match === null ? null : match[0];
}

describe('the queue is grouped in the order the room sorts by', () => {
  const queue = queueOf([
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0201' }),
      card: cardRaw('Unchecked brief'),
      checks: { status: 'none' },
      ready: false,
      reason: UNCHECKED_REASON,
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0202' }),
      card: cardRaw('First ready hero'),
      reason: 'every check passes',
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0203' }),
      card: cardRaw('Failing hero'),
      checks: { status: 'failing', passed: 0, total: 1, failing: ['No console errors: failed'] },
      ready: false,
      reason: FAILING_REASON,
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0204' }),
      card: cardRaw('Stale hero'),
      baseIsHead: false,
      stale: true,
      ready: false,
      reason: STALE_ENTRY_REASON,
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0205' }),
      card: cardRaw('Second ready hero'),
      reason: 'every check passes',
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0206' }),
      card: cardRaw('Second failing hero'),
      checks: { status: 'failing', passed: 1, total: 2, failing: ['Body text contrast: failed'] },
      ready: false,
      reason: FAILING_REASON,
    }),
  ]);
  const markup = render({ queue });

  it('lists passing first, then no-checks, then failing, then stale', () => {
    const order = ['prp_0202', 'prp_0205', 'prp_0201', 'prp_0203', 'prp_0206', 'prp_0204'];
    const positions = order.map((id) => markup.indexOf(`data-approval-entry="${id}"`));
    for (const position of positions) expect(position).toBeGreaterThanOrEqual(0);
    const sorted = [...positions].sort((a, b) => a - b);
    expect(positions).toEqual(sorted);
  });

  it('keeps the order the room sent inside each group', () => {
    expect(markup.indexOf('data-approval-entry="prp_0202"')).toBeLessThan(
      markup.indexOf('data-approval-entry="prp_0205"'),
    );
    expect(markup.indexOf('data-approval-entry="prp_0203"')).toBeLessThan(
      markup.indexOf('data-approval-entry="prp_0206"'),
    );
  });

  it('carries the room’s own reason word for word on every row', () => {
    for (const reason of [UNCHECKED_REASON, FAILING_REASON, STALE_ENTRY_REASON, 'every check passes']) {
      expect(markup).toContain(reason);
    }
    expect(markup.match(/data-approval-reason="true"/g)).toHaveLength(queue.entries.length);
  });

  it('names each row’s bucket, card and author', () => {
    expect(entryRowTag(markup, 'prp_0202')).toContain('data-approval-bucket="ready"');
    expect(entryRowTag(markup, 'prp_0201')).toContain('data-approval-bucket="unchecked"');
    expect(entryRowTag(markup, 'prp_0203')).toContain('data-approval-bucket="failing"');
    expect(entryRowTag(markup, 'prp_0204')).toContain('data-approval-bucket="stale"');
    expect(markup).toContain('First ready hero');
    expect(markup).toContain('Maya Chen');
  });

  it('lists every failing check line the room measured', () => {
    expect(markup).toContain('No console errors: failed');
    expect(markup).toContain('Body text contrast: failed');
    expect(markup).toContain('0/1 checks pass');
    expect(markup).toContain('1/2 checks pass');
  });

  it('reads the header sentence and count the room supports', () => {
    expect(markup).toContain('Approvals');
    expect(markup).toContain('6 proposals waiting · 2 ready to accept');
    expect(markup).toContain('data-approval-summary="true"');
    expect(markup).toContain('aria-live="polite"');
  });
});

describe('a stale entry is never offered for accept', () => {
  const buggy = queueOf([
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0301' }),
      card: cardRaw('Stale hero'),
      baseIsHead: false,
      stale: true,
      ready: true,
      reason: STALE_ENTRY_REASON,
    }),
  ]);
  const markup = render({ queue: buggy });

  it('is bucketed and badged as stale even when a server bug marks it ready', () => {
    expect(entryRowTag(markup, 'prp_0301')).toContain('data-approval-bucket="stale"');
    expect(markup).toContain('data-approval-badge="stale"');
    expect(markup).not.toContain('data-approval-badge="ready"');
    expect(markup).toContain(STALE_ENTRY_REASON);
  });

  it('is not counted in the batch accept label', () => {
    expect(readyProposalIds(buggy)).toEqual([]);
    expect(acceptButtonLabel(markup)).toBe('Accept 0 passing');
    expect(markup).toContain('1 proposal waiting · nothing ready to accept');
  });

  it('leaves the accept button disabled when nothing can be accepted', () => {
    expect(acceptButtonTag(markup)).toContain('disabled=""');
  });

  it('offers no per-row accept control on any entry', () => {
    // Header close, Reload, the one batch accept, Done: no button lives in a row.
    expect(markup.match(/<button/g)).toHaveLength(4);
    const rowStart = markup.indexOf('data-approval-entry="prp_0301"');
    const rowEnd = markup.indexOf('</section>', rowStart);
    expect(rowStart).toBeGreaterThan(-1);
    expect(rowEnd).toBeGreaterThan(rowStart);
    expect(markup.slice(rowStart, rowEnd)).not.toContain('<button');
  });
});

describe('the one accept button carries exactly readyProposalIds', () => {
  const queue = queueOf([
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0401' }),
      card: cardRaw('Ready hero'),
      reason: 'every check passes',
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0402' }),
      card: cardRaw('Stale hero'),
      baseIsHead: false,
      stale: true,
      ready: true,
      reason: STALE_ENTRY_REASON,
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0403' }),
      card: cardRaw('Unchecked hero'),
      checks: { status: 'none' },
      ready: true,
      reason: UNCHECKED_REASON,
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0404' }),
      card: cardRaw('Failing hero'),
      checks: { status: 'failing', passed: 0, total: 1, failing: ['No console errors: failed'] },
      ready: true,
      reason: FAILING_REASON,
    }),
    entryRaw({
      proposal: proposalRaw({ id: 'prp_0405' }),
      card: cardRaw('Second ready hero'),
      reason: 'every check passes',
    }),
  ]);

  it('counts only the passing, non-stale proposals in the label', () => {
    const markup = render({ queue });
    expect(readyProposalIds(queue)).toEqual(['prp_0401', 'prp_0405']);
    expect(acceptButtonLabel(markup)).toBe('Accept 2 passing');
    expect(markup).toContain('5 proposals waiting · 2 ready to accept');
  });

  it('is enabled when there is something to accept and the dialog is idle', () => {
    const markup = render({ queue });
    expect(acceptButtonTag(markup)).not.toBeNull();
    expect(acceptButtonTag(markup)).not.toContain(' disabled=""');
  });

  it('is disabled while a batch is in flight', () => {
    const markup = render({ queue, busy: true });
    expect(acceptButtonTag(markup)).toContain('disabled=""');
    expect(acceptButtonLabel(markup)).toBe('Accept 2 passing');
  });

  it('tells the human that accept is human-only and leaves the rest put', () => {
    const markup = render({ queue });
    expect(markup).toContain('data-approval-note="true"');
    expect(markup).toContain('human-only');
    expect(markup).toContain('non-stale');
  });
});

describe('an agent or non-human session is offered no accept control at all', () => {
  const queue = queueOf([
    entryRaw({ proposal: proposalRaw({ id: 'prp_0501' }), card: cardRaw('Ready hero') }),
  ]);

  it('renders no accept button for an agent session, only the human-only sentence', () => {
    const gate = promotionGate(sessionWith(alexAgent, scopesForRole('owner')), 'approve');
    expect(gate).toEqual({
      enabled: false,
      reason: 'human-only',
      message: 'Only a human can approve, decline or restore. Propose instead.',
    });
    const markup = render({ queue, gate });
    expect(markup).not.toContain('data-approval-accept');
    expect(markup).not.toMatch(/<button[^>]*>[^<]*Accept/);
    expect(markup).toContain('data-approval-blocked="true"');
    expect(markup).toContain('Only a human can approve, decline or restore. Propose instead.');
  });

  it('renders no accept button before any session exists', () => {
    const gate = promotionGate(null, 'approve');
    expect(gate.enabled).toBe(false);
    const markup = render({ queue, gate });
    expect(markup).not.toContain('data-approval-accept');
    expect(markup).not.toMatch(/<button[^>]*>[^<]*Accept/);
    expect(markup).toContain('Join the room to review this card');
  });

  it('renders no accept button for a read-only observer session', () => {
    const gate = promotionGate(sessionWith(alexHuman, scopesForRole('observer')), 'approve');
    expect(gate).toEqual({
      enabled: false,
      reason: 'missing-scope',
      message: 'This session lacks revision:approve',
    });
    const markup = render({ queue, gate });
    expect(markup).not.toContain('data-approval-accept');
    expect(markup).not.toMatch(/<button[^>]*>[^<]*Accept/);
    expect(markup).toContain('This session lacks revision:approve');
  });

  it('renders the accept button for a human owner session', () => {
    const gate = promotionGate(sessionWith(alexHuman, scopesForRole('owner')), 'approve');
    expect(gate).toEqual({ enabled: true });
    const markup = render({ queue, gate });
    expect(acceptButtonLabel(markup)).toBe('Accept 1 passing');
    expect(markup).not.toContain('data-approval-blocked');
  });

  it('still shows Reload and Done so a blocked session can read the queue', () => {
    const gate: PromotionGate = {
      enabled: false,
      reason: 'human-only',
      message: 'Only a human can approve, decline or restore. Propose instead.',
    };
    const markup = render({ queue, gate });
    expect(markup).toMatch(/<button[^>]*>Reload<\/button>/);
    expect(markup).toMatch(/<button[^>]*>Done<\/button>/);
  });
});

describe('a batch accept reports both halves without hiding the refusals', () => {
  const queue = queueOf([
    entryRaw({ proposal: proposalRaw({ id: 'prp_0601' }), card: cardRaw('Ready hero') }),
  ]);
  const mixed: AcceptApprovalsResponse = parseAcceptApprovals({
    roomId: ROOM,
    accepted: [{ proposalId: 'prp_0401', revision: landedRevision, decision: approvalDecision }],
    refused: [
      { proposalId: 'prp_0402', code: 'stale-base', reason: STALE_REASON },
      { proposalId: 'prp_0403', code: 'checks-failing', reason: 'checks failing: No console errors: failed' },
    ],
  });

  it('shows the outcome sentence and the accepted line', () => {
    const markup = render({ queue, outcome: mixed });
    expect(markup).toContain('data-approval-outcome="true"');
    expect(markup).toContain('1 accepted · 2 refused');
    expect(markup).toContain('1 proposal accepted');
  });

  it('repeats every refusal line verbatim, even though something was accepted', () => {
    const markup = render({ queue, outcome: mixed });
    const lines = refusalLines(mixed);
    expect(lines).toEqual([
      `prp_0402: ${STALE_REASON}`,
      'prp_0403: checks failing: No console errors: failed',
    ]);
    for (const line of lines) expect(markup).toContain(line);
    expect(markup.match(/data-approval-refusal="true"/g)).toHaveLength(2);
  });

  it('shows no refusal list when the whole batch landed', () => {
    const allAccepted = parseAcceptApprovals({
      roomId: ROOM,
      accepted: [{ proposalId: 'prp_0401', revision: landedRevision, decision: approvalDecision }],
      refused: [],
    });
    const markup = render({ queue, outcome: allAccepted });
    expect(markup).toContain('1 accepted · 0 refused');
    expect(markup).not.toContain('data-approval-refusal');
  });

  it('says plainly when the room refused everything', () => {
    const allRefused = parseAcceptApprovals({
      roomId: ROOM,
      accepted: [],
      refused: mixed.refused,
    });
    const markup = render({ queue, outcome: allRefused });
    expect(markup).toContain('0 accepted · 2 refused');
    expect(markup).toContain('no proposals were accepted');
    expect(markup.match(/data-approval-refusal="true"/g)).toHaveLength(2);
  });
});

describe('the dialog’s settled states', () => {
  it('waits with a loading state and no rows', () => {
    const markup = render({ loading: true });
    expect(markup).toContain('data-loading-state="true"');
    expect(markup).toContain('Reading the approval queue from the room');
    expect(markup).not.toContain('data-approval-entry');
    expect(markup).not.toContain('data-empty-state="true"');
  });

  it('shows the error the room returned', () => {
    const markup = render({ error: 'the room refused the queue read: 403' });
    expect(markup).toContain('data-approval-error="true"');
    expect(markup).toContain('the room refused the queue read: 403');
  });

  it('shows an empty state for a queue with nothing in it', () => {
    const markup = render({ queue: queueOf([]) });
    expect(markup).toContain('data-empty-state="true"');
    expect(markup).toContain('Nothing is waiting for your decision');
    expect(markup).not.toContain('data-approval-entry');
    expect(acceptButtonLabel(markup)).toBe('Accept 0 passing');
    expect(acceptButtonTag(markup)).toContain('disabled=""');
  });

  it('shows an empty state before any queue has been read', () => {
    const markup = render({ queue: null, loading: false });
    expect(markup).toContain('data-empty-state="true"');
    expect(markup).not.toContain('data-loading-state="true"');
  });

  it('labels the dialog and closes from the header', () => {
    const markup = render({ queue: queueOf([]) });
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('aria-labelledby="approvals-title"');
    expect(markup).toContain('id="approvals-title"');
    expect(markup).toMatch(/<button[^>]*aria-label="Close"/);
  });
});

describe('an agent-authored proposal names its agent, not only the sponsor', () => {
  it('credits the sponsor and the named agent session', () => {
    const queue = queueOf([
      entryRaw({
        proposal: proposalRaw({ id: 'prp_0701', author: alexAgent }),
        card: cardRaw('Agent hero'),
      }),
    ]);
    const markup = render({ queue });
    expect(markup).toContain('Alex Rivera · Review Agent');
    expect(markup).toContain('data-approval-author="agent:ags_alex01"');
  });
});

describe('the queue’s polished states', () => {
  it('does not claim the queue is empty when the read failed', () => {
    const markup = render({ error: 'the room refused the queue read: 403', queue: null });
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('The approval queue could not be read.');
    expect(markup).not.toContain('Nothing is waiting for your decision');
  });

  it('labels each group section by its heading', () => {
    const queue = queueOf([
      entryRaw({ proposal: proposalRaw({ id: 'prp_0801' }), card: cardRaw('Ready hero') }),
    ]);
    const markup = render({ queue });
    expect(markup).toContain('aria-labelledby="approvals-group-ready"');
    expect(markup).toContain('id="approvals-group-ready"');
  });

  it('disables Reload while the queue read is in flight', () => {
    const markup = render({ loading: true });
    const reload = /<button[^>]*>Reload<\/button>/.exec(markup)?.[0] ?? '';
    expect(reload).toContain('disabled=""');
  });

  it('marks the dialog busy while a batch accept is in flight', () => {
    const queue = queueOf([
      entryRaw({ proposal: proposalRaw({ id: 'prp_0802' }), card: cardRaw('Ready hero') }),
    ]);
    const markup = render({ queue, busy: true });
    expect(markup).toMatch(/<div[^>]*role="dialog"[^>]*aria-busy="true"/);
  });
});
