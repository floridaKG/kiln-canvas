import {
  ErrorEnvelope,
  ProposalComparison,
  RevisionComparison,
  StaleBaseConflict,
  type Card,
  type Decision,
  type Proposal,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  CardHistoryResponse,
  RestoreResponse,
  RoomHistoryResponse,
} from '../src/schemas.ts';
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
  server = await startServer();
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  await server.close();
});

async function history(): Promise<RoomHistoryResponse> {
  return expectStatus(
    await api<RoomHistoryResponse>(server, 'GET', `/rooms/${fixture.roomId}/history`, {
      token: fixture.ownerToken,
    }),
    200,
  );
}

async function snapshot(): Promise<RoomSnapshot> {
  return expectStatus(
    await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, { token: fixture.ownerToken }),
    200,
  );
}

async function cardHistory(cardId: string): Promise<CardHistoryResponse> {
  return expectStatus(
    await api<CardHistoryResponse>(
      server,
      'GET',
      `/rooms/${fixture.roomId}/cards/${cardId}/history`,
      { token: fixture.ownerToken },
    ),
    200,
  );
}

async function landRevision(
  cardId: string,
  payload: unknown,
  baseRevisionId: string,
): Promise<Revision> {
  return expectStatus(
    await api<Revision>(server, 'POST', `/rooms/${fixture.roomId}/cards/${cardId}/revisions`, {
      token: fixture.ownerToken,
      body: { payload, baseRevisionId },
    }),
    201,
  );
}

async function firstRevisionOf(cardId: string): Promise<Revision> {
  const revisions = (await cardHistory(cardId)).revisions;
  const first = revisions[0];
  if (first === undefined) throw new Error(`card ${cardId} has no revisions`);
  return first;
}

async function propose(
  cardId: string,
  payload: unknown,
  baseRevisionId: string,
): Promise<Proposal> {
  return expectStatus(
    await api<Proposal>(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
      token: fixture.ownerToken,
      body: { draft: { objectId: cardId, baseRevisionId, payload }, origin: { kind: 'direct' } },
    }),
    201,
  );
}

async function compare(query: Record<string, string>): Promise<unknown> {
  const search = new URLSearchParams(query).toString();
  const response = await api(server, 'GET', `/rooms/${fixture.roomId}/compare?${search}`, {
    token: fixture.ownerToken,
  });
  return expectStatus(response, 200);
}

function asError(body: unknown): ErrorEnvelope {
  return ErrorEnvelope.parse(body);
}

/**
 * The raw revision rows, read from the SQLite file the server is writing, so
 * "nothing was rewritten" is checked against the bytes on disk rather than against a
 * response the server composed.
 */
