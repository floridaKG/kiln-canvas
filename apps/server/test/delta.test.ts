import { afterEach, describe, expect, it } from 'vitest';
import type { KitManifest, PullAcceptedOutput } from '@kiln/protocol';
import type { ApprovalQueue, CardHistoryResponse } from '../src/schemas.ts';
import { api, bootstrapRoom, createCard, expectStatus, startServer, type TestServer } from './helpers.ts';

/**
 * L14c-5: pulling the kit again does not mean starting over. The pull answers a manifest
 * of the accepted revisions it represents, and a pull that passes that manifest back gets
 * only the cards that moved — plus a changelog saying from what to what, who accepted it
 * and how. A manifest that cannot be honoured is refused by name, never answered with
 * everything, because a full pull where a delta was asked for overwrites the caller's work.
 */

const servers: TestServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function newServer(): Promise<TestServer> {
  const server = await startServer();
  servers.push(server);
  return server;
}

function prototypeContent(title: string, marker = '') {
  return {
    type: 'prototype',
    title,
    source: {
      html: `<main id="app"><h1>${title}</h1>${marker === '' ? '' : `<p>${marker}</p>`}</main>`,
      css: 'body { margin: 0; }',
      js: '',
    },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
    ],
  };
}

function briefContent(title: string) {
  return {
    type: 'brief',
    title,
    bodyMarkdown: `# ${title}\n\nThe accepted brief.`,
    goals: [],
    constraints: [],
    openQuestions: [],
  };
}

function pull(server: TestServer, roomId: string, token: string, since?: unknown) {
  const query = since === undefined ? '' : `?since=${encodeURIComponent(JSON.stringify(since))}`;
  return api<PullAcceptedOutput>(server, 'GET', `/rooms/${roomId}/export${query}`, { token });
}

/** The room authority always sends a manifest; the contract only makes it optional. */
function manifestOf(answer: PullAcceptedOutput): KitManifest {
  if (answer.manifest === undefined) throw new Error('the room authority answered no manifest');
  return answer.manifest;
}

function rawPull(server: TestServer, roomId: string, token: string, since: string) {
  return api<{ code: string; message: string }>(
    server,
    'GET',
    `/rooms/${roomId}/export?since=${encodeURIComponent(since)}`,
    { token },
  );
}

async function headOf(server: TestServer, roomId: string, objectId: string, token: string): Promise<string> {
  const history = expectStatus(
    await api<CardHistoryResponse>(server, 'GET', `/rooms/${roomId}/cards/${objectId}/history`, { token }),
    200,
  );
  if (history.headRevisionId === null) throw new Error(`card ${objectId} has no head revision`);
  return history.headRevisionId;
}

describe('the kit carries a manifest', () => {
  it('a first pull answers every accepted card and a sorted manifest', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const prototype = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const brief = await createCard(server, fixture, briefContent('Checkout brief'), {
      x: 500,
      y: 80,
      zIndex: 2,
    });

    const answer = expectStatus(await pull(server, fixture.roomId, fixture.ownerToken), 200);
    expect(answer.kit.prototypes.map((entry) => entry.objectId)).toEqual([prototype.id]);
    expect(answer.changelog).toEqual([]);
    expect(manifestOf(answer).roomId).toBe(fixture.roomId);
    expect(manifestOf(answer).entries.map((entry) => entry.objectId)).toEqual(
      [prototype.id, brief.id].sort((a, b) => a.localeCompare(b)),
    );
    const prototypeEntry = manifestOf(answer).entries.find((entry) => entry.objectId === prototype.id);
    expect(prototypeEntry?.revisionId).toBe(
      await headOf(server, fixture.roomId, prototype.id, fixture.ownerToken),
    );
  });
});

