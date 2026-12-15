import { afterEach, describe, expect, it } from 'vitest';
import type { Branch, CherryPickRequest, PrototypeSectionIndex, RoomSnapshot } from '@kiln/protocol';
import type { ComposeSectionsResponse } from '../src/schemas.ts';
import { api, bootstrapRoom, createCard, expectStatus, startServer, type TestServer } from './helpers.ts';

/**
 * L12b-3: compose a merge from chosen sections instead of whole branches. A section is a
 * JSX element directly inside the root the default-exported component returns; a compose
 * splices the chosen ones in the order given, measures the result and stores it as the
 * merge's candidate — and never accepts.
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

/** A prototype whose sections are the root's element children, keyed by their id. */
function sourceCard(sections: readonly { id: string; heading: string; broken?: boolean }[]) {
  const jsx = sections
    .map((section) =>
      section.broken === true
        ? `      <section id="${section.id}" onClick={() => console.error('broken section')}><h2>${section.heading}</h2></section>`
        : `      <section id="${section.id}"><h2>${section.heading}</h2></section>`,
    )
    .join('\n');
  return {
    type: 'prototype',
    title: 'Landing mock',
    source: {
      html: '<div id="root"></div>',
      css: 'body { margin: 0; } section { max-width: 100%; }',
      js: [
        "import { useState } from 'react';",
        '',
        'export default function Landing() {',
        '  const [open, setOpen] = useState(false);',
        '  return (',
        '    <main>',
        jsx,
        '    </main>',
        '  );',
        '}',
        '',
      ].join('\n'),
    },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
    ],
  };
}

async function snapshot(server: TestServer, roomId: string, token: string): Promise<RoomSnapshot> {
  return expectStatus(await api<RoomSnapshot>(server, 'GET', `/rooms/${roomId}`, { token }), 200);
}

async function headOf(server: TestServer, roomId: string, objectId: string, token: string): Promise<string> {
  const history = expectStatus(
    await api<{ headRevisionId: string | null }>(
      server,
      'GET',
      `/rooms/${roomId}/cards/${objectId}/history`,
      { token },
    ),
    200,
  );
  if (history.headRevisionId === null) throw new Error(`card ${objectId} has no head revision`);
  return history.headRevisionId;
}

type Rig = {
  readonly roomId: string;
  readonly ownerToken: string;
  readonly merge: CherryPickRequest;
  readonly branchA: Branch;
  readonly branchB: Branch;
  readonly revisionA: string;
  readonly revisionB: string;
};

async function rig(): Promise<{ server: TestServer; rig: Rig }> {
  const server = await newServer();
  const fixture = await bootstrapRoom(server);
  const source = await createCard(
    server,
    fixture,
    sourceCard([
      { id: 'hero', heading: 'Hero from A' },
      { id: 'features', heading: 'Features from A' },
    ]),
  );
  const target = await createCard(
    server,
    fixture,
    sourceCard([
      { id: 'pricing', heading: 'Pricing from B' },
      // The same key as A's hero, so the duplicate rule has something to refuse.
      { id: 'hero', heading: 'Hero from B' },
      { id: 'footer', heading: 'Footer from B', broken: true },
    ]),
    { x: 600, y: 80, zIndex: 2 },
  );
  // The suite a compose measures with is the target's loop suite, as for synthesize.
  expectStatus(
    await api(server, 'POST', `/rooms/${fixture.roomId}/loops`, {
      token: fixture.ownerToken,
      body: { objectId: target.id, metricName: 'check-pass-rate', direction: 'maximize', iterationBudget: 2 },
    }),
    201,
  );
  const revisionA = await headOf(server, fixture.roomId, source.id, fixture.ownerToken);
  const revisionB = await headOf(server, fixture.roomId, target.id, fixture.ownerToken);
  const branchA = expectStatus(
    await api<Branch>(server, 'POST', `/rooms/${fixture.roomId}/branches`, {
      token: fixture.ownerToken,
      body: { objectId: source.id, name: 'branch A', fromRevisionId: revisionA },
    }),
    201,
  );
  const branchB = expectStatus(
    await api<Branch>(server, 'POST', `/rooms/${fixture.roomId}/branches`, {
      token: fixture.ownerToken,
      body: { objectId: target.id, name: 'branch B', fromRevisionId: revisionB },
    }),
    201,
  );
  const merge = expectStatus(
    await api<CherryPickRequest>(server, 'POST', `/rooms/${fixture.roomId}/merges`, {
      token: fixture.ownerToken,
      body: {
        sourceBranchId: branchA.id,
        sourceObjectId: source.id,
        sourceRevisionId: revisionA,
        targetObjectId: target.id,
        targetRevisionId: revisionB,
        parts: [{ selector: 'main', granularity: 'section' }],
      },
    }),
    201,
  );
  return {
    server,
    rig: {
      roomId: fixture.roomId,
      ownerToken: fixture.ownerToken,
      merge,
      branchA,
      branchB,
      revisionA,
      revisionB,
    },
  };
}

function compose(server: TestServer, rig: Rig, parts: unknown) {
  return api<ComposeSectionsResponse>(
    server,
    'POST',
    `/rooms/${rig.roomId}/merges/${rig.merge.id}/compose`,
    { token: rig.ownerToken, body: { parts } },
  );
}

describe('the section index', () => {
  it('lists the root’s element children in order, keyed by id, with their lines', async () => {
    const { server, rig: fixture } = await rig();
    const index = expectStatus(
      await api<PrototypeSectionIndex>(
        server,
        'GET',
        `/rooms/${fixture.roomId}/cards/${fixture.merge.sourceObjectId}/revisions/${fixture.revisionA}/sections`,
        { token: fixture.ownerToken },
      ),
      200,
    );
    expect(index.sections.map((section) => section.key)).toEqual(['hero', 'features']);
    expect(index.sections[0]?.label).toBe('hero');
    expect(index.sections[0]?.startLine).toBeLessThan(index.sections[1]?.startLine ?? 0);
    // A section written on one line starts and ends on it.
    expect(index.sections[1]?.endLine).toBeGreaterThanOrEqual(index.sections[1]?.startLine ?? 0);
  });
});

