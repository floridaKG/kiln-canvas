import { z } from 'zod';
import { ActorIdentity } from './identity.js';
import {
  EdgeId,
  ObjectId,
  ProposalId,
  ReviewId,
  RevisionId,
  RoomId,
  SponsorId,
} from './ids.js';
import { IsoDateTime, boundedString } from './primitives.js';
import { ProposalOrigin } from './proposals.js';

/**
 * What one sponsor must act on, and nothing else. Every entry names the exact
 * revision it is about, so a client never has to guess which head was current when
 * the item appeared.
 *
 * The promotion kind says "human" in its own name. Promotion is a human act in this
 * system, so an agent token asks the same question for the sponsor it acts for and
 * gets the same entries: it sees the proposal it cannot decide rather than being told
 * nothing is pending. Reporting an entry the caller cannot act on is honest;
 * omitting it is not.
 */
export const AttentionEntryKind = z.enum([
  'review-awaiting-verdict',
  'stale-card',
  'stale-proposal',
  'proposal-awaiting-human-decision',
]);
export type AttentionEntryKind = z.infer<typeof AttentionEntryKind>;

/**
 * A revision-pinned review request waiting for the named reviewer: either not yet
 * answered, or answered with findings the author has to act on.
 */
const ReviewAwaitingVerdict = z.strictObject({
  kind: z.literal('review-awaiting-verdict'),
  objectId: ObjectId,
  /** The revision under review, not the card's head: the verdict is about this one. */
  revisionId: RevisionId,
  reviewId: ReviewId,
  verdict: z.enum(['pending', 'changes_suggested']),
  requestedBy: ActorIdentity,
  createdAt: IsoDateTime,
});

/** A card the sponsor owns whose causal source has moved past the edge's revision. */
const StaleCard = z.strictObject({
  kind: z.literal('stale-card'),
  objectId: ObjectId,
  /** The card's own head, which is the base a forward-ripple proposal pins to. */
  revisionId: RevisionId,
  edgeId: EdgeId,
  sourceObjectId: ObjectId,
  staleSinceRevisionId: RevisionId,
  detectedAt: IsoDateTime,
});

/**
 * An open proposal whose base revision is no longer the object's head: the room moved
 * under it, so it cannot be decided as it stands. It appears in its author's inbox
 * with both revisions and a reason, because the author is the one who can re-base it.
 */
const StaleProposal = z.strictObject({
  kind: z.literal('stale-proposal'),
  objectId: ObjectId,
  /** The base the proposal was drafted on, which the head has moved past. */
  revisionId: RevisionId,
  proposalId: ProposalId,
  baseRevisionId: RevisionId,
  headRevisionId: RevisionId,
  author: ActorIdentity,
  origin: ProposalOrigin,
  reason: boundedString(300),
  detectedAt: IsoDateTime,
});

/** An open proposal on a card the sponsor owns, waiting for a human decision. */
const ProposalAwaitingHumanDecision = z.strictObject({
  kind: z.literal('proposal-awaiting-human-decision'),
  objectId: ObjectId,
  /** The revision the proposal was based on, which is what a decision names. */
  revisionId: RevisionId,
  proposalId: ProposalId,
  origin: ProposalOrigin,
  author: ActorIdentity,
  createdAt: IsoDateTime,
});

export const AttentionEntry = z.discriminatedUnion('kind', [
  ReviewAwaitingVerdict,
  StaleCard,
  StaleProposal,
  ProposalAwaitingHumanDecision,
]);
export type AttentionEntry = z.infer<typeof AttentionEntry>;

/**
 * The answer to "what needs my attention". `sponsorId` is the scope the query was
 * asked under and `actor` is who asked, so a client can tell a human's inbox from
 * the same sponsor's agent reading it.
 */
export const AttentionReport = z.strictObject({
  roomId: RoomId,
  sponsorId: SponsorId,
  actor: ActorIdentity,
  entries: z.array(AttentionEntry),
});
export type AttentionReport = z.infer<typeof AttentionReport>;

/** Fixed presentation order: repair stale work, answer reviews, then decide. */
export const ATTENTION_ENTRY_ORDER: readonly AttentionEntryKind[] = [
  'stale-card',
  'stale-proposal',
  'review-awaiting-verdict',
  'proposal-awaiting-human-decision',
];