function revisionRows(objectId: string): string[] {
  const db = new DatabaseSync(server.databasePath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT revision_id, room_id, object_id, parent_revision_id, seq, author_json,
                payload_json, created_at
         FROM revisions WHERE object_id = ? ORDER BY seq`,
      )
      .all(objectId);
    return rows.map((row) => JSON.stringify(row));
  } finally {
    db.close();
  }
}

describe('compare', () => {
  it('renders a prototype diff: the changed source file, the viewport and the check bar', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      {
        ...prototypeContent,
        source: { ...prototypeContent.source, css: 'body { margin: 8px; }' },
        viewport: 'mobile',
        checkBar: [
          { ...prototypeContent.checkBar[0], maxErrors: 2 },
          prototypeContent.checkBar[1],
        ],
      },
      revision1.revisionId,
    );

    const comparison = RevisionComparison.parse(
      await compare({
        objectId: card.id,
        leftRevisionId: revision1.revisionId,
        rightRevisionId: revision2.revisionId,
      }),
    );
    expect(comparison.left.revisionId).toBe(revision1.revisionId);
    expect(comparison.right.revisionId).toBe(revision2.revisionId);
    const diff = comparison.diff;
    if (diff === undefined || diff.type !== 'prototype') throw new Error('expected a prototype diff');

    expect(diff.source).toEqual({
      css: { before: prototypeContent.source.css, after: 'body { margin: 8px; }' },
    });
    expect(diff.viewport).toEqual({ before: 'desktop', after: 'mobile' });
    expect(diff.checkBar.changed).toHaveLength(1);
    expect(diff.checkBar.changed[0]?.checkId).toBe('chk_0001');
    expect(diff.checkBar.changed[0]?.after).toMatchObject({ maxErrors: 2 });
    expect(diff.entries).toEqual(
      expect.arrayContaining([
        {
          path: 'source.css',
          kind: 'changed',
          before: prototypeContent.source.css,
          after: 'body { margin: 8px; }',
        },
        { path: 'viewport', kind: 'changed', before: 'desktop', after: 'mobile' },
        expect.objectContaining({ path: 'checkBar[chk_0001]', kind: 'changed' }),
      ]),
    );
    // Only the css file moved: html and js must not be reported.
    expect(diff.entries.some((entry) => entry.path === 'source.html')).toBe(false);
    expect(diff.entries.some((entry) => entry.path === 'source.js')).toBe(false);
  });

  it('renders a brief diff: the toggled checklist item', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      {
        ...briefContent,
        goals: [{ id: 'itm_0001', label: 'Reduce signup to three steps', done: true }],
      },
      revision1.revisionId,
    );

    const comparison = RevisionComparison.parse(
      await compare({
        objectId: card.id,
        leftRevisionId: revision1.revisionId,
        rightRevisionId: revision2.revisionId,
      }),
    );
    const diff = comparison.diff;
    if (diff === undefined || diff.type !== 'brief') throw new Error('expected a brief diff');

    expect(diff.goals.toggled).toEqual([
      { id: 'itm_0001', label: 'Reduce signup to three steps', before: false, after: true },
    ]);
    expect(diff.goals.added).toEqual([]);
    expect(diff.goals.removed).toEqual([]);
    expect(diff.entries).toEqual([
      {
        path: 'goals[itm_0001].done',
        kind: 'changed',
        before: false,
        after: true,
      },
    ]);
  });

  it('renders a tasks diff: the added row and the changed status', async () => {
    const card = await createCard(server, fixture, tasksContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      {
        ...tasksContent,
        rows: [
          { ...tasksContent.rows[0], status: 'in_progress' },
          {
            id: 'itm_0012',
            title: 'Add the confirmation step',
            owner: null,
            status: 'todo',
            acceptanceCriteria: [],
          },
        ],
      },
      revision1.revisionId,
    );

    const comparison = RevisionComparison.parse(
      await compare({
        objectId: card.id,
        leftRevisionId: revision1.revisionId,
        rightRevisionId: revision2.revisionId,
      }),
    );
    const diff = comparison.diff;
    if (diff === undefined || diff.type !== 'tasks') throw new Error('expected a tasks diff');

    expect(diff.rows.added).toHaveLength(1);
    expect(diff.rows.added[0]?.id).toBe('itm_0012');
    expect(diff.rows.removed).toEqual([]);
    expect(diff.rows.changed).toEqual([
      { id: 'itm_0010', fields: [{ field: 'status', before: 'todo', after: 'in_progress' }] },
    ]);
    expect(diff.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'rows[itm_0012]', kind: 'added' }),
        { path: 'rows[itm_0010].status', kind: 'changed', before: 'todo', after: 'in_progress' },
      ]),
    );
  });

  it('compares a proposal against the base revision it was drafted on', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      { ...prototypeContent, source: { ...prototypeContent.source, css: 'body { margin: 4px; }' } },
      revision1.revisionId,
    );
    const proposed = {
      ...prototypeContent,
      source: { ...prototypeContent.source, css: 'body { margin: 16px; }' },
    };
    const proposal = await propose(card.id, proposed, revision2.revisionId);

    const comparison = ProposalComparison.parse(await compare({ proposalId: proposal.id }));
    expect(comparison.objectId).toBe(card.id);
    expect(comparison.baseRevision.revisionId).toBe(revision2.revisionId);
    expect(comparison.proposal.id).toBe(proposal.id);
    expect(comparison.proposal.status).toBe('open');
    if (comparison.diff.type !== 'prototype') throw new Error('expected a prototype diff');
    expect(comparison.diff.source.css).toEqual({
      before: 'body { margin: 4px; }',
      after: 'body { margin: 16px; }',
    });
  });

  it('404s when a proposal names a base revision that no longer resolves', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const proposal = await propose(card.id, { ...briefContent, title: 'v2' }, revision1.revisionId);

    // Only the store can make a base unresolvable: every write path is append-only, so
    // the row is removed underneath the server to prove the refusal is checked.
    const db = new DatabaseSync(server.databasePath);
    try {
      db.prepare('DELETE FROM revisions WHERE revision_id = ?').run(revision1.revisionId);
    } finally {
      db.close();
    }

    const response = await api(server, 'GET', `/rooms/${fixture.roomId}/compare?proposalId=${proposal.id}`, {
      token: fixture.ownerToken,
    });
    expect(response.status).toBe(404);
    const error = asError(response.body);
    expect(error.type === 'error' && error.code).toBe('not-found');
    expect(error.type === 'error' && error.message).toContain('no longer resolves');
  });

  it('refuses revisions of two different cards, an unknown revision and an unknown proposal', async () => {
    const brief = await createCard(server, fixture, briefContent);
    const prototype = await createCard(server, fixture, prototypeContent, { x: 500, y: 80, zIndex: 2 });
    const briefRevision = await firstRevisionOf(brief.id);
    const prototypeRevision = await firstRevisionOf(prototype.id);

    const mismatched = await api(
      server,
      'GET',
      `/rooms/${fixture.roomId}/compare?${new URLSearchParams({
        objectId: brief.id,
        leftRevisionId: briefRevision.revisionId,
        rightRevisionId: prototypeRevision.revisionId,
      }).toString()}`,
      { token: fixture.ownerToken },
    );
    expect(mismatched.status).toBe(400);
    const mismatchError = asError(mismatched.body);
    expect(mismatchError.type === 'error' && mismatchError.message).toContain('belongs to card');

    const unknown = await api(
      server,
      'GET',
      `/rooms/${fixture.roomId}/compare?${new URLSearchParams({
        objectId: brief.id,
        leftRevisionId: briefRevision.revisionId,
        rightRevisionId: 'rev_0000000000000000',
      }).toString()}`,
      { token: fixture.ownerToken },
    );
    expect(unknown.status).toBe(404);
    expect(asError(unknown.body).type).toBe('error');

    const unknownProposal = await api(
      server,
      'GET',
      `/rooms/${fixture.roomId}/compare?proposalId=prp_0000000000000000`,
      { token: fixture.ownerToken },
    );
    expect(unknownProposal.status).toBe(404);

    const noQuery = await api(server, 'GET', `/rooms/${fixture.roomId}/compare`, {
      token: fixture.ownerToken,
    });
    expect(noQuery.status).toBe(400);
  });
});

describe('decision semantics', () => {
  it('a decline leaves the accepted head untouched and closes the proposal', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const proposal = await propose(
      card.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      revision1.revisionId,
    );
    const rowsBefore = revisionRows(card.id);

    const decision = expectStatus(
      await api<Decision>(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.ownerToken,
        body: {
          objectId: card.id,
          revisionId: revision1.revisionId,
          baseRevisionId: revision1.revisionId,
          kind: 'decline',
          rationale: 'The v2 title drops the onboarding framing',
          proposalId: proposal.id,
        },
      }),
      201,
    );
    expect(decision.kind).toBe('decline');

    const chain = await cardHistory(card.id);
    expect(chain.revisions.map((entry) => entry.seq)).toEqual([1]);
    expect(chain.headRevisionId).toBe(revision1.revisionId);
    expect(chain.revisions[0]?.payload).toEqual(revision1.payload);
    expect(revisionRows(card.id)).toEqual(rowsBefore);

    const closed = (await snapshot()).proposals.find((entry) => entry.id === proposal.id);
    expect(closed?.status).toBe('rejected');
    // The draft itself is untouched: only the lifecycle moved.
    expect(closed?.payload).toEqual(proposal.payload);
  });

  it('a decline that names no proposal still closes the one drafted on the same base', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const proposal = await propose(card.id, { ...briefContent, title: 'v2' }, revision1.revisionId);

    expectStatus(
      await api<Decision>(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
        token: fixture.ownerToken,
        body: {
          objectId: card.id,
          revisionId: revision1.revisionId,
          baseRevisionId: revision1.revisionId,
          kind: 'decline',
          rationale: 'not this one',
        },
      }),
      201,
    );

    const closed = (await snapshot()).proposals.find((entry) => entry.id === proposal.id);
    expect(closed?.status).toBe('rejected');
    expect((await cardHistory(card.id)).revisions).toHaveLength(1);
  });

  it('an approval against a superseded base is 409 and writes no decision and no revision', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      revision1.revisionId,
    );
    const rowsBefore = revisionRows(card.id);

    const response = await api(server, 'POST', `/rooms/${fixture.roomId}/decisions`, {
      token: fixture.ownerToken,
      body: {
        objectId: card.id,
        revisionId: revision2.revisionId,
        baseRevisionId: revision1.revisionId,
        kind: 'approve',
        rationale: 'approved against a base that has moved on',
      },
    });

    expect(response.status).toBe(409);
    const conflict = StaleBaseConflict.parse(response.body);
    expect(conflict.code).toBe('stale-base-revision');
    expect(conflict.objectId).toBe(card.id);
    expect(conflict.baseRevisionId).toBe(revision1.revisionId);
    expect(conflict.currentRevisionId).toBe(revision2.revisionId);

    const trail = await history();
    expect(trail.decisions).toEqual([]);
    expect(trail.revisions.filter((entry) => entry.objectId === card.id)).toHaveLength(2);
    expect(revisionRows(card.id)).toEqual(rowsBefore);
  });
});

describe('restore by appending', () => {
  it('appends a new head whose payload equals the old revision and rewrites no landed row', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      revision1.revisionId,
    );
    const rowsBefore = revisionRows(card.id);
    expect(rowsBefore).toHaveLength(2);

    const restored = expectStatus(
      await api<RestoreResponse>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/cards/${card.id}/restore`,
        {
          token: fixture.ownerToken,
          body: { revisionId: revision1.revisionId, baseRevisionId: revision2.revisionId },
        },
      ),
      201,
    );
    expect(restored.revision.payload).toEqual(revision1.payload);
    expect(restored.revision.seq).toBe(3);
    expect(restored.revision.parentRevisionId).toBe(revision2.revisionId);
    expect(restored.revision.revisionId).not.toBe(revision1.revisionId);
    expect(restored.decision.kind).toBe('restore');
    expect(restored.decision.decidedBy).toEqual({
      kind: 'human',
      sponsorId: fixture.ownerSponsorId,
    });
    expect(restored.card.type === 'brief' && restored.card.title).toBe('Onboarding brief');

    // The chain is contiguous, and the two landed rows are byte-identical.
    const chain = await cardHistory(card.id);
    expect(chain.revisions.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(chain.headRevisionId).toBe(restored.revision.revisionId);
    expect(chain.revisions[2]?.payload).toEqual(revision1.payload);
    const rowsAfter = revisionRows(card.id);
    expect(rowsAfter).toHaveLength(3);
    expect(rowsAfter.slice(0, 2)).toEqual(rowsBefore);

    // The accepted content is the restored one, and the restore is on the record.
    const room = await snapshot();
    const restoredCard = room.cards.find((entry: Card) => entry.id === card.id);
    expect(restoredCard?.type === 'brief' && restoredCard.title).toBe('Onboarding brief');
    expect((await history()).decisions.map((entry) => entry.kind)).toEqual(['restore']);
  });

  it('refuses an agent with 403 human-only-action and writes nothing', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      revision1.revisionId,
    );
    const rowsBefore = revisionRows(card.id);

    const refused = await api(server, 'POST', `/rooms/${fixture.roomId}/cards/${card.id}/restore`, {
      token: fixture.agentToken,
      body: { revisionId: revision1.revisionId, baseRevisionId: revision2.revisionId },
    });
    expect(refused.status).toBe(403);
    const error = asError(refused.body);
    expect(error.type === 'error' && error.message).toContain('human-only-action');
    expect(revisionRows(card.id)).toEqual(rowsBefore);
    expect((await history()).decisions).toEqual([]);
  });

  it('409s on a stale base and writes nothing', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const revision2 = await landRevision(
      card.id,
      { ...briefContent, title: 'Onboarding brief v2' },
      revision1.revisionId,
    );
    const rowsBefore = revisionRows(card.id);

    const response = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/cards/${card.id}/restore`,
      {
        token: fixture.ownerToken,
        body: { revisionId: revision1.revisionId, baseRevisionId: revision1.revisionId },
      },
    );
    expect(response.status).toBe(409);
    const conflict = StaleBaseConflict.parse(response.body);
    expect(conflict.baseRevisionId).toBe(revision1.revisionId);
    expect(conflict.currentRevisionId).toBe(revision2.revisionId);
    expect(revisionRows(card.id)).toEqual(rowsBefore);
    expect((await history()).decisions).toEqual([]);
  });

  it('refuses an unknown revision with 404', async () => {
    const card = await createCard(server, fixture, briefContent);
    const revision1 = await firstRevisionOf(card.id);
    const response = await api(
      server,
      'POST',
      `/rooms/${fixture.roomId}/cards/${card.id}/restore`,
      {
        token: fixture.ownerToken,
        body: { revisionId: 'rev_0000000000000000', baseRevisionId: revision1.revisionId },
      },
    );
    expect(response.status).toBe(404);
  });
});
