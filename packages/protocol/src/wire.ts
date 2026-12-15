import { z } from 'zod';
import { Card } from './cards.js';
import { CheckRun } from './checks.js';
import { CommentAnchor, PinComment } from './comments.js';
import { Decision, DecisionKind } from './decisions.js';
import { CausalEdge, StalenessRecord } from './edges.js';
import { ErrorEnvelope } from './errors.js';
import { ActorIdentity, ScopedToken, Sponsor } from './identity.js';
import {
  CommentId,
  LoopId,
  ObjectId,
  RequestId,
  ReviewId,
  RevisionId,
  RoomId,
  RunId,
  SponsorId,
  VariantId,
} from './ids.js';
import {
  AutoresearchLoop,
  LoopStatus,
  Trial,
  TrialOutcome,
  Variant,
} from './loops.js';
import { FiniteNumber, boundedString } from './primitives.js';
import { Proposal, ProposalDraft } from './proposals.js';
import { Revision } from './revisions.js';
import { Room } from './rooms.js';
import { EMPTY_ROOM_STATE, RoomState } from './state.js';

/**
 * Room-wide event sequence. Every server event that changes room state carries
 * one; a client applies an event only when it is newer than what it already has,
 * which is how out-of-order and replayed deltas are dropped.
 */
export const RoomSeq = z.number().int().min(0);
export type RoomSeq = z.infer<typeof RoomSeq>;

/** One participant, as shown in the presence rail. */
export const PresenceEntry = z.strictObject({
  actor: ActorIdentity,
  displayName: boundedString(80),
});
export type PresenceEntry = z.infer<typeof PresenceEntry>;

/** Authoritative room state, sent on join and on any resync request. */
export const RoomSnapshot = z.strictObject({
  roomId: RoomId,
  seq: RoomSeq,
  room: Room,
  sponsors: z.array(Sponsor),
  cards: z.array(Card),
  revisions: z.array(Revision),
  proposals: z.array(Proposal),
  comments: z.array(PinComment),
  edges: z.array(CausalEdge),
  stale: z.array(StalenessRecord),
  decisions: z.array(Decision),
  // The loop surface, complete enough to rebuild the variant tree offline: a loop
  // carries its best score and best variant, a variant carries its direction and
  // parent, and a trial carries the delta it was measured against.
  loops: z.array(AutoresearchLoop),
  variants: z.array(Variant),
  trials: z.array(Trial),
  // The live state a prototype's controls write. It travels in the snapshot so a
  // reconnecting browser rebuilds it without a second round trip; the default keeps a
  // snapshot from an older server (and every existing fixture) parseable.
  state: RoomState.default(EMPTY_ROOM_STATE),
});
export type RoomSnapshot = z.infer<typeof RoomSnapshot>;

/** Per-object change. `move` is the hot path for spatial dragging. */
export const CardDelta = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('upsert'), card: Card }),
  z.strictObject({
    op: z.literal('move'),
    objectId: ObjectId,
    x: FiniteNumber,
    y: FiniteNumber,
    zIndex: z.number().int(),
  }),
  z.strictObject({ op: z.literal('remove'), objectId: ObjectId }),
  z.strictObject({ op: z.literal('stale'), record: StalenessRecord }),
]);
export type CardDelta = z.infer<typeof CardDelta>;

export const RestRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('card.get'), requestId: RequestId, objectId: ObjectId }),
  z.strictObject({ type: z.literal('card.list'), requestId: RequestId, roomId: RoomId }),
  z.strictObject({ type: z.literal('revision.list'), requestId: RequestId, objectId: ObjectId }),
  z.strictObject({ type: z.literal('proposal.create'), requestId: RequestId, draft: ProposalDraft }),
  z.strictObject({
    type: z.literal('review.request'),
    requestId: RequestId,
    objectId: ObjectId,
    revisionId: RevisionId,
    reviewerSponsorId: SponsorId,
    note: z.string().max(1000).optional(),
  }),
  z.strictObject({
    type: z.literal('comment.pin'),
    requestId: RequestId,
    roomId: RoomId,
    anchor: CommentAnchor,
    body: boundedString(4000),
    parentCommentId: CommentId.nullable(),
  }),
  z.strictObject({
    type: z.literal('decision.record'),
    requestId: RequestId,
    objectId: ObjectId,
    revisionId: RevisionId,
    baseRevisionId: RevisionId,
    kind: DecisionKind,
    rationale: boundedString(2000),
  }),
  z.strictObject({ type: z.literal('room.snapshot'), requestId: RequestId, roomId: RoomId }),
]);
export type RestRequest = z.infer<typeof RestRequest>;

