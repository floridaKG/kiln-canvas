import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Branch,
  BranchId,
  CheckRun,
  CherryPickRequest,
  MergeRequestId,
  ObjectId,
  Revision,
  RevisionId,
  RoomId,
  RunId,
  SharedRevisionPayload,
  SponsorId,
  SuiteId,
} from '@kiln/protocol';
import { TrialRaceSurface } from './raceAdapter';
import { RoomApi, RoomApiError } from '../room/roomApi';
import { FIXTURE_NOW } from '../room/fixtures';

/**
 * The synthesize route composes the candidate server-side and measures it with the
 * target's loop suite. The client only names the merge (and optionally the loop);
 * the answer's `merge`, `branch`, `candidateRevisionId`, `revision` and `run` are
 * validated through the protocol schemas before the UI can offer an accept.
 */

const ROOM = RoomId.parse('room_kiln01');
const SOURCE_OBJ = ObjectId.parse('obj_source01');
const TARGET_OBJ = ObjectId.parse('obj_target01');
const SOURCE_REV = RevisionId.parse('rev_source01');
const TARGET_REV = RevisionId.parse('rev_target01');
const CANDIDATE_REV = RevisionId.parse('rev_candidate01');
const BRANCH_ID = BranchId.parse('brn_merge01');
const MERGE_ID = MergeRequestId.parse('mrg_synth01');
const LOOP_ID = 'lop_00001';

function prototypeSource() {
  return {
    html: '<main id="app"><h1>Fused</h1></main>',
    css: '#app { width: 320px; }',
    js: 'console.log("ready");',
  };
}

function mergeRow(status: 'ready' | 'synthesized' | 'accepted', candidateRevisionId: string | null) {
  return CherryPickRequest.parse({
    id: MERGE_ID,
    roomId: ROOM,
    sourceBranchId: BranchId.parse('brn_source01'),
    sourceObjectId: SOURCE_OBJ,
    sourceRevisionId: SOURCE_REV,
    targetObjectId: TARGET_OBJ,
    targetRevisionId: TARGET_REV,
    parts: [{ selector: '#app', granularity: 'section', label: 'whole prototype' }],
    candidateRevisionId,
    conflict: candidateRevisionId === null ? 'conflicted' : 'none',
    status,
    requestedBy: { kind: 'human', sponsorId: SponsorId.parse('spn_alex01') },
    acceptedBy: null,
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
  });
}

function synthesizeResponse(options: { red?: boolean } = {}) {
  const red = options.red === true;
  const merge = mergeRow(red ? 'ready' : 'synthesized', red ? null : CANDIDATE_REV);
  const branch = Branch.parse({
    id: BRANCH_ID,
    roomId: ROOM,
    objectId: TARGET_OBJ,
    name: `merge ${MERGE_ID}`,
    parentRevisionId: TARGET_REV,
    headRevisionId: CANDIDATE_REV,
    createdBy: { kind: 'human', sponsorId: SponsorId.parse('spn_alex01') },
    createdAt: FIXTURE_NOW,
  });
  const revision = Revision.parse({
    revisionId: CANDIDATE_REV,
    objectId: TARGET_OBJ,
    parentRevisionId: TARGET_REV,
    seq: 2,
    author: { kind: 'human', sponsorId: SponsorId.parse('spn_alex01') },
    payload: SharedRevisionPayload.parse({
      type: 'prototype',
      title: 'Merge target',
      source: prototypeSource(),
      viewport: 'desktop',
      checkBar: [
        { kind: 'console-error', checkId: 'chk_synth01', label: 'No console errors', maxErrors: 0 },
      ],
    }),
    createdAt: FIXTURE_NOW,
  });
  const run = CheckRun.parse({
    id: RunId.parse('run_synth01'),
    suiteId: SuiteId.parse('sut_00001'),
    roomId: ROOM,
    objectId: TARGET_OBJ,
    revisionId: CANDIDATE_REV,
    status: red ? 'failed' : 'passed',
    results: [
      {
        checkId: 'chk_synth01',
        status: red ? 'failed' : 'passed',
        exitCode: red ? 1 : 0,
        detail: red ? 'console error at line 1' : 'no console errors',
        durationMs: 2,
      },
    ],
    startedAt: FIXTURE_NOW,
    finishedAt: FIXTURE_NOW,
  });
  return { merge, branch, candidateRevisionId: red ? null : CANDIDATE_REV, revision, run };
}

