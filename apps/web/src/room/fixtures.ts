import {
  AgentSessionId,
  BriefCard,
  CausalEdge,
  CheckId,
  CheckRun,
  evaluateStaleness,
  HumanActor,
  ItemId,
  ObjectId,
  PinComment,
  PresenceEntry,
  PrototypeCard,
  Revision,
  RevisionId,
  Room,
  RoomId,
  RoomSnapshot,
  RunId,
  ScopedToken,
  SharedRevisionPayload,
  Sponsor,
  SponsorId,
  SuiteId,
  TasksCard,
  TokenId,
  type AgentActor,
} from '@kiln/protocol';

/**
 * One explorable room, authored as real protocol values: every fixture is
 * parsed through the `@kiln/protocol` schemas, so a schema change breaks this
 * file instead of silently drifting from the contract.
 */

export const FIXTURE_NOW = '2026-12-14T20:00:00.000Z';

const ROOM_ID = RoomId.parse('room_kiln01');
export const ROOM_ID_VALUE: RoomId = ROOM_ID;
const OBJ_BRIEF = ObjectId.parse('obj_brief01');
const OBJ_PROTO = ObjectId.parse('obj_proto01');
const OBJ_TASKS = ObjectId.parse('obj_tasks01');

const SPN_ALEX = SponsorId.parse('spn_alex01');
const SPN_MAYA = SponsorId.parse('spn_maya02');
const AGS_ALEX = AgentSessionId.parse('ags_alex01');
const AGS_MAYA = AgentSessionId.parse('ags_maya01');

const REV_BRIEF = RevisionId.parse('rev_0001');
const REV_PROTO_1 = RevisionId.parse('rev_0002');
const REV_PROTO_2 = RevisionId.parse('rev_0003');
const REV_TASKS = RevisionId.parse('rev_0004');

const CHK_ERRORS = CheckId.parse('chk_err01');
const CHK_OVERFLOW = CheckId.parse('chk_ovf01');
const CHK_CONTRAST = CheckId.parse('chk_con01');
const CHK_CTA = CheckId.parse('chk_dom01');
const SUITE = SuiteId.parse('sut_0001');
const RUN = RunId.parse('run_0001');

export const alexHuman: HumanActor = { kind: 'human', sponsorId: SPN_ALEX };
export const mayaHuman: HumanActor = { kind: 'human', sponsorId: SPN_MAYA };
export const alexAgent: AgentActor = { kind: 'agent', sponsorId: SPN_ALEX, agentSessionId: AGS_ALEX };
export const mayaAgent: AgentActor = { kind: 'agent', sponsorId: SPN_MAYA, agentSessionId: AGS_MAYA };

