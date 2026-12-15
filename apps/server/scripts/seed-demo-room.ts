#!/usr/bin/env node
/**
 * Seeds one demo room, through the authority's own HTTP routes, so a judge who opens the
 * canvas sees a project that is already alive: a pricing-page brief, a TSX prototype that
 * really compiles, a tasks card worked by two sponsors and one agent, a second sponsor, an
 * observer, an open proposal, a stale card and a pinned review.
 *
 * It talks to the public API and nothing else, so it is honest about what the product can
 * do: every card, edge, claim and decision below is something a person could have done in
 * the browser. It is idempotent per authority: the room it created is remembered in a
 * local state file (mode 0600, outside the repository) and a second run reports that room
 * instead of making a second one.
 *
 * Nothing here is a secret. The owner token is printed for local use, and the browser
 * never receives a token in a URL: the printed snippet installs the session in this
 * browser's own storage, which is how the app itself signs a browser in.
 *
 *   PORT=8787 pnpm --filter @kiln/server seed:demo
 *
 * Environment:
 *   PORT / KILN_AUTHORITY_URL   where the authority listens (default 127.0.0.1:8787)
 *   KILN_DEMO_WEB               the canvas origin for the printed links (default :5173)
 *   KILN_DEMO_STATE             the state file (default <tmp>/kiln-demo-room.json)
 *   KILN_DEMO_JUDGE_USES        redemptions the judge link is worth (default 200, max 1000)
 *   KILN_DEMO_JUDGE_ROLE        member or observer for the judge link (default observer)
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const AUTHORITY = process.env['KILN_AUTHORITY_URL'] ?? `http://127.0.0.1:${process.env['PORT'] ?? '8787'}`;
const WEB = process.env['KILN_DEMO_WEB'] ?? 'http://localhost:5173';
const STATE_PATH = process.env['KILN_DEMO_STATE'] ?? `${tmpdir()}/kiln-demo-room.json`;
const ROOM_NAME = 'Pricing page — demo room';

/** The judge link the buildathon submission hands out: bounded, and read-only by default. */
const JUDGE_USES = judgeUsesFrom(process.env['KILN_DEMO_JUDGE_USES']);
const JUDGE_ROLE = judgeRoleFrom(process.env['KILN_DEMO_JUDGE_ROLE']);
/** The schema's own ceiling for a link's lifetime: a month. */
const JUDGE_TTL_SECONDS = 30 * 86_400;

function judgeUsesFrom(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 200;
  const uses = Number(raw);
  if (!Number.isInteger(uses) || uses < 1 || uses > 1000) {
    throw new Error(`KILN_DEMO_JUDGE_USES must be an integer between 1 and 1000, got ${raw}`);
  }
  return uses;
}

function judgeRoleFrom(raw: string | undefined): 'member' | 'observer' {
  if (raw === undefined || raw.trim() === '') return 'observer';
  if (raw === 'member' || raw === 'observer') return raw;
  throw new Error(`KILN_DEMO_JUDGE_ROLE must be member or observer, got ${raw}`);
}

const ALL_SCOPES = [
  'room:read',
  'object:read',
  'object:write',
  'revision:propose',
  'review:request',
  'revision:approve',
  'revision:decline',
  'revision:restore',
  'merge:approve',
  'state:write',
] as const;