function acceptedMerge() {
  return CherryPickRequest.parse({
    ...mergeRow('synthesized', CANDIDATE_REV),
    status: 'accepted',
    acceptedBy: { kind: 'human', sponsorId: SponsorId.parse('spn_alex01') },
  });
}

interface SeenRequest {
  url: string;
  method: string;
  body: unknown;
  authorization: string | null;
}

function stubFetch(status: number, body: unknown): SeenRequest[] {
  const seen: SeenRequest[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      authorization: headers.get('authorization'),
    });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  });
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TrialRaceSurface.synthesize calls the authority synthesize route', () => {
  it('posts the merge id with an empty body and returns the parsed response shape', async () => {
    const response = synthesizeResponse();
    const seen = stubFetch(200, response);
    const api = new RoomApi('http://room.test', ROOM, 'human-token');
    const surface = new TrialRaceSurface(api);

    const result = await surface.synthesize({ merge: mergeRow('ready', null) });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(
      `http://room.test/rooms/${ROOM}/merges/${MERGE_ID}/synthesize`,
    );
    expect(seen[0]?.method).toBe('POST');
    expect(seen[0]?.body).toEqual({});
    expect(seen[0]?.authorization).toBe('Bearer human-token');
    expect(result.merge.id).toBe(MERGE_ID);
    expect(result.merge.status).toBe('synthesized');
    expect(result.branch.id).toBe(BRANCH_ID);
    expect(result.candidateRevisionId).toBe(CANDIDATE_REV);
    expect(result.revision.revisionId).toBe(CANDIDATE_REV);
    expect(result.run.status).toBe('passed');
    expect(result.run.results).toHaveLength(1);
  });

  it('names the loop when the caller supplies one', async () => {
    const seen = stubFetch(200, synthesizeResponse());
    const api = new RoomApi('http://room.test', ROOM, 'human-token');
    const surface = new TrialRaceSurface(api);

    await surface.synthesize({ merge: mergeRow('ready', null), loopId: LOOP_ID });

    expect(seen[0]?.body).toEqual({ loopId: LOOP_ID });
  });

  it('returns a red synthesis honestly: no candidate revision, ready merge, failed run', async () => {
    const seen = stubFetch(200, synthesizeResponse({ red: true }));
    const api = new RoomApi('http://room.test', ROOM, 'human-token');
    const surface = new TrialRaceSurface(api);

    const result = await surface.synthesize({ merge: mergeRow('ready', null) });

    expect(seen[0]?.url).toContain(`/merges/${MERGE_ID}/synthesize`);
    expect(result.candidateRevisionId).toBeNull();
    expect(result.merge.candidateRevisionId).toBeNull();
    expect(result.merge.conflict).toBe('conflicted');
    expect(result.run.status).toBe('failed');
  });

  it('surfaces the authority refusal instead of returning a local candidate', async () => {
    stubFetch(400, {
      type: 'error',
      status: 400,
      code: 'invalid',
      message: 'card obj_target01 has no loop, so a candidate has no suite to measure',
      retryable: false,
    });
    const api = new RoomApi('http://room.test', ROOM, 'human-token');
    const surface = new TrialRaceSurface(api);

    const failure = await surface
      .synthesize({ merge: mergeRow('ready', null) })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(RoomApiError);
    if (!(failure instanceof RoomApiError)) throw new Error('expected a RoomApiError');
    expect(failure.status).toBe(400);
    expect(failure.code).toBe('invalid');
    expect(failure.message).toContain('has no loop');
  });

  it('carries the synthesized merge id straight into the accept route', async () => {
    const seen: SeenRequest[] = [];
    const responses = [synthesizeResponse(), acceptedMerge()];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        authorization: headers.get('authorization'),
      });
      return new Response(JSON.stringify(responses.shift()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const api = new RoomApi('http://room.test', ROOM, 'human-token');
    const surface = new TrialRaceSurface(api);

    const synthesized = await surface.synthesize({ merge: mergeRow('ready', null) });
    const accepted = await surface.accept(String(synthesized.merge.id));

    expect(seen.map((request) => request.url)).toEqual([
      `http://room.test/rooms/${ROOM}/merges/${MERGE_ID}/synthesize`,
      `http://room.test/rooms/${ROOM}/merges/${MERGE_ID}/accept`,
    ]);
    expect(seen[1]?.body).toEqual({});
    expect(accepted.status).toBe('accepted');
    expect(accepted.acceptedBy).toEqual({ kind: 'human', sponsorId: 'spn_alex01' });
  });
});
