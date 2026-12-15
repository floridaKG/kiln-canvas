import { describe, expect, it } from 'vitest';
import {
  RestRequest,
  RestResponse,
  type RoomSnapshot as Snapshot,
  WsClientIntent,
  WsServerEvent,
  isNewerSequence,
} from '../src/index.js';
import {
  OBJ_PROTO,
  REV_2,
  REV_3,
  REQ_1,
  ROOM,
  SPN_ALEX,
  VARIANT_1,
  alexAgentToken,
  alexHuman,
  alexSponsor,
  briefCard,
  checkRun,
  childVariant,
  comment,
  decision,
  driveEdge,
  keptTrial,
  loop,
  mayaSponsor,
  proposal,
  prototypeCard,
  prototypeContent,
  tasksCard,
  room,
  revision1,
  revision2,
  revision3,
  variant,
} from './fixtures.js';

const snapshot: Snapshot = {
  roomId: ROOM,
  seq: 7,
  room,
  sponsors: [alexSponsor, mayaSponsor],
  cards: [briefCard, prototypeCard, tasksCard],
  revisions: [revision1, revision2, revision3],
  proposals: [proposal],
  comments: [comment],
  edges: [driveEdge],
  stale: [],
  decisions: [decision],
  loops: [loop],
  variants: [variant, childVariant],
  trials: [keptTrial],
  // No prototype control has written state in this fixture.
  state: { stateSeq: 0, entries: {} },
};

