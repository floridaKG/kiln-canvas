import {
  AgentSessionId,
  type AgentActor,
  type AutoresearchLoop,
  BranchId,
  type BriefCard,
  type BriefContent,
  type CardContent,
  type CausalEdge,
  type CheckRun,
  type CheckSuite,
  CheckId,
  type CherryPickRequest,
  CommentId,
  type CommentAnchor,
  type Decision,
  DecisionId,
  EdgeId,
  type HumanActor,
  ItemId,
  LoopId,
  MergeRequestId,
  ObjectId,
  type PinComment,
  type Proposal,
  ProposalId,
  RequestId,
  type PrototypeCard,
  type PrototypeContent,
  type ReviewRequest,
  ReviewId,
  Revision,
  RevisionId,
  type RevisionComparison,
  SharedRevisionPayload,
  type Room,
  RoomId,
  RunId,
  type ScopedToken,
  type Sponsor,
  SponsorId,
  SuiteId,
  type TasksCard,
  type TasksContent,
  type Trial,
  TrialId,
  TokenId,
  type Variant,
  VariantId,
} from '../src/index.js';

export const NOW = '2026-12-15T10:00:00.000Z';
export const LATER = '2026-12-15T11:00:00.000Z';

export const ROOM = RoomId.parse('room_a1b2c3');
export const OTHER_ROOM = RoomId.parse('room_z9y8x7');
export const OBJ_BRIEF = ObjectId.parse('obj_0001');
export const OBJ_PROTO = ObjectId.parse('obj_0002');
export const OBJ_TASKS = ObjectId.parse('obj_0003');
export const REV_1 = RevisionId.parse('rev_0001');
export const REV_2 = RevisionId.parse('rev_0002');
export const REV_3 = RevisionId.parse('rev_0003');
export const REV_4 = RevisionId.parse('rev_0004');
export const SPN_ALEX = SponsorId.parse('spn_alex');
export const SPN_MAYA = SponsorId.parse('spn_maya');
export const AGS_ALEX = AgentSessionId.parse('ags_alex');
export const TOKEN_ALEX = TokenId.parse('tok_alex');
export const ITEM_1 = ItemId.parse('itm_0001');
export const ITEM_2 = ItemId.parse('itm_0002');
export const ITEM_3 = ItemId.parse('itm_0003');
export const CHK_1 = CheckId.parse('chk_0001');
export const CHK_2 = CheckId.parse('chk_0002');
export const EDGE_1 = EdgeId.parse('edg_0001');
export const COMMENT_1 = CommentId.parse('cmt_0001');
export const PROPOSAL_1 = ProposalId.parse('prp_0001');
export const DECISION_1 = DecisionId.parse('dec_0001');
export const SUITE_1 = SuiteId.parse('sut_0001');
export const RUN_1 = RunId.parse('run_0001');
export const LOOP_1 = LoopId.parse('lop_0001');
export const VARIANT_1 = VariantId.parse('var_0001');
export const VARIANT_2 = VariantId.parse('var_0002');
export const TRIAL_1 = TrialId.parse('tri_0001');
export const BRANCH_1 = BranchId.parse('brn_0001');
export const MERGE_1 = MergeRequestId.parse('mrg_0001');
export const REVIEW_1 = ReviewId.parse('rvw_0001');
export const REQ_1 = RequestId.parse('req_0001');

export const alexSponsor: Sponsor = {
  id: SPN_ALEX,
  displayName: 'Alex',
  color: '#3366ff',
  badge: 'alex-1',
};

export const mayaSponsor: Sponsor = {
  id: SPN_MAYA,
  displayName: 'Maya',
  color: '#ff6633',
  badge: 'maya-1',
};

export const alexHuman: HumanActor = { kind: 'human', sponsorId: SPN_ALEX };
export const mayaHuman: HumanActor = { kind: 'human', sponsorId: SPN_MAYA };
export const alexAgent: AgentActor = {
  kind: 'agent',
  sponsorId: SPN_ALEX,
  agentSessionId: AGS_ALEX,
};

export const ALL_SCOPES: ScopedToken['scopes'] = [
  'room:read',
  'object:read',
  'object:write',
  'revision:propose',
  'review:request',
  'revision:approve',
  'revision:decline',
  'revision:restore',
  'merge:approve',
];