type Answer<T> = { readonly status: number; readonly body: T };

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<Answer<T>> {
  const response = await fetch(`${AUTHORITY}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text === '' ? null : JSON.parse(text)) as T };
}

/** Every step asserts, so a failure names the route and the reason instead of guessing. */
async function must<T>(
  what: string,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<T> {
  const answer = await call<T>(method, path, body, token);
  if (answer.status < 200 || answer.status >= 300) {
    throw new Error(
      `${what} failed: ${method} ${path} answered ${answer.status} ${JSON.stringify(answer.body)}`,
    );
  }
  return answer.body;
}

function itemId(): string {
  return `itm_${randomBytes(8).toString('hex')}`;
}

type CreatedRoom = { room: { id: string; ownerSponsorId: string }; token: string };
type JoinedInvite = { sponsor: { id: string; displayName: string }; token: string };
type Card = { id: string; type: string };
type Edge = { id: string; relation: string };
type Proposal = { id: string; status: string };
type CompileAnswer = {
  status: 'compiled' | 'failed';
  module?: string;
  imports?: readonly { specifier: string; url: string }[];
  diagnostics?: readonly { text: string }[];
};
type TaskOutcome = { status: 'applied' | 'proposed'; proposal?: Proposal };

/** The prototype's TSX. It compiles through the same endpoint the canvas uses. */
const PROTOTYPE_TSX = `import { useState } from 'react';

type Plan = { name: string; price: number; blurb: string; featured?: boolean };

const plans: Plan[] = [
  { name: 'Studio', price: 12, blurb: 'One project and unlimited mockups.' },
  { name: 'Team', price: 32, blurb: 'A shared canvas, the review queue and full history.', featured: true },
  { name: 'Agency', price: 96, blurb: 'Client preview links and export kits.' },
];

export default function PricingPage() {
  const [yearly, setYearly] = useState(false);
  const monthly = (price: number) => (yearly ? price * 10 : price);
  return (
    <main className="pricing">
      <header className="pricing-head">
        <h1>Pricing that scales with the team</h1>
        <button type="button" onClick={() => setYearly((value) => !value)}>
          {yearly ? 'Yearly, two months free' : 'Monthly'}
        </button>
      </header>
      <ul className="plans">
        {plans.map((plan) => (
          <li key={plan.name} className={plan.featured ? 'plan plan-featured' : 'plan'}>
            <h2>{plan.name}</h2>
            <p className="price">
              \${monthly(plan.price)}
              <span>{yearly ? '/mo, billed yearly' : '/mo'}</span>
            </p>
            <p className="blurb">{plan.blurb}</p>
            <button type="button">Choose {plan.name}</button>
          </li>
        ))}
      </ul>
    </main>
  );
}
`;

const PROTOTYPE_CSS = [
  ':root { color-scheme: light; }',
  'body { margin: 0; font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; color: #16181d; }',
  '.pricing { max-width: 100%; box-sizing: border-box; padding: 32px 24px; }',
  '.pricing-head { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; }',
  '.pricing h1 { margin: 0; font-size: 28px; overflow-wrap: anywhere; }',
  '.pricing-head button, .plan button { font: inherit; padding: 8px 14px; border-radius: 8px; border: 1px solid #d5d8de; background: #fff; }',
  '.plans { list-style: none; margin: 24px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 16px; }',
  '.plan { flex: 1 1 220px; min-width: 0; border: 1px solid #e3e6eb; border-radius: 12px; padding: 16px; }',
  '.plan-featured { border-color: #3366ff; box-shadow: 0 0 0 1px #3366ff inset; }',
  '.plan h2 { margin: 0 0 4px; font-size: 18px; }',
  '.price { margin: 0 0 8px; font-size: 32px; font-weight: 600; }',
  '.price span { font-size: 14px; font-weight: 400; color: #6b7280; }',
  '.blurb { margin: 0 0 12px; color: #3f4550; overflow-wrap: anywhere; }',
].join('\n');

const BRIEF_MARKDOWN = [
  '# Pricing page',
  '',
  'A visitor lands on the pricing page from the marketing site and should be able to pick',
  'a plan without asking sales. The page has to survive a 390px phone and a projector.',
  '',
  '## Requirements',
  '- Three plans, one of them visibly recommended',
  '- A monthly / yearly switch that changes the price, not just the label',
  '- Every plan has a single primary action',
  '',
  '## Open question',
  '- Do we show the per-seat maths at all, or keep it to the three prices?',
].join('\n');

function briefContent(extraGoalDone = false) {
  return {
    type: 'brief',
    title: 'Pricing page',
    bodyMarkdown: BRIEF_MARKDOWN,
    goals: [
      { id: itemId(), label: 'Three plans, one of them visibly recommended', done: true },
      { id: itemId(), label: 'A monthly / yearly switch that changes the price', done: extraGoalDone },
      { id: itemId(), label: 'Every plan has a single primary action', done: false },
    ],
    constraints: [{ id: itemId(), label: 'Must not overflow at 390px', done: false }],
    openQuestions: [{ id: itemId(), label: 'Show the per-seat maths, or just the three prices?', done: false }],
  };
}

function prototypeContent(js: string, title = 'Pricing page mock') {
  return {
    type: 'prototype',
    title,
    source: { html: '<div id="root"></div>', css: PROTOTYPE_CSS, js },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
      {
        kind: 'overflow',
        checkId: 'chk_0002',
        label: 'No horizontal overflow at 390px',
        viewportWidth: 390,
        maxHorizontalOverflowPx: 0,
      },
    ],
  };
}

function tasksContent(rows: readonly { id: string; title: string }[]) {
  return {
    type: 'tasks',
    title: 'Pricing page tasks',
    rows: rows.map((row) => ({
      id: row.id,
      title: row.title,
      owner: null,
      status: 'todo',
      acceptanceCriteria: [],
    })),
  };
}

type DemoState = {
  readonly baseUrl: string;
  readonly roomId: string;
  readonly ownerToken: string;
  // Remembered so a second run reports the links it already made instead of minting
  // another pile of codes. Absent on a state file written by an older build.
  readonly teammateInvite: PrintedInvite | null;
  readonly judgeInvite: PrintedInvite | null;
};

/** What a minted link answers, kept whole so a re-run can print it without a mint. */
type PrintedInvite = {
  readonly code: string;
  readonly role: string;
  readonly maxUses: number;
  readonly uses: number;
  readonly expiresAt: string;
};

function printedInviteFrom(value: unknown): PrintedInvite | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const { code, role, maxUses, uses, expiresAt } = record;
  if (typeof code !== 'string' || typeof role !== 'string') return null;
  if (typeof maxUses !== 'number' || typeof expiresAt !== 'string') return null;
  // A state file written before `uses` was recorded says nothing about redemptions, so
  // it is read as the single redemption its single-use link was minted for.
  return { code, role, maxUses, uses: typeof uses === 'number' ? uses : 1, expiresAt };
}

function readState(): DemoState | null {
  try {
    const parsed = JSON.parse(readFileSync(STATE_PATH, 'utf8')) as Record<string, unknown>;
    if (
      typeof parsed['baseUrl'] !== 'string' ||
      typeof parsed['roomId'] !== 'string' ||
      typeof parsed['ownerToken'] !== 'string'
    ) {
      return null;
    }
    return {
      baseUrl: parsed['baseUrl'],
      roomId: parsed['roomId'],
      ownerToken: parsed['ownerToken'],
      teammateInvite: printedInviteFrom(parsed['teammateInvite']),
      judgeInvite: printedInviteFrom(parsed['judgeInvite']),
    };
  } catch {
    return null;
  }
}

function writeState(state: DemoState): void {
  // 0600 and outside the repository: this token is for the local demo browser only.
  writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

/**
 * A link is only worth printing while it can still be redeemed: inside its lifetime AND
 * with a redemption left. A single-use link that was already used is a record of that
 * join, not an invitation, so printing it again would hand a judge a dead URL.
 */
function stillLive(invite: PrintedInvite | null): boolean {
  return invite !== null && invite.uses < invite.maxUses && Date.parse(invite.expiresAt) > Date.now();
}

async function mintInvite(
  roomId: string,
  ownerToken: string,
  what: string,
  body: { readonly role: string; readonly maxUses?: number; readonly ttlSeconds?: number },
): Promise<PrintedInvite> {
  const minted = await must<PrintedInvite>(
    what,
    'POST',
    `/rooms/${roomId}/invites`,
    body,
    ownerToken,
  );
  return {
    code: minted.code,
    role: minted.role,
    maxUses: minted.maxUses,
    uses: minted.uses,
    expiresAt: minted.expiresAt,
  };
}

/**
 * The room's links as the authority has them: the only honest source for "is this code
 * still worth printing", because a local state file cannot know that a code was spent.
 */
async function liveInvites(roomId: string, ownerToken: string): Promise<PrintedInvite[]> {
  const answer = await must<{ invites: readonly unknown[] }>(
    "read the room's links",
    'GET',
    `/rooms/${roomId}/invites`,
    undefined,
    ownerToken,
  );
  return answer.invites.flatMap((raw) => {
    const invite = printedInviteFrom(raw);
    const revoked = typeof raw === 'object' && raw !== null && (raw as Record<string, unknown>)['revokedAt'] !== null;
    return invite === null || revoked ? [] : [invite];
  });
}

/**
 * The two links the seeder prints: one single-use teammate link, and the judge link
 * that many people may open. A remembered code is reused only when the authority still
 * has a redemption left on it, so a re-run never reprints a spent link or mints a
 * second pile of codes.
 */
async function ensureInvites(
  roomId: string,
  ownerToken: string,
  remembered: { readonly teammateInvite: PrintedInvite | null; readonly judgeInvite: PrintedInvite | null },
  live: readonly PrintedInvite[],
): Promise<{ readonly teammateInvite: PrintedInvite; readonly judgeInvite: PrintedInvite }> {
  const byCode = new Map(live.map((invite) => [invite.code, invite]));
  const rememberedLive = (invite: PrintedInvite | null): PrintedInvite | null => {
    const current = invite === null ? undefined : byCode.get(invite.code);
    return current !== undefined && stillLive(current) ? current : null;
  };
  const teammateInvite =
    rememberedLive(remembered.teammateInvite) ??
    (await mintInvite(roomId, ownerToken, 'mint the teammate link', { role: 'member' }));
  const judgeInvite =
    rememberedLive(remembered.judgeInvite) ??
    (await mintInvite(roomId, ownerToken, 'mint the judge link', {
      role: JUDGE_ROLE,
      maxUses: JUDGE_USES,
      ttlSeconds: JUDGE_TTL_SECONDS,
    }));
  return { teammateInvite, judgeInvite };
}

function links(
  roomId: string,
  invites: { readonly teammateInvite: PrintedInvite; readonly judgeInvite: PrintedInvite },
  ownerToken: string,
): string[] {
  const { teammateInvite, judgeInvite } = invites;
  const judgeDay = judgeInvite.expiresAt.slice(0, 10);
  const lines = [`  canvas       ${WEB}/`];
  lines.push(`  room id      ${roomId}`);
  lines.push(
    `  teammate     ${WEB}/?room=${roomId}&invite=${teammateInvite.code}   (single use, member)`,
  );
  lines.push(
    `  judge link (${judgeInvite.role}, ${judgeInvite.maxUses} uses, expires ${judgeDay})`,
  );
  lines.push(`               ${WEB}/?room=${roomId}&invite=${judgeInvite.code}`);
  lines.push(
    `  owner        ${WEB}/  then run this in the browser console (local demo only, never share it):`,
  );
  lines.push(
    `               localStorage.setItem('kiln.session.v1', JSON.stringify({ roomId: '${roomId}', token: '${ownerToken}' }))`,
  );
  return lines;
}

async function main(): Promise<void> {
  const existing = readState();
  if (existing !== null && existing.baseUrl === AUTHORITY) {
    const probe = await call<{ room?: { name?: string } }>(
      'GET',
      `/rooms/${existing.roomId}`,
      undefined,
      existing.ownerToken,
    );
    if (probe.status === 200) {
      console.log(`Already seeded: "${probe.body.room?.name ?? ROOM_NAME}" on ${AUTHORITY}.`);
      console.log('Nothing was created; the links below are the ones that already exist.');
      // The remembered codes are reused while they are still live, so a re-run never
      // piles up a second set of links.
      const invites = await ensureInvites(
        existing.roomId,
        existing.ownerToken,
        existing,
        await liveInvites(existing.roomId, existing.ownerToken),
      );
      writeState({ ...existing, ...invites });
      console.log(links(existing.roomId, invites, existing.ownerToken).join('\n'));
      return;
    }
    console.log(
      `The remembered room ${existing.roomId} is not on this authority any more, so this run seeds a new one.`,
    );
  }

  const created = await must<CreatedRoom>('create the room', 'POST', '/rooms', {
    name: ROOM_NAME,
    owner: { displayName: 'Alex Rivera', color: '#3366ff', badge: 'alex-rivera' },
  });
  const roomId = created.room.id;
  const owner = created.token;

  // Two other people, one of each role, so the two-team story is visible on first load.
  const memberInvite = await must<{ code: string; role: string }>(
    'invite a member',
    'POST',
    `/rooms/${roomId}/invites`,
    { role: 'member' },
    owner,
  );
  const member = await must<JoinedInvite>('join as the member', 'POST', `/invites/${memberInvite.code}/join`, {
    displayName: 'Priya Raman',
  });
  const observerInvite = await must<{ code: string }>(
    'invite an observer',
    'POST',
    `/rooms/${roomId}/invites`,
    { role: 'observer' },
    owner,
  );
  const observer = await must<JoinedInvite>(
    'join as the observer',
    'POST',
    `/invites/${observerInvite.code}/join`,
    { displayName: 'Sam Okafor' },
  );

  // The brief, then the prototype beside it.
  const brief = await must<Card>('create the brief', 'POST', `/rooms/${roomId}/cards`, {
    content: briefContent(),
    x: 80,
    y: 80,
    width: 420,
    height: 320,
    zIndex: 0,
  }, owner);
  const prototype = await must<Card>('create the prototype', 'POST', `/rooms/${roomId}/cards`, {
    content: prototypeContent(PROTOTYPE_TSX),
    x: 560,
    y: 80,
    width: 560,
    height: 460,
    zIndex: 0,
  }, owner);
  const briefHead = await must<{ headRevisionId: string }>(
    'read the brief head',
    'GET',
    `/rooms/${roomId}/cards/${brief.id}/history`,
    undefined,
    owner,
  );
  const prototypeHead = await must<{ headRevisionId: string }>(
    'read the prototype head',
    'GET',
    `/rooms/${roomId}/cards/${prototype.id}/history`,
    undefined,
    owner,
  );

  // The edge pins the brief revision, which is what makes the prototype go stale when the
  // brief moves: the demo needs a stale badge that is real, not a fabricated one.
  const edge = await must<Edge>('link brief to prototype', 'POST', `/rooms/${roomId}/edges`, {
    relation: 'drives',
    from: { kind: 'revision', objectId: brief.id, revisionId: briefHead.headRevisionId },
    to: { kind: 'object', objectId: prototype.id },
    rationale: 'the prototype is the pricing page the brief asks for',
  }, owner);

  // The tasks card: one row claimed by the human member, one by the owner's agent, one
  // self-serve, one left open.
  const rows = [
    { id: itemId(), title: 'Build the plan comparison table' },
    { id: itemId(), title: 'Write the yearly-billing copy' },
    { id: itemId(), title: 'Wire the upgrade call to action' },
    { id: itemId(), title: 'Draft the pricing FAQ' },
  ];
  const tasks = await must<Card>('create the tasks card', 'POST', `/rooms/${roomId}/cards`, {
    content: tasksContent(rows),
    x: 80,
    y: 460,
    width: 420,
    height: 300,
    zIndex: 0,
  }, owner);
  const agent = await must<{ token: string; agentSession: { id: string; agentLabel: string } }>(
    'issue the agent token',
    'POST',
    `/rooms/${roomId}/tokens`,
    { agentLabel: "Alex's Agent", scopes: ALL_SCOPES },
    owner,
  );

  const claimRow = async (rowId: string, token: string, who: string): Promise<TaskOutcome> => {
    const outcome = await must<TaskOutcome>(
      `${who} claims a row`,
      'POST',
      `/rooms/${roomId}/cards/${tasks.id}/tasks/${rowId}/claim`,
      {},
      token,
    );
    if (outcome.status !== 'proposed' || outcome.proposal === undefined) {
      throw new Error(`${who}'s claim was expected to need the owner's decision, got ${outcome.status}`);
    }
    // The owner accepts it, which is the human decision the product requires.
    await must<TaskOutcome>(
      `accept ${who}'s claim`,
      'POST',
      `/rooms/${roomId}/proposals/${outcome.proposal.id}/land`,
      {},
      owner,
    );
    return outcome;
  };

  await claimRow(rows[0]?.id ?? '', member.token, 'the member');
  await claimRow(rows[1]?.id ?? '', agent.token, 'the agent');
  await must<TaskOutcome>(
    'mark the third row self-serve',
    'POST',
    `/rooms/${roomId}/cards/${tasks.id}/tasks/${rows[2]?.id ?? ''}/self-serve`,
    { selfServe: true },
    owner,
  );

  // Move the brief, which is what marks the prototype stale through the pinned edge.
  await must<Card>('land a second brief revision', 'POST', `/rooms/${roomId}/cards/${brief.id}/revisions`, {
    payload: briefContent(true),
    baseRevisionId: briefHead.headRevisionId,
  }, owner);

  // One open proposal on the prototype, drafted on its current head so it is not stale.
  const proposal = await must<Proposal>('propose a prototype change', 'POST', `/rooms/${roomId}/proposals`, {
    draft: {
      objectId: prototype.id,
      baseRevisionId: prototypeHead.headRevisionId,
      payload: prototypeContent(
        PROTOTYPE_TSX.replace('Pricing that scales with the team', 'Pricing that scales with the whole team'),
        'Pricing page mock, headline revised',
      ),
    },
    origin: { kind: 'direct' },
  }, member.token);

  // A review pinned to the accepted revision, unanswered.
  const review = await must<{ id: string }>('pin a review request', 'POST', `/rooms/${roomId}/reviews`, {
    objectId: prototype.id,
    revisionId: prototypeHead.headRevisionId,
    reviewerSponsorId: member.sponsor.id,
  }, owner);

  // The compile proof: the prototype's own TSX goes through the real endpoint.
  const compiled = await must<CompileAnswer>(
    'compile the prototype',
    'POST',
    `/rooms/${roomId}/cards/${prototype.id}/compile`,
    {},
    owner,
  );
  if (compiled.status !== 'compiled') {
    throw new Error(
      `the prototype did not compile: ${(compiled.diagnostics ?? []).map((d) => d.text).join('; ')}`,
    );
  }

  // The two links to print: the teammate one is the original single-use member link,
  // and the judge one is the bounded multi-use link the buildathon submission hands
  // out — one URL many judges can open, still capped and still revocable. The invites
  // used above were burned by the joins, so these are minted fresh.
  const invites = await ensureInvites(roomId, owner, { teammateInvite: null, judgeInvite: null }, []);

  // What the room looks like now, read back from the authority rather than assumed.
  const snapshot = await must<{
    cards: readonly {
      id: string;
      type: string;
      title: string;
      rows?: readonly {
        title: string;
        owner: { kind: string; sponsorId: string } | null;
        selfServe?: boolean;
      }[];
    }[];
    edges: readonly { id: string }[];
    proposals: readonly { id: string; status: string }[];
    stale: readonly { objectId: string }[];
    comments: readonly unknown[];
  }>('read the room back', 'GET', `/rooms/${roomId}`, undefined, owner);
  // The snapshot is the read the canvas itself makes: one call, every card as it is.
  const tasksCard = snapshot.cards.find((card) => card.id === tasks.id);
  if (tasksCard === undefined || tasksCard.rows === undefined) {
    throw new Error(`the tasks card ${tasks.id} is not in the room snapshot`);
  }
  const attention = await must<{ entries: readonly { kind: string }[] }>(
    'read the attention inbox',
    'GET',
    `/rooms/${roomId}/attention`,
    undefined,
    owner,
  );

  writeState({ baseUrl: AUTHORITY, roomId, ownerToken: owner, ...invites });

  const line = '─'.repeat(78);
  console.log(line);
  console.log(`Seeded "${ROOM_NAME}" on ${AUTHORITY}`);
  console.log(line);
  console.log(`  room id      ${roomId}`);
  console.log(`  brief        ${brief.id}  (2 revisions, checklist with two ticked)`);
  const imported = (compiled.imports ?? []).map((entry) => entry.specifier).join(', ');
  console.log(
    `  prototype    ${prototype.id}  (TSX, compiled: ${compiled.module?.length ?? 0} bytes, imports ${imported === '' ? 'none' : imported})`,
  );
  console.log(`  tasks        ${tasks.id}`);
  for (const row of tasksCard.rows ?? []) {
    const ownerName =
      row.owner === null
        ? 'open'
        : row.owner.kind === 'agent'
          ? 'claimed by an agent'
          : row.owner.sponsorId === member.sponsor.id
            ? 'claimed by Priya Raman'
            : 'claimed';
    console.log(`    · ${row.title.padEnd(38)} ${ownerName}${row.selfServe === true ? '  [self-serve]' : ''}`);
  }
  console.log(`  edge         ${edge.id}  (${edge.relation}, brief revision -> prototype)`);
  console.log(`  proposal     ${proposal.id}  (${proposal.status}, open on the prototype)`);
  console.log(`  stale        ${snapshot.stale.map((record) => record.objectId).join(', ') || 'none'}`);
  console.log(`  review       ${review.id}  (pinned to the accepted revision, unanswered)`);
  console.log(`  attention    ${attention.entries.map((entry) => entry.kind).join(', ')}`);
  console.log(
    `  sponsors     Alex Rivera (owner ${created.room.ownerSponsorId}), Priya Raman (member ${member.sponsor.id}), Sam Okafor (observer ${observer.sponsor.id})`,
  );
  console.log(`  state file   ${STATE_PATH} (0600, local only)`);
  console.log(line);
  console.log(links(roomId, invites, owner).join('\n'));
  console.log(line);
  console.log(`Second run of this script reports this room instead of creating another one.`);
}

main().catch((error: unknown) => {
  console.error(`seed-demo-room: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
