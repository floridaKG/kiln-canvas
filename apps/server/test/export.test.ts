import {
  AgentSessionId,
  Card,
  Decision,
  DecisionId,
  ObjectId,
  Proposal,
  ProposalId,
  Revision,
  RevisionId,
  RoomId,
  RoomSnapshot,
  SponsorId,
  type ActorIdentity,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildProjectKit } from '../src/export/kit.ts';
import type { RoomHistoryResponse } from '../src/schemas.ts';
import {
  api,
  bootstrapRoom,
  briefContent,
  createCard,
  expectStatus,
  prototypeContent,
  startServer,
  tasksContent,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

const ROOM_ID = RoomId.parse('room_fixture1');
const SPN_ALEX = SponsorId.parse('spn_alex');
const SPN_MAYA = SponsorId.parse('spn_maya');
const OBJECT_BRIEF = ObjectId.parse('obj_brief1');
const OBJECT_PROTOTYPE = ObjectId.parse('obj_proto1');
const OBJECT_TASKS = ObjectId.parse('obj_tasks1');
const REV_BRIEF_1 = RevisionId.parse('rev_brief1');
const REV_PROTO_1 = RevisionId.parse('rev_proto1');
const REV_PROTO_2 = RevisionId.parse('rev_proto2');
const REV_TASKS_1 = RevisionId.parse('rev_tasks1');
const NOW = '2026-12-15T10:00:00.000Z';
const LATER = '2026-12-15T11:00:00.000Z';

const alex: ActorIdentity = { kind: 'human', sponsorId: SPN_ALEX };
const agent: ActorIdentity = {
  kind: 'agent',
  sponsorId: SPN_ALEX,
  agentSessionId: AgentSessionId.parse('ags_fixture1'),
};

const placement = {
  roomId: ROOM_ID,
  x: 0,
  y: 0,
  width: 320,
  height: 240,
  zIndex: 1,
  ownerSponsorId: SPN_ALEX,
  createdAt: NOW,
  updatedAt: NOW,
};

const acceptedPrototype = {
  ...prototypeContent,
  title: 'Accepted mock',
  source: { html: '<main id="app">ACCEPTED-COPY</main>', css: '', js: '' },
};
const supersededPrototype = {
  ...prototypeContent,
  title: 'Superseded mock',
  source: { html: '<main id="app">SUPERSEDED-COPY</main>', css: '', js: '' },
};
const draftPrototype = {
  ...prototypeContent,
  title: 'Draft mock',
  source: { html: '<main id="app">DRAFT-ONLY-COPY</main>', css: '', js: '' },
};

function revision(input: {
  revisionId: RevisionId;
  objectId: ObjectId;
  seq: number;
  parentRevisionId: RevisionId | null;
  payload: unknown;
  createdAt: string;
}): Revision {
  return Revision.parse({
    revisionId: input.revisionId,
    objectId: input.objectId,
    parentRevisionId: input.parentRevisionId,
    seq: input.seq,
    author: alex,
    payload: input.payload,
    createdAt: input.createdAt,
  });
}

const cards: Card[] = [
  Card.parse({ ...briefContent, ...placement, id: OBJECT_BRIEF }),
  Card.parse({ ...acceptedPrototype, ...placement, id: OBJECT_PROTOTYPE, lastCheckRunId: null }),
  Card.parse({ ...tasksContent, ...placement, id: OBJECT_TASKS }),
];

const revisions: Revision[] = [
  revision({
    revisionId: REV_BRIEF_1,
    objectId: OBJECT_BRIEF,
    seq: 1,
    parentRevisionId: null,
    payload: briefContent,
    createdAt: NOW,
  }),
  revision({
    revisionId: REV_PROTO_1,
    objectId: OBJECT_PROTOTYPE,
    seq: 1,
    parentRevisionId: null,
    payload: acceptedPrototype,
    createdAt: NOW,
  }),
  revision({
    revisionId: REV_PROTO_2,
    objectId: OBJECT_PROTOTYPE,
    seq: 2,
    parentRevisionId: REV_PROTO_1,
    payload: supersededPrototype,
    createdAt: LATER,
  }),
  revision({
    revisionId: REV_TASKS_1,
    objectId: OBJECT_TASKS,
    seq: 1,
    parentRevisionId: null,
    payload: tasksContent,
    createdAt: NOW,
  }),
];

const approvals: Decision[] = [
  Decision.parse({
    id: DecisionId.parse('dec_fixture1'),
    objectId: OBJECT_PROTOTYPE,
    revisionId: REV_PROTO_1,
    baseRevisionId: REV_PROTO_1,
    kind: 'approve',
    decidedBy: { kind: 'human', sponsorId: SPN_MAYA },
    rationale: 'the accepted mock',
    createdAt: NOW,
  }),
];

const drafts: Proposal[] = [
  Proposal.parse({
    id: ProposalId.parse('prp_fixture1'),
    roomId: ROOM_ID,
    objectId: OBJECT_PROTOTYPE,
    baseRevisionId: REV_PROTO_2,
    payload: draftPrototype,
    author: agent,
    origin: { kind: 'direct' },
    status: 'open',
    createdAt: LATER,
    updatedAt: LATER,
  }),
];

const fixtureSnapshot = RoomSnapshot.parse({
  roomId: ROOM_ID,
  seq: 12,
  room: {
    id: ROOM_ID,
    name: 'Onboarding room',
    ownerSponsorId: SPN_ALEX,
    memberSponsorIds: [SPN_ALEX, SPN_MAYA],
    privacyMode: 'shared',
    settings: { gridSize: 16, snapToGrid: true, maxCards: 50 },
    createdAt: NOW,
  },
  sponsors: [
    { id: SPN_ALEX, displayName: 'Alex', color: '#3366ff', badge: 'alex-1' },
    { id: SPN_MAYA, displayName: 'Maya', color: '#ff6633', badge: 'maya-1' },
  ],
  cards,
  revisions,
  proposals: drafts,
  comments: [],
  edges: [],
  stale: [],
  decisions: approvals,
  loops: [],
  variants: [],
  trials: [],
});

describe('project kit (pure)', () => {
  it('exports the approved revision of each card and nothing unapproved', () => {
    const kit = buildProjectKit(fixtureSnapshot);

    expect(kit.prototypes).toHaveLength(1);
    const prototype = kit.prototypes[0];
    expect(prototype?.objectId).toBe(OBJECT_PROTOTYPE);
    expect(prototype?.revisionId).toBe(REV_PROTO_1);
    expect(prototype?.source.html).toContain('ACCEPTED-COPY');

    expect(kit.tasks).toHaveLength(1);
    expect(kit.tasks[0]?.revisionId).toBe(REV_TASKS_1);
    expect(kit.specMarkdown).toContain('Onboarding room');
    expect(kit.specMarkdown).toContain('Onboarding brief');
    expect(kit.specMarkdown).toContain('Reduce signup to three steps');
  });

  it('never carries a draft payload or an unapproved revision into the kit', () => {
    const serialized = JSON.stringify(buildProjectKit(fixtureSnapshot));
    expect(serialized).not.toContain('DRAFT-ONLY-COPY');
    expect(serialized).not.toContain('SUPERSEDED-COPY');
    expect(serialized).not.toContain('prp_fixture1');
    expect(serialized).not.toContain('privateNotes');
  });

  it('narrows the kit to the requested cards', () => {
    const kit = buildProjectKit(fixtureSnapshot, { objectIds: [OBJECT_TASKS] });
    expect(kit.prototypes).toEqual([]);
    expect(kit.tasks).toHaveLength(1);
    expect(kit.specMarkdown).not.toContain('Onboarding brief');
  });
});

describe('GET /rooms/:roomId/export', () => {
  let server: TestServer;
  let fixture: RoomFixture;

  beforeEach(async () => {
    server = await startServer();
    fixture = await bootstrapRoom(server);
  });

  afterEach(async () => {
    await server.close();
  });

  it('serves the accepted revision while a draft and a newer revision exist', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const prototype = await createCard(server, fixture, prototypeContent, { x: 400, y: 80, zIndex: 2 });
    const tasks = await createCard(server, fixture, tasksContent, { x: 800, y: 80, zIndex: 3 });

    const trail = expectStatus(
      await api<RoomHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/history`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    const revisions = trail.revisions;
    const prototypeRevision1 = revisions.find((entry) => entry.objectId === prototype.id);
    const briefRevision1 = revisions.find((entry) => entry.objectId === brief.id);
    const tasksRevision1 = revisions.find((entry) => entry.objectId === tasks.id);
    if (prototypeRevision1 === undefined || briefRevision1 === undefined || tasksRevision1 === undefined) {
      throw new Error('every card should have revision 1');
    }

    // The prototype's owner accepts revision 1 of it.
    expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.ownerToken,
        body: {
          objectId: prototype.id,
          revisionId: prototypeRevision1.revisionId,
          baseRevisionId: prototypeRevision1.revisionId,
          kind: 'approve',
          rationale: 'accepted for export',
        },
      }),
      201,
    );

    // A newer revision supersedes it, and an agent drafts a third variant.
    expectStatus(
      await api<Revision>(server, 'POST', `/rooms/${fixture.roomId}/cards/${prototype.id}/revisions`, {
        token: fixture.ownerToken,
        body: {
          payload: {
            ...prototypeContent,
            title: 'Superseded mock',
            source: { html: '<main id="app">SUPERSEDED-COPY</main>', css: '', js: '' },
          },
          baseRevisionId: prototypeRevision1.revisionId,
        },
      }),
      201,
    );
    expectStatus(
      await api(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
        token: fixture.agentToken,
        body: {
          draft: {
            objectId: prototype.id,
            baseRevisionId: prototypeRevision1.revisionId,
            payload: {
              ...prototypeContent,
              title: 'Draft mock',
              source: { html: '<main id="app">DRAFT-ONLY-COPY</main>', css: '', js: '' },
            },
          },
          origin: { kind: 'direct' },
        },
      }),
      201,
    );

    // The export route answers the pull contract: the kit plus the manifest to keep.
    const pull = expectStatus(
      await api<{
        kit: {
          specMarkdown: string;
          prototypes: { revisionId: string; source: { html: string } }[];
          tasks: unknown[];
        };
        manifest: { entries: unknown[] };
        changelog: unknown[];
      }>(server, 'GET', `/rooms/${fixture.roomId}/export`, { token: fixture.memberToken }),
      200,
    );
    const kit = pull.kit;
    // One manifest entry per accepted card: the brief, the prototype and the tasks.
    expect(pull.manifest.entries).toHaveLength(3);
    expect(pull.changelog).toEqual([]);

    expect(kit.prototypes).toHaveLength(1);
    expect(kit.prototypes[0]?.revisionId).toBe(prototypeRevision1.revisionId);
    expect(kit.prototypes[0]?.source.html).toContain('Welcome');
    expect(kit.tasks).toHaveLength(1);
    expect(kit.specMarkdown).toContain('Onboarding brief');

    const serialized = JSON.stringify(kit);
    expect(serialized).not.toContain('DRAFT-ONLY-COPY');
    expect(serialized).not.toContain('SUPERSEDED-COPY');
    expect(serialized).not.toContain('Onboarding tasks v2');
  });

  it('refuses an outsider', async () => {
    const other = await bootstrapRoom(server, 'Another room');
    const response = await api(server, 'GET', `/rooms/${fixture.roomId}/export`, {
      token: other.ownerToken,
    });
    expect(response.status).toBe(403);
  });
});