export const alexAgentToken: ScopedToken = {
  tokenId: TOKEN_ALEX,
  sponsorId: SPN_ALEX,
  roomId: ROOM,
  scopes: ALL_SCOPES,
  issuedAt: NOW,
  expiresAt: '2026-12-16T10:00:00.000Z',
};

export const room: Room = {
  id: ROOM,
  name: 'Onboarding room',
  ownerSponsorId: SPN_ALEX,
  memberSponsorIds: [SPN_ALEX, SPN_MAYA],
  privacyMode: 'shared',
  settings: { gridSize: 16, snapToGrid: true, maxCards: 50 },
  createdAt: NOW,
};

const placement = {
  roomId: ROOM,
  x: 120,
  y: 80,
  width: 320,
  height: 240,
  zIndex: 1,
  ownerSponsorId: SPN_ALEX,
  createdAt: NOW,
  updatedAt: NOW,
};

export const briefContent: BriefContent = {
  type: 'brief',
  title: 'Onboarding brief',
  bodyMarkdown: '# Onboarding\nShip a three-step signup.',
  goals: [{ id: ITEM_1, label: 'Reduce signup to three steps', done: false }],
  constraints: [{ id: ITEM_2, label: 'Works at 390px', done: true }],
  openQuestions: [{ id: ITEM_3, label: 'Do we need SSO?', done: false }],
};

export const prototypeContent: PrototypeContent = {
  type: 'prototype',
  title: 'Onboarding mock',
  source: {
    html: '<main id="app"><h1>Welcome</h1></main>',
    css: 'body { margin: 0; }',
    js: 'document.title = "onboarding";',
  },
  viewport: 'desktop',
  checkBar: [
    { kind: 'console-error', checkId: CHK_1, label: 'No console errors', maxErrors: 0 },
    {
      kind: 'overflow',
      checkId: CHK_2,
      label: 'No horizontal scroll at 390px',
      viewportWidth: 390,
      maxHorizontalOverflowPx: 0,
    },
  ],
};

export const tasksContent: TasksContent = {
  type: 'tasks',
  title: 'Onboarding tasks',
  rows: [
    {
      id: ITEM_1,
      title: 'Build the hero step',
      owner: alexHuman,
      status: 'in_progress',
      acceptanceCriteria: [{ id: ITEM_2, label: 'Renders at 390px', done: false }],
    },
    {
      id: ITEM_3,
      title: 'Wire the agent review',
      owner: alexAgent,
      status: 'todo',
      acceptanceCriteria: [],
    },
  ],
};

export const briefCard: BriefCard = { ...briefContent, ...placement, id: OBJ_BRIEF };
export const prototypeCard: PrototypeCard = {
  ...prototypeContent,
  ...placement,
  id: OBJ_PROTO,
  lastCheckRunId: RUN_1,
};
export const tasksCard: TasksCard = { ...tasksContent, ...placement, id: OBJ_TASKS };

export const prototypePayload: SharedRevisionPayload =
  SharedRevisionPayload.parse(prototypeContent);

export function makeRevision(input: {
  revisionId: RevisionId;
  seq: number;
  parentRevisionId: RevisionId | null;
  objectId?: ObjectId;
  payload?: CardContent;
}): Revision {
  return Revision.parse({
    revisionId: input.revisionId,
    objectId: input.objectId ?? OBJ_BRIEF,
    parentRevisionId: input.parentRevisionId,
    seq: input.seq,
    author: alexHuman,
    payload: input.payload ?? briefContent,
    createdAt: NOW,
  });
}

export const revision1 = makeRevision({ revisionId: REV_1, seq: 1, parentRevisionId: null });
export const revision2 = makeRevision({
  revisionId: REV_2,
  seq: 2,
  parentRevisionId: REV_1,
  payload: prototypeContent,
});
export const revision3 = makeRevision({ revisionId: REV_3, seq: 3, parentRevisionId: REV_2 });

export const driveEdge: CausalEdge = {
  id: EDGE_1,
  roomId: ROOM,
  relation: 'drives',
  from: { kind: 'revision', objectId: OBJ_BRIEF, revisionId: REV_1 },
  to: { kind: 'object', objectId: OBJ_PROTO },
  rationale: 'the brief drives the mock',
  createdAt: NOW,
};

export const anchor: CommentAnchor = {
  x: 24,
  y: 48,
  objectId: OBJ_PROTO,
  revisionId: REV_2,
};