describe('wire envelopes', () => {
  it('parses an authoritative snapshot for reconnect recovery', () => {
    const parsed = WsServerEvent.parse({ type: 'server.snapshot', seq: 7, snapshot });
    expect(parsed.type).toBe('server.snapshot');
  });

  it('parses every server event kind the realtime surface emits', () => {
    const events = [
      { type: 'server.session', seq: 1, actor: alexHuman, sponsor: alexSponsor, token: alexAgentToken },
      { type: 'server.presence', seq: 2, change: 'join', entry: { actor: alexHuman, displayName: 'Alex' } },
      { type: 'server.cardDelta', seq: 3, delta: { op: 'move', objectId: OBJ_PROTO, x: 10, y: 12, zIndex: 3 } },
      { type: 'server.revisionLanded', seq: 4, revision: revision2 },
      { type: 'server.proposalCreated', seq: 5, proposal },
      { type: 'server.commentPinned', seq: 6, comment },
      { type: 'server.trialRecorded', seq: 7, trial: keptTrial },
      { type: 'server.variantCreated', seq: 8, variant },
      {
        type: 'server.loopUpdated',
        seq: 9,
        loopId: loop.id,
        bestScore: 0.92,
        bestVariantId: VARIANT_1,
        scoreDelta: 0.25,
        iterationsUsed: 2,
        status: 'running',
      },
      { type: 'server.checkRunRecorded', seq: 10, run: checkRun },
      { type: 'server.snapshot', seq: 11, snapshot },
    ];
    for (const event of events) expect(WsServerEvent.parse(event).type).toBe(event.type);
  });

  it('carries the variant tree in a snapshot so a reconnect can rebuild it', () => {
    const parsed = WsServerEvent.parse({ type: 'server.snapshot', seq: 7, snapshot });
    if (parsed.type !== 'server.snapshot') throw new Error('expected a snapshot event');
    expect(parsed.snapshot.loops.map((entry) => entry.id)).toEqual([loop.id]);
    expect(parsed.snapshot.loops[0]?.bestVariantId).toBe(VARIANT_1);
    expect(parsed.snapshot.variants.map((entry) => entry.parentVariantId)).toEqual([null, VARIANT_1]);
    expect(parsed.snapshot.variants[1]?.direction.label).toBe('tighter-hero');
    expect(parsed.snapshot.trials.map((entry) => entry.scoreDelta)).toEqual([0.25]);
  });

  it('rejects a variantCreated event that carries a self-parented variant', () => {
    expect(
      WsServerEvent.safeParse({
        type: 'server.variantCreated',
        seq: 3,
        variant: { ...variant, parentVariantId: variant.id },
      }).success,
    ).toBe(false);
  });

  it('rejects a loop update that claims a negative iteration count', () => {
    expect(
      WsServerEvent.safeParse({
        type: 'server.loopUpdated',
        seq: 3,
        loopId: loop.id,
        bestScore: 1,
        bestVariantId: VARIANT_1,
        scoreDelta: 0,
        iterationsUsed: -1,
        status: 'running',
      }).success,
    ).toBe(false);
  });

  it('parses every client intent kind', () => {
    const intents = [
      { type: 'client.join', roomId: ROOM },
      { type: 'client.leave', roomId: ROOM },
      { type: 'client.cursor', roomId: ROOM, x: 1.5, y: 2.5 },
      { type: 'client.moveCard', objectId: OBJ_PROTO, x: 10, y: 12, zIndex: 3 },
      {
        type: 'client.pinComment',
        roomId: ROOM,
        anchor: { x: 4, y: 6, objectId: OBJ_PROTO, revisionId: REV_2 },
        body: 'Looks tight here.',
        parentCommentId: null,
      },
      {
        type: 'client.propose',
        draft: { objectId: OBJ_PROTO, baseRevisionId: REV_2, payload: prototypeContent },
      },
      {
        type: 'client.requestReview',
        objectId: OBJ_PROTO,
        revisionId: REV_2,
        reviewerSponsorId: SPN_ALEX,
        note: 'Green checks, ready for eyes.',
      },
      {
        type: 'client.decide',
        objectId: OBJ_PROTO,
        revisionId: REV_2,
        baseRevisionId: REV_2,
        kind: 'approve',
        rationale: 'Checks are green.',
      },
      {
        type: 'client.recordTrial',
        loopId: 'lop_0001',
        variantId: 'var_0001',
        runId: 'run_0001',
        score: 0.92,
        outcome: { outcome: 'discard' },
      },
      { type: 'client.resync', roomId: ROOM, sinceSeq: 3 },
    ];
    for (const intent of intents) expect(WsClientIntent.parse(intent).type).toBe(intent.type);
  });

  it('drops a stale or out-of-order delta', () => {
    const delta = WsServerEvent.parse({
      type: 'server.cardDelta',
      seq: 9,
      delta: { op: 'move', objectId: OBJ_PROTO, x: 10, y: 12, zIndex: 3 },
    });
    expect(isNewerSequence(9, delta.seq)).toBe(false);
    expect(isNewerSequence(9, 8)).toBe(false);
    expect(isNewerSequence(9, 10)).toBe(true);
  });

  it('rejects a negative room sequence', () => {
    expect(
      WsServerEvent.safeParse({
        type: 'server.cardDelta',
        seq: -1,
        delta: { op: 'move', objectId: OBJ_PROTO, x: 10, y: 12, zIndex: 3 },
      }).success,
    ).toBe(false);
  });

  it('rejects a client intent that names its own author or decider', () => {
    expect(
      WsClientIntent.safeParse({
        type: 'client.propose',
        draft: { objectId: OBJ_PROTO, baseRevisionId: REV_2, payload: prototypeContent },
        author: { kind: 'agent', sponsorId: SPN_ALEX, agentSessionId: 'ags_alex' },
      }).success,
    ).toBe(false);
    expect(
      WsClientIntent.safeParse({
        type: 'client.decide',
        objectId: OBJ_PROTO,
        revisionId: REV_2,
        baseRevisionId: REV_2,
        kind: 'approve',
        rationale: 'Trying to self-approve.',
        decidedBy: { kind: 'human', sponsorId: SPN_ALEX },
      }).success,
    ).toBe(false);
  });

  it('parses REST request and response envelopes', () => {
    expect(RestRequest.parse({ type: 'card.get', requestId: REQ_1, objectId: OBJ_PROTO }).type).toBe(
      'card.get',
    );

    const response = RestResponse.parse({
      type: 'error',
      requestId: REQ_1,
      error: {
        type: 'conflict',
        status: 409,
        code: 'stale-base-revision',
        objectId: OBJ_PROTO,
        baseRevisionId: REV_2,
        currentRevisionId: REV_3,
        message: 'the base revision is no longer current',
      },
    });
    expect(response.type).toBe('error');
    expect(
      RestRequest.safeParse({ type: 'card.delete', requestId: REQ_1, objectId: OBJ_PROTO }).success,
    ).toBe(false);
  });

  it('rejects an event type outside the union', () => {
    expect(WsServerEvent.safeParse({ type: 'server.announce', seq: 1, message: 'hi' }).success).toBe(
      false,
    );
  });
});