describe('a pull since a manifest returns only what moved', () => {
  it('returns the one card that changed, with a changelog naming from, to and who accepted it', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const prototype = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const brief = await createCard(server, fixture, briefContent('Checkout brief'), {
      x: 500,
      y: 80,
      zIndex: 2,
    });
    const first = expectStatus(await pull(server, fixture.roomId, fixture.ownerToken), 200);
    const firstHead = await headOf(server, fixture.roomId, prototype.id, fixture.ownerToken);

    // A member proposes a new prototype revision; the owner clears it from the queue,
    // which is the path that records a decision with an origin.
    const proposed = expectStatus(
      await api<{ id: string }>(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
        token: fixture.memberToken,
        body: {
          draft: {
            objectId: prototype.id,
            baseRevisionId: firstHead,
            payload: prototypeContent('Checkout mock v2', 'PRIVATE-DRAFT-COPY'),
          },
          origin: { kind: 'direct' },
        },
      }),
      201,
    );
    const queue = expectStatus(
      await api<ApprovalQueue>(server, 'GET', `/rooms/${fixture.roomId}/approvals`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    expect(queue.entries.map((entry) => entry.proposal.id)).toContain(proposed.id);
    const accepted = expectStatus(
      await api<{ accepted: readonly { revision: { revisionId: string } }[] }>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/approvals/accept`,
        { token: fixture.ownerToken, body: { proposalIds: [proposed.id] } },
      ),
      200,
    );
    const acceptedRevision = accepted.accepted[0]?.revision.revisionId ?? '';

    const delta = expectStatus(
      await pull(server, fixture.roomId, fixture.ownerToken, manifestOf(first)),
      200,
    );
    // Only the prototype is in the files: the brief did not move.
    expect(delta.kit.prototypes.map((entry) => entry.objectId)).toEqual([prototype.id]);
    expect(delta.kit.prototypes[0]?.revisionId).toBe(acceptedRevision);
    expect(delta.kit.prototypes[0]?.source.html).toContain('Checkout mock v2');
    expect(delta.kit.specMarkdown).not.toContain('Checkout brief');
    // The changelog names the move, the human who accepted it and how they did it.
    expect(delta.changelog).toHaveLength(1);
    const entry = delta.changelog[0];
    expect(entry?.objectId).toBe(prototype.id);
    expect(entry?.fromRevisionId).toBe(firstHead);
    expect(entry?.toRevisionId).toBe(acceptedRevision);
    expect(entry?.acceptedBy).toBe(fixture.ownerSponsorId);
    expect(entry?.origin).toBe('approval-queue');
    expect(entry?.decisionId).not.toBeNull();
    // The new manifest is the whole room again, and the brief's entry is unchanged.
    expect(manifestOf(delta).entries).toHaveLength(manifestOf(first).entries.length);
    const briefBefore = manifestOf(first).entries.find((candidate) => candidate.objectId === brief.id);
    const briefAfter = manifestOf(delta).entries.find((candidate) => candidate.objectId === brief.id);
    expect(briefAfter?.revisionId).toBe(briefBefore?.revisionId);
  });

  it('a second pull with the fresh manifest is empty, with no changelog', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const prototype = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const first = expectStatus(await pull(server, fixture.roomId, fixture.ownerToken), 200);
    const second = expectStatus(
      await pull(server, fixture.roomId, fixture.ownerToken, manifestOf(first)),
      200,
    );
    expect(second.kit.prototypes).toEqual([]);
    expect(second.kit.tasks).toEqual([]);
    expect(second.changelog).toEqual([]);
    expect(manifestOf(second).entries).toEqual(manifestOf(first).entries);
    expect(second.kit.prototypes.some((entry) => entry.objectId === prototype.id)).toBe(false);
  });
});

describe('a manifest that cannot be honoured is refused by name', () => {
  it('refuses malformed JSON, a non-manifest, an unknown revision and another room', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    await createCard(server, fixture, prototypeContent('Checkout mock'));
    const other = await bootstrapRoom(server, 'Another room');
    await createCard(server, other, prototypeContent('Other mock'));
    const first = expectStatus(await pull(server, fixture.roomId, fixture.ownerToken), 200);
    const foreign = expectStatus(await pull(server, other.roomId, other.ownerToken), 200);

    const malformed = await rawPull(server, fixture.roomId, fixture.ownerToken, '{not json');
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe('manifest-invalid');

    const notAManifest = await rawPull(
      server,
      fixture.roomId,
      fixture.ownerToken,
      JSON.stringify({ hello: 'world' }),
    );
    expect(notAManifest.status).toBe(400);
    expect(notAManifest.body.code).toBe('manifest-invalid');

    const unknownRevision = await rawPull(
      server,
      fixture.roomId,
      fixture.ownerToken,
      JSON.stringify({
        roomId: fixture.roomId,
        entries: [{ objectId: manifestOf(first).entries[0]?.objectId, revisionId: 'rev_0000000000000000' }],
      }),
    );
    expect(unknownRevision.status).toBe(400);
    expect(unknownRevision.body.code).toBe('manifest-unknown-revision');
    expect(unknownRevision.body.message).toContain('rev_0000000000000000');

    const foreignAnswer = await pull(server, fixture.roomId, fixture.ownerToken, manifestOf(foreign));
    expect(foreignAnswer.status).toBe(403);
    expect((foreignAnswer.body as unknown as { code: string }).code).toBe('manifest-foreign-room');

    // None of those refusals wrote anything: the room still pulls the same manifest.
    const after = expectStatus(await pull(server, fixture.roomId, fixture.ownerToken), 200);
    expect(manifestOf(after).entries).toEqual(manifestOf(first).entries);
  });
});

describe('the delta leaks nothing', () => {
  it('carries no private draft string and no superseded revision', async () => {
    const server = await newServer();
    const fixture = await bootstrapRoom(server);
    const prototype = await createCard(server, fixture, prototypeContent('Checkout mock'));
    const first = expectStatus(await pull(server, fixture.roomId, fixture.ownerToken), 200);
    const head = await headOf(server, fixture.roomId, prototype.id, fixture.ownerToken);

    // A proposal that is never accepted, carrying a string that must not travel.
    expectStatus(
      await api<{ id: string }>(server, 'POST', `/rooms/${fixture.roomId}/proposals`, {
        token: fixture.memberToken,
        body: {
          draft: {
            objectId: prototype.id,
            baseRevisionId: head,
            payload: prototypeContent('Never accepted', 'PRIVATE-DRAFT-COPY'),
          },
          origin: { kind: 'direct' },
        },
      }),
      201,
    );

    const delta = expectStatus(
      await pull(server, fixture.roomId, fixture.ownerToken, first.manifest),
      200,
    );
    expect(delta.changelog).toEqual([]);
    const serialized = JSON.stringify(delta);
    expect(serialized).not.toContain('PRIVATE-DRAFT-COPY');
    expect(serialized).not.toContain('Never accepted');
    // And the manifest it answers is still the accepted state, not the draft.
    expect(manifestOf(delta).entries).toEqual(manifestOf(first).entries);
  });
});