export const comment: PinComment = {
  id: COMMENT_1,
  roomId: ROOM,
  anchor,
  author: alexHuman,
  body: 'The CTA contrast looks low here.',
  parentCommentId: null,
  resolved: false,
  createdAt: NOW,
  updatedAt: NOW,
};

export const proposal: Proposal = {
  id: PROPOSAL_1,
  roomId: ROOM,
  objectId: OBJ_PROTO,
  baseRevisionId: REV_2,
  payload: prototypePayload,
  author: alexAgent,
  origin: {
    kind: 'forward-ripple',
    sourceObjectId: OBJ_BRIEF,
    sourceRevisionId: REV_3,
    edgeId: EDGE_1,
  },
  status: 'open',
  createdAt: NOW,
  updatedAt: NOW,
};

export const checkSuite: CheckSuite = {
  id: SUITE_1,
  roomId: ROOM,
  objectId: OBJ_PROTO,
  name: 'Onboarding check bar',
  checks: prototypeContent.checkBar,
  createdAt: NOW,
};

export const checkRun: CheckRun = {
  id: RUN_1,
  suiteId: SUITE_1,
  roomId: ROOM,
  objectId: OBJ_PROTO,
  revisionId: REV_2,
  status: 'passed',
  results: [
    { checkId: CHK_1, status: 'passed', exitCode: 0, durationMs: 12 },
    { checkId: CHK_2, status: 'passed', exitCode: 0, durationMs: 31 },
  ],
  startedAt: NOW,
  finishedAt: LATER,
};

export const loop: AutoresearchLoop = {
  id: LOOP_1,
  roomId: ROOM,
  objectId: OBJ_PROTO,
  suiteId: SUITE_1,
  metricName: 'check-pass-rate',
  direction: 'maximize',
  iterationBudget: 8,
  iterationsUsed: 2,
  status: 'running',
  bestScore: 0.92,
  bestVariantId: VARIANT_1,
  createdAt: NOW,
};

export const variant: Variant = {
  id: VARIANT_1,
  loopId: LOOP_1,
  branchId: BRANCH_1,
  label: 'tight-hero',
  params: { heroPadding: 12, headline: 'Welcome aboard', stacked: true },
  revisionId: REV_2,
  parentVariantId: null,
  direction: { label: 'tight-hero', rationale: 'the hero at 320px clears the 390px viewport' },
  createdAt: NOW,
};

/** A derived direction: it names the variant it descends from. */
export const childVariant: Variant = {
  ...variant,
  id: VARIANT_2,
  label: 'tighter-hero',
  parentVariantId: VARIANT_1,
  direction: { label: 'tighter-hero', rationale: null },
};

export const keptTrial: Trial = {
  id: TRIAL_1,
  loopId: LOOP_1,
  variantId: VARIANT_1,
  runId: RUN_1,
  score: 0.92,
  scoreDelta: 0.25,
  outcome: { outcome: 'keep', producedRevisionId: REV_3 },
  measuredAt: NOW,
};

export const cherryPick: CherryPickRequest = {
  id: MERGE_1,
  roomId: ROOM,
  sourceBranchId: BRANCH_1,
  sourceObjectId: OBJ_PROTO,
  sourceRevisionId: REV_3,
  targetObjectId: OBJ_TASKS,
  targetRevisionId: REV_4,
  parts: [{ selector: '#hero', granularity: 'section', label: 'hero copy' }],
  candidateRevisionId: null,
  conflict: 'none',
  status: 'ready',
  requestedBy: alexAgent,
  acceptedBy: null,
  createdAt: NOW,
  updatedAt: NOW,
};

export const review: ReviewRequest = {
  id: REVIEW_1,
  roomId: ROOM,
  objectId: OBJ_PROTO,
  revisionId: REV_2,
  requestedBy: alexAgent,
  reviewerSponsorId: SPN_MAYA,
  verdict: 'changes_suggested',
  findings: [{ severity: 'blocking', message: 'CTA contrast is below 4.5:1', selector: '#cta' }],
  createdAt: NOW,
  decidedAt: LATER,
};

export const decision: Decision = {
  id: DECISION_1,
  objectId: OBJ_PROTO,
  revisionId: REV_2,
  baseRevisionId: REV_2,
  kind: 'approve',
  decidedBy: mayaHuman,
  rationale: 'Checks are green and the CTA reads clearly.',
  createdAt: LATER,
};

export const comparison: RevisionComparison = {
  objectId: OBJ_BRIEF,
  left: revision1,
  right: revision3,
};