const sponsors: Sponsor[] = [
  Sponsor.parse({ id: SPN_ALEX, displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' }),
  Sponsor.parse({ id: SPN_MAYA, displayName: 'Maya Chen', color: '#a04b2a', badge: 'maya-1' }),
];

export const alexSponsor: Sponsor = Sponsor.parse({
  id: SPN_ALEX,
  displayName: 'Alex Rivera',
  color: '#2f5d8a',
  badge: 'alex-1',
});

export const mayaSponsor: Sponsor = Sponsor.parse({
  id: SPN_MAYA,
  displayName: 'Maya Chen',
  color: '#a04b2a',
  badge: 'maya-1',
});

/** Token the fixture server issues on connect; the real one comes from the server. */
export function fixtureToken(): ScopedToken {
  return ScopedToken.parse({
    tokenId: TokenId.parse('tok_agent1'),
    sponsorId: SPN_ALEX,
    roomId: ROOM_ID,
    scopes: ['room:read', 'object:read', 'object:write', 'revision:propose', 'review:request'],
    issuedAt: FIXTURE_NOW,
    expiresAt: '2026-12-15T20:00:00.000Z',
  });
}

const room: Room = Room.parse({
  id: ROOM_ID,
  name: 'Onboarding redesign',
  ownerSponsorId: SPN_ALEX,
  memberSponsorIds: [SPN_ALEX, SPN_MAYA],
  privacyMode: 'shared',
  settings: { gridSize: 16, snapToGrid: false, maxCards: 50 },
  createdAt: FIXTURE_NOW,
});

const placement = {
  roomId: ROOM_ID,
  ownerSponsorId: SPN_ALEX,
  createdAt: FIXTURE_NOW,
  updatedAt: FIXTURE_NOW,
};

const briefContent = {
  type: 'brief' as const,
  title: 'Onboarding redesign',
  bodyMarkdown: [
    '## The problem',
    'New accounts drop at step two: the form asks for **seven fields** before it shows any value.',
    '',
    '## What we are testing',
    '- A three-step signup with the value shown up front',
    '- A single primary action per screen',
    '',
    'Ship a clickable mock first, then wire the real flow.',
  ].join('\n'),
  goals: [
    { id: ItemId.parse('itm_goal1'), label: 'Cut signup to three steps', done: false },
    { id: ItemId.parse('itm_goal2'), label: 'Show product value on step one', done: true },
  ],
  constraints: [
    { id: ItemId.parse('itm_cons1'), label: 'Holds up at 390px', done: true },
    { id: ItemId.parse('itm_cons2'), label: 'Body text passes 4.5:1 contrast', done: true },
  ],
  openQuestions: [
    { id: ItemId.parse('itm_ques1'), label: 'Do we need SSO at launch?', done: false },
  ],
};

const brief: BriefCard = BriefCard.parse({
  ...briefContent,
  ...placement,
  id: OBJ_BRIEF,
  x: 0,
  y: 40,
  width: 400,
  height: 360,
  zIndex: 1,
});

const prototypeContent = {
  type: 'prototype' as const,
  title: 'Signup — hero step',
  source: {
    html: [
      '<main class="shell">',
      '  <section class="card">',
      '    <p class="eyebrow">Kiln demo</p>',
      '    <h1>Start your first board</h1>',
      '    <p class="lede">Mock up a project, invite your agent, and ship a reviewed revision.</p>',
      '    <form id="signup">',
      '      <label for="email">Work email</label>',
      '      <input id="email" type="email" placeholder="you@studio.com" required />',
      '      <button type="submit" data-testid="cta">Create my board</button>',
      '    </form>',
      '    <p class="fineprint" id="fineprint">No credit card. Two minutes to your first revision.</p>',
      '  </section>',
      '</main>',
    ].join('\n'),
    css: [
      '* { box-sizing: border-box; }',
      'body { margin: 0; font-family: "Inter", system-ui, sans-serif; background: #f4f1ea; color: #1d2430; }',
      '.shell { min-height: 100vh; display: grid; place-items: center; padding: 32px 20px; }',
      '.card { width: min(560px, 100%); background: #fffdf8; border: 1px solid #ded7c8; border-radius: 14px; padding: 32px; }',
      '.eyebrow { text-transform: uppercase; letter-spacing: .18em; font-size: 10px; color: #a04b2a; margin: 0 0 12px; }',
      'h1 { font-family: Georgia, serif; font-size: 30px; line-height: 1.15; margin: 0 0 10px; }',
      '.lede { color: #55606f; font-size: 14px; line-height: 1.6; margin: 0 0 24px; }',
      'label { display: block; font-size: 12px; font-weight: 600; margin-bottom: 6px; }',
      'input { width: 100%; padding: 12px 14px; border: 1px solid #cfc8b8; border-radius: 8px; font-size: 14px; background: #fff; }',
      'input:focus { outline: 2px solid #2f5d8a; outline-offset: 1px; }',
      'button { width: 100%; margin-top: 12px; padding: 13px 16px; border: 0; border-radius: 8px; background: #1d2430; color: #f7f4ec; font-size: 14px; font-weight: 600; cursor: pointer; }',
      'button:hover { background: #2f3a4a; }',
      '.fineprint { margin: 16px 0 0; font-size: 12px; color: #6b7280; }',
      '.done { color: #1f7a4d; font-weight: 600; }',
    ].join('\n'),
    js: [
      "const form = document.getElementById('signup');",
      "const fineprint = document.getElementById('fineprint');",
      "form.addEventListener('submit', (event) => {",
      '  event.preventDefault();',
      "  fineprint.textContent = 'Check your inbox — your board is being prepared.';",
      "  fineprint.className = 'fineprint done';",
      '});',
    ].join('\n'),
  },
  viewport: 'desktop' as const,
  checkBar: [
    { kind: 'console-error' as const, checkId: CHK_ERRORS, label: 'No console errors', maxErrors: 0 },
    {
      kind: 'overflow' as const,
      checkId: CHK_OVERFLOW,
      label: 'No horizontal overflow at 390px',
      viewportWidth: 390,
      maxHorizontalOverflowPx: 0,
    },
    {
      kind: 'contrast' as const,
      checkId: CHK_CONTRAST,
      label: 'Body text ≥ 4.5:1',
      selector: 'body',
      minRatio: 4.5,
    },
    {
      kind: 'dom-assertion' as const,
      checkId: CHK_CTA,
      label: 'Primary CTA present',
      selector: '[data-testid="cta"]',
      assertion: 'exists' as const,
    },
  ],
};

const prototype: PrototypeCard = PrototypeCard.parse({
  ...prototypeContent,
  ...placement,
  id: OBJ_PROTO,
  ownerSponsorId: SPN_MAYA,
  x: 500,
  y: 0,
  width: 580,
  height: 540,
  zIndex: 2,
  lastCheckRunId: RUN,
});

const tasks: TasksCard = TasksCard.parse({
  type: 'tasks',
  title: 'Build plan',
  ...placement,
  id: OBJ_TASKS,
  x: 1160,
  y: 40,
  width: 400,
  height: 380,
  zIndex: 1,
  rows: [
    {
      id: ItemId.parse('itm_task1'),
      title: 'Build the responsive hero step',
      owner: alexHuman,
      status: 'in_progress',
      acceptanceCriteria: [{ id: ItemId.parse('itm_acc1'), label: 'Renders at 390px', done: false }],
    },
    {
      id: ItemId.parse('itm_task2'),
      title: 'Wire the agent review handoff',
      owner: alexAgent,
      status: 'todo',
      acceptanceCriteria: [],
    },
    {
      id: ItemId.parse('itm_task3'),
      title: 'Instrument step-level analytics',
      owner: mayaHuman,
      status: 'done',
      acceptanceCriteria: [{ id: ItemId.parse('itm_acc2'), label: 'Events fire in order', done: true }],
    },
  ],
});

const briefRevision = Revision.parse({
  revisionId: REV_BRIEF,
  objectId: OBJ_BRIEF,
  parentRevisionId: null,
  seq: 1,
  author: alexHuman,
  payload: SharedRevisionPayload.parse(briefContent),
  createdAt: FIXTURE_NOW,
});

const prototypeRevision1 = Revision.parse({
  revisionId: REV_PROTO_1,
  objectId: OBJ_PROTO,
  parentRevisionId: null,
  seq: 1,
  author: mayaHuman,
  payload: SharedRevisionPayload.parse(prototypeContent),
  createdAt: FIXTURE_NOW,
});

const prototypeRevision2 = Revision.parse({
  revisionId: REV_PROTO_2,
  objectId: OBJ_PROTO,
  parentRevisionId: REV_PROTO_1,
  seq: 2,
  author: mayaHuman,
  payload: SharedRevisionPayload.parse(prototypeContent),
  createdAt: FIXTURE_NOW,
});

const tasksRevision = Revision.parse({
  revisionId: REV_TASKS,
  objectId: OBJ_TASKS,
  parentRevisionId: null,
  seq: 1,
  author: alexHuman,
  payload: SharedRevisionPayload.parse({
    type: 'tasks',
    title: tasks.title,
    rows: tasks.rows,
  }),
  createdAt: FIXTURE_NOW,
});

const revisions = [briefRevision, prototypeRevision1, prototypeRevision2, tasksRevision];

// The prototype moved to rev 2 after the tasks card was verified against rev 1,
// so the tasks card is genuinely stale — derived, not hand-written.
const edges: CausalEdge[] = [
  CausalEdge.parse({
    id: 'edg_0001',
    roomId: ROOM_ID,
    relation: 'drives',
    from: { kind: 'object', objectId: OBJ_BRIEF },
    to: { kind: 'object', objectId: OBJ_PROTO },
    createdAt: FIXTURE_NOW,
  }),
  CausalEdge.parse({
    id: 'edg_0002',
    roomId: ROOM_ID,
    relation: 'verifies',
    from: { kind: 'revision', objectId: OBJ_PROTO, revisionId: REV_PROTO_1 },
    to: { kind: 'object', objectId: OBJ_TASKS },
    createdAt: FIXTURE_NOW,
  }),
];

const heads = new Map<ObjectId, RevisionId>([
  [OBJ_BRIEF, REV_BRIEF],
  [OBJ_PROTO, REV_PROTO_2],
  [OBJ_TASKS, REV_TASKS],
]);

const stale = evaluateStaleness(edges, heads, FIXTURE_NOW);

const comments: PinComment[] = [
  PinComment.parse({
    id: 'cmt_0001',
    roomId: ROOM_ID,
    anchor: { x: 0.62, y: 0.3, objectId: OBJ_PROTO, revisionId: REV_PROTO_2 },
    author: mayaHuman,
    body: 'Primary CTA sits below the fold at 390px — check before we call this done.',
    parentCommentId: null,
    resolved: false,
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
  }),
  PinComment.parse({
    id: 'cmt_0002',
    roomId: ROOM_ID,
    anchor: { x: 0.24, y: 0.68, objectId: OBJ_PROTO, revisionId: REV_PROTO_2 },
    author: alexAgent,
    body: 'Email field has a visible label. Passing the a11y check.',
    parentCommentId: null,
    resolved: false,
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
  }),
];

export function fixtureSnapshot(): RoomSnapshot {
  return RoomSnapshot.parse({
    roomId: ROOM_ID,
    seq: 0,
    room,
    sponsors,
    cards: [brief, prototype, tasks],
    revisions,
    proposals: [],
    comments,
    edges,
    stale,
    decisions: [],
    // The fixture room has no autoresearch loop yet, so its variant tree is empty.
    loops: [],
    variants: [],
    trials: [],
  });
}

export function fixturePresence(): PresenceEntry[] {
  return [
    { actor: alexHuman, displayName: 'Alex Rivera' },
    { actor: mayaHuman, displayName: 'Maya Chen' },
    { actor: alexAgent, displayName: "Alex's Agent" },
    { actor: mayaAgent, displayName: "Maya's Agent" },
  ];
}

/** Check results recorded against prototype rev 2. The runner itself is L08. */
export function fixtureCheckRun(): CheckRun {
  return CheckRun.parse({
    id: RUN,
    suiteId: SUITE,
    roomId: ROOM_ID,
    objectId: OBJ_PROTO,
    revisionId: REV_PROTO_2,
    status: 'passed',
    results: [
      { checkId: CHK_ERRORS, status: 'passed', exitCode: 0, durationMs: 18 },
      { checkId: CHK_OVERFLOW, status: 'passed', exitCode: 0, durationMs: 24 },
      { checkId: CHK_CONTRAST, status: 'passed', exitCode: 0, durationMs: 66 },
      { checkId: CHK_CTA, status: 'passed', exitCode: 0, durationMs: 31 },
    ],
    startedAt: FIXTURE_NOW,
    finishedAt: FIXTURE_NOW,
  });
}