export const RestResponse = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('card.get.ok'), requestId: RequestId, card: Card }),
  z.strictObject({ type: z.literal('card.list.ok'), requestId: RequestId, cards: z.array(Card) }),
  z.strictObject({
    type: z.literal('revision.list.ok'),
    requestId: RequestId,
    revisions: z.array(Revision),
  }),
  z.strictObject({ type: z.literal('proposal.create.ok'), requestId: RequestId, proposal: Proposal }),
  z.strictObject({ type: z.literal('review.request.ok'), requestId: RequestId, reviewId: ReviewId }),
  z.strictObject({ type: z.literal('comment.pin.ok'), requestId: RequestId, comment: PinComment }),
  z.strictObject({ type: z.literal('decision.record.ok'), requestId: RequestId, decision: Decision }),
  z.strictObject({ type: z.literal('room.snapshot.ok'), requestId: RequestId, snapshot: RoomSnapshot }),
  z.strictObject({ type: z.literal('error'), requestId: RequestId, error: ErrorEnvelope }),
]);
export type RestResponse = z.infer<typeof RestResponse>;

/**
 * Client→server intents never name an author, a decider or a sequence: the server
 * fills those from the authenticated token, so a client cannot speak for another
 * sponsor or claim an ordering.
 */
export const WsClientIntent = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('client.join'), roomId: RoomId, lastSeq: RoomSeq.optional() }),
  z.strictObject({ type: z.literal('client.leave'), roomId: RoomId }),
  z.strictObject({
    type: z.literal('client.cursor'),
    roomId: RoomId,
    x: FiniteNumber,
    y: FiniteNumber,
  }),
  z.strictObject({
    type: z.literal('client.moveCard'),
    objectId: ObjectId,
    x: FiniteNumber,
    y: FiniteNumber,
    zIndex: z.number().int(),
  }),
  z.strictObject({
    type: z.literal('client.pinComment'),
    roomId: RoomId,
    anchor: CommentAnchor,
    body: boundedString(4000),
    parentCommentId: CommentId.nullable(),
  }),
  z.strictObject({ type: z.literal('client.propose'), draft: ProposalDraft }),
  z.strictObject({
    type: z.literal('client.requestReview'),
    objectId: ObjectId,
    revisionId: RevisionId,
    reviewerSponsorId: SponsorId,
    note: z.string().max(1000).optional(),
  }),
  z.strictObject({
    type: z.literal('client.decide'),
    objectId: ObjectId,
    revisionId: RevisionId,
    baseRevisionId: RevisionId,
    kind: DecisionKind,
    rationale: boundedString(2000),
  }),
  z.strictObject({
    type: z.literal('client.recordTrial'),
    loopId: LoopId,
    variantId: VariantId,
    runId: RunId,
    score: FiniteNumber,
    outcome: TrialOutcome,
  }),
  z.strictObject({ type: z.literal('client.resync'), roomId: RoomId, sinceSeq: RoomSeq }),
]);
export type WsClientIntent = z.infer<typeof WsClientIntent>;

export const WsServerEvent = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('server.session'),
    seq: RoomSeq,
    actor: ActorIdentity,
    sponsor: Sponsor,
    token: ScopedToken,
  }),
  z.strictObject({ type: z.literal('server.snapshot'), seq: RoomSeq, snapshot: RoomSnapshot }),
  z.strictObject({
    type: z.literal('server.presence'),
    seq: RoomSeq,
    change: z.enum(['join', 'leave']),
    entry: PresenceEntry,
  }),
  z.strictObject({ type: z.literal('server.cardDelta'), seq: RoomSeq, delta: CardDelta }),
  z.strictObject({ type: z.literal('server.revisionLanded'), seq: RoomSeq, revision: Revision }),
  z.strictObject({ type: z.literal('server.proposalCreated'), seq: RoomSeq, proposal: Proposal }),
  z.strictObject({ type: z.literal('server.commentPinned'), seq: RoomSeq, comment: PinComment }),
  z.strictObject({ type: z.literal('server.trialRecorded'), seq: RoomSeq, trial: Trial }),
  z.strictObject({ type: z.literal('server.variantCreated'), seq: RoomSeq, variant: Variant }),
  z.strictObject({
    type: z.literal('server.loopUpdated'),
    seq: RoomSeq,
    loopId: LoopId,
    bestScore: FiniteNumber.nullable(),
    bestVariantId: VariantId.nullable(),
    // The delta of the trial that just landed, so a live client can place it on the
    // loop's sparkline without waiting for a snapshot. Null when no trial landed.
    scoreDelta: FiniteNumber.nullable(),
    iterationsUsed: z.number().int().min(0),
    status: LoopStatus,
  }),
  z.strictObject({ type: z.literal('server.checkRunRecorded'), seq: RoomSeq, run: CheckRun }),
  z.strictObject({ type: z.literal('server.error'), seq: RoomSeq, error: ErrorEnvelope }),
]);
export type WsServerEvent = z.infer<typeof WsServerEvent>;

/**
 * True when an event's sequence is ahead of the last one this client applied. The
 * client drops anything else, which makes replayed and out-of-order deltas no-ops.
 */
export function isNewerSequence(lastApplied: RoomSeq, incoming: RoomSeq): boolean {
  return incoming > lastApplied;
}