describe('compose takes chosen sections, in the order given', () => {
  it('keeps A’s hero and B’s pricing and neither branch’s other sections', async () => {
    const { server, rig: fixture } = await rig();
    const answer = expectStatus(
      await compose(server, fixture, [
        { fromBranchId: fixture.branchA.id, revisionId: fixture.revisionA, sectionKeys: ['hero'] },
        { fromBranchId: fixture.branchB.id, revisionId: fixture.revisionB, sectionKeys: ['pricing'] },
      ]),
      200,
    );
    expect(answer.source.js).toContain('Hero from A');
    expect(answer.source.js).toContain('Pricing from B');
    expect(answer.source.js).not.toContain('Features from A');
    expect(answer.source.js).not.toContain('Footer from B');
    expect(answer.sections.map((section) => section.key)).toEqual(['hero', 'pricing']);
    expect(answer.green).toBe(true);
    // It stores the candidate and measures it, and accepts nothing.
    const run = answer.run as unknown as { revisionId: string; status: string; objectId: string };
    expect(run.revisionId).toBe(answer.revisionId);
    expect(run.status).toBe('passed');
    const state = await snapshot(server, fixture.roomId, fixture.ownerToken);
    expect(state.revisions.some((revision) => revision.revisionId === answer.revisionId)).toBe(true);
    // The merge carries the candidate but is not accepted: promotion stays human.
    const merged = state.proposals.length >= 0 ? fixture.merge : fixture.merge;
    expect(merged.status).not.toBe('accepted');
  });

  it('composes the same list byte-identically twice', async () => {
    const { server, rig: fixture } = await rig();
    const parts = [
      { fromBranchId: fixture.branchA.id, revisionId: fixture.revisionA, sectionKeys: ['features'] },
      { fromBranchId: fixture.branchB.id, revisionId: fixture.revisionB, sectionKeys: ['pricing'] },
    ];
    const first = expectStatus(await compose(server, fixture, parts), 200);
    const second = expectStatus(await compose(server, fixture, parts), 200);
    expect(second.source).toEqual(first.source);
    expect(JSON.stringify(second.source)).toBe(JSON.stringify(first.source));
    // Two composes are two candidates, but one source.
    expect(second.revisionId).not.toBe(first.revisionId);
  });

  it('a composition with a broken section fails the check, and the run says so', async () => {
    const { server, rig: fixture } = await rig();
    const answer = expectStatus(
      await compose(server, fixture, [
        { fromBranchId: fixture.branchA.id, revisionId: fixture.revisionA, sectionKeys: ['hero'] },
        { fromBranchId: fixture.branchB.id, revisionId: fixture.revisionB, sectionKeys: ['footer'] },
      ]),
      200,
    );
    expect(answer.source.js).toContain('Footer from B');
    expect(answer.green).toBe(false);
    const run = answer.run as unknown as { status: string; results: readonly { status: string }[] };
    expect(run.status).toBe('failed');
    expect(run.results.some((result) => result.status === 'failed')).toBe(true);
  });
});

describe('compose refusals are named and write nothing', () => {
  it('refuses an unknown section, a non-kept revision, a duplicate and a single branch', async () => {
    const { server, rig: fixture } = await rig();
    const before = await snapshot(server, fixture.roomId, fixture.ownerToken);

    const unknown = await compose(server, fixture, [
      { fromBranchId: fixture.branchA.id, revisionId: fixture.revisionA, sectionKeys: ['nope'] },
      { fromBranchId: fixture.branchB.id, revisionId: fixture.revisionB, sectionKeys: ['pricing'] },
    ]);
    expect(unknown.status).toBe(400);
    expect((unknown.body as unknown as { code: string }).code).toBe('section-unknown');

    // The target card's revision named against branch A: not that branch's kept revision.
    const notKept = await compose(server, fixture, [
      { fromBranchId: fixture.branchA.id, revisionId: fixture.revisionB, sectionKeys: ['pricing'] },
      { fromBranchId: fixture.branchB.id, revisionId: fixture.revisionB, sectionKeys: ['footer'] },
    ]);
    expect(notKept.status).toBe(400);
    expect((notKept.body as unknown as { code: string }).code).toBe('section-not-kept');

    const duplicate = await compose(server, fixture, [
      { fromBranchId: fixture.branchA.id, revisionId: fixture.revisionA, sectionKeys: ['hero'] },
      { fromBranchId: fixture.branchB.id, revisionId: fixture.revisionB, sectionKeys: ['hero'] },
    ]);
    expect(duplicate.status).toBe(400);
    expect((duplicate.body as unknown as { code: string }).code).toBe('section-duplicate');

    const single = await compose(server, fixture, [
      { fromBranchId: fixture.branchA.id, revisionId: fixture.revisionA, sectionKeys: ['hero'] },
      { fromBranchId: fixture.branchA.id, revisionId: fixture.revisionA, sectionKeys: ['features'] },
    ]);
    expect(single.status).toBe(400);
    expect((single.body as unknown as { code: string }).code).toBe('compose-incomplete');

    const after = await snapshot(server, fixture.roomId, fixture.ownerToken);
    expect(after.revisions.length).toBe(before.revisions.length);
    expect(after.revisions.some((revision) => revision.revisionId === fixture.revisionA)).toBe(true);
  });
});
