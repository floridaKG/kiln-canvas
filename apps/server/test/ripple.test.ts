import {
  ErrorEnvelope,
  RippleResponse,
  StaleBaseConflict,
  type CausalEdge,
  type Card,
  type PinComment,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RoomHistoryResponse } from '../src/schemas.ts';
import { DeterministicRippleDrafter } from '../src/generation/ripple.ts';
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

let server: TestServer;
let fixture: RoomFixture;

beforeEach(async () => {
  // The deterministic drafter: a ripple drafts through the generation seam, and the
  // test injects the offline implementation so no request leaves the process.
  server = await startServer({ rippleDrafter: new DeterministicRippleDrafter() });
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  await server.close();
});

function asError(body: unknown): ErrorEnvelope {
  return ErrorEnvelope.parse(body);
}

async function snapshot(): Promise<RoomSnapshot> {
  return expectStatus(
    await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
    200,
  );
}

async function history(): Promise<RoomHistoryResponse> {
  return expectStatus(
    await api<RoomHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/history`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

async function headOf(cardId: string): Promise<Revision> {
  const revisions = (await history()).revisions.filter((entry) => entry.objectId === cardId);
  const head = revisions.at(-1);
  if (head === undefined) throw new Error(`card ${cardId} has no revisions`);
  return head;
}

async function landRevision(cardId: string, payload: unknown, baseRevisionId: string): Promise<Revision> {
  return expectStatus(
    await api<Revision>(server, 'POST', `/rooms/${fixture.roomId}/cards/${cardId}/revisions`, {
      token: fixture.ownerToken,
      body: { payload, baseRevisionId },
    }),
    201,
  );
}

async function createEdge(
  from: { objectId: string; revisionId: string },
  toObjectId: string,
): Promise<CausalEdge> {
  return expectStatus(
    await api<CausalEdge>(server, 'POST', `/rooms/${fixture.roomId}/edges`, {
      token: fixture.ownerToken,
      body: {
        relation: 'drives',
        from: { kind: 'revision', objectId: from.objectId, revisionId: from.revisionId },
        to: { kind: 'object', objectId: toObjectId },
      },
    }),
    201,
  );
}

async function pinComment(anchor: {
  objectId: string | null;
  revisionId: string | null;
  body: string;
}): Promise<PinComment> {
  return expectStatus(
    await api<PinComment>(server, 'POST', `/rooms/${fixture.roomId}/comments`, {
      token: fixture.memberToken,
      body: { anchor: { x: 24, y: 48, objectId: anchor.objectId, revisionId: anchor.revisionId }, body: anchor.body, parentCommentId: null },
    }),
    201,
  );
}

function forward(sourceObjectId: string, sourceRevisionId: string, token = fixture.ownerToken) {
  return api<RippleResponse>(server, 'POST', `/rooms/${fixture.roomId}/ripples/forward`, {
    token,
    body: { sourceObjectId, sourceRevisionId },
  });
}

function reverse(commentId: string, token = fixture.memberToken) {
  return api<RippleResponse>(server, 'POST', `/rooms/${fixture.roomId}/ripples/reverse`, {
    token,
    body: { commentId },
  });
}

/**
 * A brief that drives both a prototype and a tasks card, plus the tasks card driving
 * the same prototype: the prototype is reachable upstream from *both* cards, which is
 * the arrangement a reverse ripple walks back to. Everything is at revision 1.
 */
async function drivenRoom(): Promise<{
  readonly brief: Card;
  readonly prototype: Card;
  readonly tasks: Card;
  readonly briefRevision: Revision;
  readonly prototypeHead: Revision;
  readonly tasksHead: Revision;
  readonly toPrototype: CausalEdge;
  readonly toTasks: CausalEdge;
  readonly tasksToPrototype: CausalEdge;
}> {
  const brief = await createCard(server, fixture, briefContent);
  const prototype = await createCard(server, fixture, prototypeContent, { x: 520, y: 80, zIndex: 2 });
  const tasks = await createCard(server, fixture, tasksContent, { x: 920, y: 80, zIndex: 3 });
  const briefRevision = await headOf(brief.id);
  const toPrototype = await createEdge(
    { objectId: brief.id, revisionId: briefRevision.revisionId },
    prototype.id,
  );
  const toTasks = await createEdge(
    { objectId: brief.id, revisionId: briefRevision.revisionId },
    tasks.id,
  );
  const tasksHead = await headOf(tasks.id);
  const tasksToPrototype = await createEdge(
    { objectId: tasks.id, revisionId: tasksHead.revisionId },
    prototype.id,
  );
  return {
    brief,
    prototype,
    tasks,
    briefRevision,
    prototypeHead: await headOf(prototype.id),
    tasksHead,
    toPrototype,
    toTasks,
    tasksToPrototype,
  };
}

const movedBrief = {
  ...briefContent,
  title: 'Onboarding brief v2',
  goals: [
    ...briefContent.goals,
    { id: 'itm_0101', label: 'Support SSO sign-in', done: false },
  ],
};

describe('forward ripple', () => {
  it('drafts a changed proposal for every stale dependent, pinned to the edge and the new head', async () => {
    const room = await drivenRoom();
    const briefRevision2 = await landRevision(room.brief.id, movedBrief, room.briefRevision.revisionId);
    // Both dependents are stale now, and both are the brief's downstream.
    expect((await snapshot()).stale).toHaveLength(2);

    const result = expectStatus(await forward(room.brief.id, briefRevision2.revisionId), 201);
    expect(result.proposals).toHaveLength(2);
    expect(result.createdProposalIds).toHaveLength(2);

    const byObject = new Map(result.proposals.map((proposal) => [proposal.objectId, proposal]));
    expect([...byObject.keys()].sort()).toEqual([room.prototype.id, room.tasks.id].sort());

    for (const proposal of result.proposals) {
      expect(proposal.origin.kind).toBe('forward-ripple');
      if (proposal.origin.kind !== 'forward-ripple') throw new Error('unreachable');
      expect(proposal.origin.sourceObjectId).toBe(room.brief.id);
      expect(proposal.origin.sourceRevisionId).toBe(briefRevision2.revisionId);
      expect([room.toPrototype.id, room.toTasks.id]).toContain(proposal.origin.edgeId);
      expect(proposal.status).toBe('open');
    }

    const prototypeProposal = byObject.get(room.prototype.id);
    const tasksProposal = byObject.get(room.tasks.id);
    if (prototypeProposal === undefined || tasksProposal === undefined) {
      throw new Error('both dependents must be proposed to');
    }
    if (prototypeProposal.origin.kind === 'forward-ripple') {
      expect(prototypeProposal.origin.edgeId).toBe(room.toPrototype.id);
    }
    if (tasksProposal.origin.kind === 'forward-ripple') {
      expect(tasksProposal.origin.edgeId).toBe(room.toTasks.id);
    }
    // Pinned to the dependent's own head, which is the base a decision will name.
    expect(prototypeProposal.baseRevisionId).toBe(room.prototypeHead.revisionId);
    expect(tasksProposal.baseRevisionId).toBe(room.tasksHead.revisionId);

    // The draft is a real diff of the dependent: not the source's content, and not the
    // dependent's current content either.
    expect(prototypeProposal.payload.type).toBe('prototype');
    expect(JSON.stringify(prototypeProposal.payload)).not.toBe(
      JSON.stringify(briefRevision2.payload),
    );
    expect(JSON.stringify(prototypeProposal.payload)).not.toBe(
      JSON.stringify(room.prototypeHead.payload),
    );
    if (prototypeProposal.payload.type === 'prototype') {
      expect(prototypeProposal.payload.source.css).toContain(briefRevision2.revisionId);
      expect(prototypeProposal.payload.source.css).toContain('Support SSO sign-in');
    }

    expect(tasksProposal.payload.type).toBe('tasks');
    expect(JSON.stringify(tasksProposal.payload)).not.toBe(JSON.stringify(room.tasksHead.payload));
    if (tasksProposal.payload.type === 'tasks') {
      const titles = tasksProposal.payload.rows.map((row) => row.title);
      expect(titles.join('\n')).toContain('Support SSO sign-in');
      expect(tasksProposal.payload.rows.length).toBeGreaterThan(tasksContent.rows.length);
    }

    // The ripple proposes; it does not land. The dependent cards are untouched.
    const after = await snapshot();
    const prototypeCard = after.cards.find((card) => card.id === room.prototype.id);
    if (prototypeCard === undefined || prototypeCard.type !== 'prototype') {
      throw new Error('the prototype card should still be there');
    }
    expect(prototypeCard.title).toBe(prototypeContent.title);
    expect((await history()).revisions.filter((entry) => entry.objectId === room.prototype.id)).toHaveLength(1);
  });

  it('is idempotent per edge and source revision: a second click returns the same rows', async () => {
    const room = await drivenRoom();
    const briefRevision2 = await landRevision(room.brief.id, movedBrief, room.briefRevision.revisionId);
    const first = expectStatus(await forward(room.brief.id, briefRevision2.revisionId), 201);
    expect(first.createdProposalIds).toHaveLength(2);

    const second = expectStatus(await forward(room.brief.id, briefRevision2.revisionId), 200);
    expect(second.createdProposalIds).toEqual([]);
    expect(second.proposals.map((proposal) => proposal.id).sort()).toEqual(
      first.proposals.map((proposal) => proposal.id).sort(),
    );
    // No second row was written: the room still holds exactly the two proposals.
    expect((await snapshot()).proposals).toHaveLength(2);
  });

  it('refuses an invented dependency, a superseded revision and a card with nothing downstream', async () => {
    const room = await drivenRoom();
    const briefRevision2 = await landRevision(room.brief.id, movedBrief, room.briefRevision.revisionId);

    // An invented dependency: this card has no downstream drives/revises edge.
    const lonely = await createCard(server, fixture, briefContent, { x: 1400, y: 80, zIndex: 4 });
    const lonelyRevision = await headOf(lonely.id);
    const invented = await forward(lonely.id, lonelyRevision.revisionId);
    expect(invented.status).toBe(400);
    const inventedError = asError(invented.body);
    expect(inventedError.type === 'error' && inventedError.code).toBe('invalid');
    expect(JSON.stringify(invented.body)).toContain('no downstream');

    // A revision that is not this card's head: the earlier brief revision was superseded.
    const superseded = await forward(room.brief.id, room.briefRevision.revisionId);
    expect(superseded.status).toBe(409);
    const conflict = StaleBaseConflict.parse(superseded.body);
    expect(conflict.baseRevisionId).toBe(room.briefRevision.revisionId);
    expect(conflict.currentRevisionId).toBe(briefRevision2.revisionId);

    // A revision that belongs to a different card is not a ripple source at all.
    const foreign = await forward(room.brief.id, room.prototypeHead.revisionId);
    expect(foreign.status).toBe(400);
    expect(JSON.stringify(foreign.body)).toContain('does not belong to');

    // Nothing was written by any refusal.
    expect((await snapshot()).proposals).toEqual([]);
  });

  it('refuses a source revision whose dependents are all still current', async () => {
    const room = await drivenRoom();
    // No edit: the edge pins the head, so nothing is stale against it.
    const response = await forward(room.brief.id, room.briefRevision.revisionId);
    expect(response.status).toBe(409);
    expect(asError(response.body).type === 'error' && asError(response.body).code).toBe('conflict');
    expect(JSON.stringify(response.body)).toContain('no dependent card is stale');
    expect((await snapshot()).proposals).toEqual([]);
  });
});

describe('reverse ripple', () => {
  it('proposes the pin comment back to both the brief and the tasks card', async () => {
    const room = await drivenRoom();
    const comment = await pinComment({
      objectId: room.prototype.id,
      revisionId: room.prototypeHead.revisionId,
      body: 'The CTA contrast is below 4.5:1, so the constraint is not met.',
    });

    const result = expectStatus(await reverse(comment.id), 201);
    expect(result.proposals).toHaveLength(2);
    expect(result.createdProposalIds).toHaveLength(2);
    const byObject = new Map(result.proposals.map((proposal) => [proposal.objectId, proposal]));
    expect([...byObject.keys()].sort()).toEqual([room.brief.id, room.tasks.id].sort());

    for (const proposal of result.proposals) {
      expect(proposal.origin.kind).toBe('reverse-ripple');
      if (proposal.origin.kind !== 'reverse-ripple') throw new Error('unreachable');
      expect(proposal.origin.commentId).toBe(comment.id);
      expect(proposal.origin.sourceObjectId).toBe(room.prototype.id);
      expect(proposal.origin.sourceRevisionId).toBe(room.prototypeHead.revisionId);
      expect(proposal.status).toBe('open');
    }

    const briefProposal = byObject.get(room.brief.id);
    const tasksProposal = byObject.get(room.tasks.id);
    if (briefProposal === undefined || tasksProposal === undefined) {
      throw new Error('both upstream cards must be proposed to');
    }
    // Pinned to each target's own head revision, and to the edge that reaches it.
    expect(briefProposal.baseRevisionId).toBe(room.briefRevision.revisionId);
    expect(tasksProposal.baseRevisionId).toBe(room.tasksHead.revisionId);
    if (briefProposal.origin.kind === 'reverse-ripple') {
      expect(briefProposal.origin.edgeId).toBe(room.toPrototype.id);
    }
    if (tasksProposal.origin.kind === 'reverse-ripple') {
      expect(tasksProposal.origin.edgeId).toBe(room.tasksToPrototype.id);
    }

    // Exact diffs of each target: derived from the comment, not copies of the prototype.
    expect(JSON.stringify(briefProposal.payload)).not.toBe(
      JSON.stringify(room.prototypeHead.payload),
    );
    expect(JSON.stringify(briefProposal.payload)).not.toBe(
      JSON.stringify(room.briefRevision.payload),
    );
    if (briefProposal.payload.type !== 'brief') throw new Error('the brief keeps its type');
    expect(briefProposal.payload.bodyMarkdown).toContain(comment.body);
    expect(briefProposal.payload.bodyMarkdown).toContain(comment.id);

    expect(JSON.stringify(tasksProposal.payload)).not.toBe(JSON.stringify(room.tasksHead.payload));
    if (tasksProposal.payload.type !== 'tasks') throw new Error('the tasks card keeps its type');
    expect(tasksProposal.payload.rows.length).toBeGreaterThan(tasksContent.rows.length);
    expect(JSON.stringify(tasksProposal.payload.rows)).toContain(comment.body);

    // The comment is the rationale source; nothing landed on any card.
    expect((await history()).revisions).toHaveLength(3);
  });

  it('is idempotent per comment', async () => {
    const room = await drivenRoom();
    const comment = await pinComment({
      objectId: room.prototype.id,
      revisionId: room.prototypeHead.revisionId,
      body: 'The hero copy buries the price.',
    });
    const first = expectStatus(await reverse(comment.id), 201);
    const second = expectStatus(await reverse(comment.id), 200);
    expect(second.createdProposalIds).toEqual([]);
    expect(second.proposals.map((proposal) => proposal.id).sort()).toEqual(
      first.proposals.map((proposal) => proposal.id).sort(),
    );
    expect((await snapshot()).proposals).toHaveLength(2);
  });

  it('refuses a comment from another room and a comment with no reverse edge', async () => {
    const room = await drivenRoom();
    const other = await bootstrapRoom(server, 'Another room');
    const otherPrototype = await createCard(server, other, prototypeContent);
    const otherRevision = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${other.roomId}`, { token: other.ownerToken }),
      200,
    ).revisions.find((entry) => entry.objectId === otherPrototype.id);
    if (otherRevision === undefined) throw new Error('the other room card needs a revision');
    const foreign = expectStatus(
      await api<PinComment>(server, 'POST', `/rooms/${other.roomId}/comments`, {
        token: other.ownerToken,
        body: {
          anchor: { x: 1, y: 2, objectId: otherPrototype.id, revisionId: otherRevision.revisionId },
          body: 'Pinned in the other room.',
          parentCommentId: null,
        },
      }),
      201,
    );

    const crossRoom = await reverse(foreign.id);
    expect(crossRoom.status).toBe(404);
    expect(JSON.stringify(crossRoom.body)).toContain(foreign.id);

    // A comment on a card this room knows nothing upstream of.
    const lone = await createCard(server, fixture, prototypeContent, { x: 1400, y: 80, zIndex: 4 });
    const loneRevision = await headOf(lone.id);
    const noEdge = await pinComment({
      objectId: lone.id,
      revisionId: loneRevision.revisionId,
      body: 'Nobody drives this mock.',
    });
    const refused = await reverse(noEdge.id);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('no reverse edge');

    // A comment pinned to a brief is not a prototype comment.
    const briefComment = await pinComment({
      objectId: room.brief.id,
      revisionId: room.briefRevision.revisionId,
      body: 'This belongs on the brief itself.',
    });
    const notPrototype = await reverse(briefComment.id);
    expect(notPrototype.status).toBe(400);
    expect(JSON.stringify(notPrototype.body)).toContain('not a prototype');

    expect((await snapshot()).proposals).toEqual([]);
  });

  it('lets an agent propose the reverse ripple and records the agent as the author', async () => {
    const room = await drivenRoom();
    const comment = await pinComment({
      objectId: room.prototype.id,
      revisionId: room.prototypeHead.revisionId,
      body: 'The price should be visible without scrolling.',
    });
    const result = expectStatus(await reverse(comment.id, fixture.agentToken), 201);
    for (const proposal of result.proposals) {
      expect(proposal.author).toEqual({
        kind: 'agent',
        sponsorId: fixture.ownerSponsorId,
        agentSessionId: expect.stringMatching(/^ags_[0-9a-z]+$/) as unknown,
      });
    }
  });
});
