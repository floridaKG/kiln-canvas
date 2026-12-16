import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BranchId,
  CherryPickRequest,
  MergeRequestId,
  ObjectId,
  RevisionId,
  RoomId,
  SponsorId,
} from '@kiln/protocol';
import { TrialRaceSurface } from '../canvas/raceAdapter';
import { RoomApi, RoomApiError } from './roomApi';
import { FIXTURE_NOW } from './fixtures';

/**
 * The authority's accept route parses `AcceptMergeBody = z.strictObject({})`: a body
 * with any field, a candidate included, is a 400. The client therefore names only the
 * merge, and a refusal from an agent (403 human-only-action) must surface as itself
 * rather than as a silent success.
 */

const ROOM = RoomId.parse('room_kiln01');
const MERGE_ID = MergeRequestId.parse('mrg_accept01');

function acceptedMerge(): CherryPickRequest {
  return CherryPickRequest.parse({
    id: MERGE_ID,
    roomId: ROOM,
    sourceBranchId: BranchId.parse('brn_source01'),
    sourceObjectId: ObjectId.parse('obj_source01'),
    sourceRevisionId: RevisionId.parse('rev_source01'),
    targetObjectId: ObjectId.parse('obj_target01'),
    targetRevisionId: RevisionId.parse('rev_target01'),
    parts: [{ selector: 'main', granularity: 'section' }],
    candidateRevisionId: RevisionId.parse('rev_promoted01'),
    conflict: 'none',
    status: 'accepted',
    requestedBy: { kind: 'human', sponsorId: SponsorId.parse('spn_alex01') },
    acceptedBy: { kind: 'human', sponsorId: SponsorId.parse('spn_alex01') },
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
  });
}

interface SeenRequest {
  url: string;
  method: string;
  body: unknown;
}

function stubFetch(status: number, body: unknown): SeenRequest[] {
  const seen: SeenRequest[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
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

describe('accepting a synthesized merge names only the merge', () => {
  it('sends an empty body to the accept route and returns the accepted merge', async () => {
    const seen = stubFetch(200, acceptedMerge());
    const api = new RoomApi('http://room.test', ROOM, 'human-token');

    const accepted = await api.acceptMerge(String(MERGE_ID));

    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(`http://room.test/rooms/${ROOM}/merges/${MERGE_ID}/accept`);
    expect(seen[0]?.method).toBe('POST');
    // Strict empty body: no candidate, no content the server would refuse with 400.
    expect(seen[0]?.body).toEqual({});
    expect(accepted.status).toBe('accepted');
    expect(accepted.acceptedBy).toEqual({ kind: 'human', sponsorId: 'spn_alex01' });
    expect(accepted.candidateRevisionId).toBe('rev_promoted01');
  });

  it('sends the same empty body through the race surface accept', async () => {
    const seen = stubFetch(200, acceptedMerge());
    const api = new RoomApi('http://room.test', ROOM, 'human-token');

    const accepted = await new TrialRaceSurface(api).accept(String(MERGE_ID));

    expect(seen).toHaveLength(1);
    expect(seen[0]?.body).toEqual({});
    expect(accepted.status).toBe('accepted');
  });

  it('surfaces an agent refusal (403 human-only-action) instead of a silent success', async () => {
    const seen = stubFetch(403, {
      type: 'error',
      status: 403,
      code: 'forbidden',
      message: 'agent actor cannot merge.approve: human-only-action',
      retryable: false,
    });
    const api = new RoomApi('http://room.test', ROOM, 'agent-token');

    const failure = await api.acceptMerge(String(MERGE_ID)).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(RoomApiError);
    if (!(failure instanceof RoomApiError)) throw new Error('expected a RoomApiError');
    expect(failure.status).toBe(403);
    expect(failure.code).toBe('forbidden');
    expect(failure.message).toContain('human-only-action');
    // The refusal is the server's answer to the same empty-body request.
    expect(seen[0]?.body).toEqual({});
  });
});
