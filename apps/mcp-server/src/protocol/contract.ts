/**
 * The protocol seam.
 *
 * Tool names, the result envelope and the error envelope come from
 * `@kiln/protocol`. The read contracts the mcp lane owns live here: `read_room`'s
 * compact index is this lane's shape (a full snapshot floods an agent's context),
 * so the tool surface is composed locally from the protocol's contracts plus the
 * ones this package defines, and every other package imports the composed surface
 * from here rather than from the protocol alone.
 *
 * `@kiln/protocol` ships built JS + type declarations, so this package runs
 * under plain `node` with no loader flags.
 */

import { z } from "zod";
import {
  AgentSessionId,
  AttentionEntry,
  AttentionReport,
  Card,
  CardType,
  CommentId,
  CompareResult,
  FiniteNumber,
  PinComment,
  Proposal,
  ProposalId,
  ReviewFinding,
  ReviewId,
  ReviewRequest,
  SponsorId,
  MCP_TOOL_CONTRACTS as PROTOCOL_TOOL_CONTRACTS,
  MCP_TOOL_NAMES as PROTOCOL_TOOL_NAMES,
  ObjectId,
  RevisionId,
  Room,
  RoomId,
  RoomSeq,
  Sponsor,
  StalenessRecord,
  boundedString,
  mcpResult,
  type CapabilityAction,
} from "@kiln/protocol";

export {
  McpError,
  McpErrorCode,
  checkCapability,
  HUMAN_ONLY_ACTIONS,
  isHumanOnlyAction,
  Scope,
  ScopedToken,
  AgentActor,
  HumanActor,
  ActorIdentity,
  StaleBaseConflict,
} from "@kiln/protocol";

export type {
  Card,
  CardType,
  CapabilityAction,
  PinComment,
  ProjectKit,
  Proposal,
  ProposalDraft,
  ReadObjectOutput,
  ReadOutcomeOutput,
  ReadSelectionOutput,
  ReviewRequest,
  Room,
  SharedRevisionPayload,
  Sponsor,
  StalenessRecord,
} from "@kiln/protocol";

/**
 * `read_room` input. The default answer is the compact index; `full` asks for the
 * whole snapshot, and `since` narrows either answer to what changed after a room
 * sequence a caller already saw.
 */
export const ReadRoomInput = z.strictObject({
  roomId: RoomId,
  /** A room sequence from an earlier read: only cards changed after it come back. */
  since: RoomSeq.optional(),
  /** Opt back into the full snapshot. Default false: the compact index. */
  full: z.boolean().optional(),
});
export type ReadRoomInput = z.infer<typeof ReadRoomInput>;

/**
 * One row of the room index: enough for an agent to decide what to read next,
 * and nothing it would have to page through. Content, revisions and comments stay
 * behind `read_object`.
 */
export const RoomCardIndex = z.strictObject({
  id: ObjectId,
  type: CardType,
  title: boundedString(200),
  headRevisionId: RevisionId.nullable(),
  /** A causal source moved past this card's head, so a forward ripple is due. */
  stale: z.boolean(),
  /** Entries in this sponsor's attention report that name this card. */
  myAttentionCount: z.number().int().min(0),
  /** Room sequence at which this card last changed. */
  seq: RoomSeq,
});
export type RoomCardIndex = z.infer<typeof RoomCardIndex>;

const CompactReadRoom = z.strictObject({
  mode: z.literal("compact"),
  roomId: RoomId,
  /** The room's head sequence: pass it back as `since` on the next read. */
  seq: RoomSeq,
  cards: z.array(RoomCardIndex),
  sponsors: z.array(Sponsor),
});

const FullReadRoom = z.strictObject({
  mode: z.literal("full"),
  room: Room,
  /** The room's head sequence, so a full read can seed a later compact one. */
  seq: RoomSeq,
  cards: z.array(Card),
  sponsors: z.array(Sponsor),
  stale: z.array(StalenessRecord),
});

export const ReadRoomOutput = z.discriminatedUnion("mode", [CompactReadRoom, FullReadRoom]);
export type ReadRoomOutput = z.infer<typeof ReadRoomOutput>;

/**
 * `read_attention`: the sponsor-scoped attention query the REST surface already
 * serves, as a tool. Each entry names the object, the exact revision it is about
 * and the reason, with the room sequence of the last change to that object, so an
 * agent learns "your proposal went stale" without re-reading the room.
 */
export const ReadAttentionInput = z.strictObject({ roomId: RoomId });
export type ReadAttentionInput = z.infer<typeof ReadAttentionInput>;

export const ReadAttentionEntry = z.strictObject({
  /** Room sequence of the last change to `entry.objectId`. */
  seq: RoomSeq,
  entry: AttentionEntry,
});
export type ReadAttentionEntry = z.infer<typeof ReadAttentionEntry>;

export const ReadAttentionOutput = AttentionReport.extend({
  /** The room's head sequence at the moment of the query. */
  seq: RoomSeq,
  entries: z.array(ReadAttentionEntry),
});
export type ReadAttentionOutput = z.infer<typeof ReadAttentionOutput>;

/** Every tool this server exposes: the protocol's set plus this lane's tools. */
export const MCP_TOOL_NAMES = [
  ...PROTOCOL_TOOL_NAMES,
  "read_attention",
  "comment_pin",
  "reply_comment",
  "record_review_verdict",
  "read_compare",
  "propose_ripple",
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

// ---------------------------------------------------------------------------
// The collaborative acts, as tools (L13b)
//
// Two teams' agents work together only if an agent can do what a human does on the
// board: pin a comment, answer one, ask for a review, answer it, read the typed
// diff and propose a ripple. Each contract below is the shape of the route that
// already serves it; the room id is checked against the token at the edge and then
// ignored, so no argument can widen the room.
// ---------------------------------------------------------------------------

/** Pin a comment to one exact revision, at a point on the card. */
export const CommentPinInput = z.strictObject({
  roomId: RoomId,
  objectId: ObjectId,
  revisionId: RevisionId,
  x: FiniteNumber,
  y: FiniteNumber,
  body: boundedString(4000),
});
export type CommentPinInput = z.infer<typeof CommentPinInput>;

export const CommentPinOutput = z.strictObject({ comment: PinComment });
export type CommentPinOutput = z.infer<typeof CommentPinOutput>;

/**
 * Answer a pin comment. The anchor is the parent's, read server-side, so a reply
 * cannot be pinned somewhere the conversation is not.
 */
export const ReplyCommentInput = z.strictObject({
  roomId: RoomId,
  commentId: CommentId,
  body: boundedString(4000),
});
export type ReplyCommentInput = z.infer<typeof ReplyCommentInput>;

export const ReplyCommentOutput = z.strictObject({ comment: PinComment });
export type ReplyCommentOutput = z.infer<typeof ReplyCommentOutput>;

/**
 * Ask for a review, naming either a sponsor or one of that sponsor's agent
 * sessions. An agent session is resolved to its sponsor server-side, so the review
 * still names a member of the room; a session that is revoked, from another room,
 * or from a non-member is refused.
 */
export const RequestReviewInput = z.strictObject({
  roomId: RoomId,
  objectId: ObjectId,
  revisionId: RevisionId,
  /** The reviewer's sponsor. Exactly one of this and `reviewerAgentSessionId`. */
  reviewerSponsorId: SponsorId.optional(),
  /** The reviewer's agent session; resolved to its sponsor. */
  reviewerAgentSessionId: AgentSessionId.optional(),
});
export type RequestReviewInput = z.infer<typeof RequestReviewInput>;

export const RequestReviewOutput = z.strictObject({
  review: ReviewRequest,
  /** Set when the request named an agent session rather than a sponsor. */
  reviewerAgentSessionId: AgentSessionId.nullable(),
});
export type RequestReviewOutput = z.infer<typeof RequestReviewOutput>;

/**
 * `record_review_verdict` speaks the two opinions a reviewer has in the product —
 * `changes_suggested` and `looks_good` — and `approved`, which is a human act: the
 * capability guard refuses it for an agent before any scope is read, so an agent
 * can never turn its own review into an approval.
 */
export const ReviewVerdictValue = z.enum(["changes_suggested", "looks_good", "approved"]);
export type ReviewVerdictValue = z.infer<typeof ReviewVerdictValue>;

export const RecordReviewVerdictInput = z.strictObject({
  roomId: RoomId,
  reviewId: ReviewId,
  verdict: ReviewVerdictValue,
  findings: z.array(ReviewFinding),
});
export type RecordReviewVerdictInput = z.infer<typeof RecordReviewVerdictInput>;

export const RecordReviewVerdictOutput = z.strictObject({
  review: ReviewRequest,
  /** The verdict as the room stored it (`looks_good` is stored as `approved`). */
  recordedVerdict: z.enum(["changes_suggested", "approved"]),
});
export type RecordReviewVerdictOutput = z.infer<typeof RecordReviewVerdictOutput>;

/**
 * The typed diff the Compare view renders: two revisions of one card, or an open
 * proposal against the revision it was drafted on. Computed server-side, so an
 * agent reads the same entries a human sees.
 */
export const ReadCompareInput = z.strictObject({
  roomId: RoomId,
  /** Revision-vs-revision: `objectId` plus both revision ids. */
  objectId: ObjectId.optional(),
  leftRevisionId: RevisionId.optional(),
  rightRevisionId: RevisionId.optional(),
  /** Or proposal-vs-its-base: the proposal id alone. */
  proposalId: ProposalId.optional(),
});
export type ReadCompareInput = z.infer<typeof ReadCompareInput>;

export const ReadCompareOutput = z.strictObject({ comparison: CompareResult });
export type ReadCompareOutput = z.infer<typeof ReadCompareOutput>;

/**
 * Draft the changes a moved card implies: `forward` from a card to the cards that
 * depend on it, `reverse` from a pin comment back to the cards that drove it. The
 * answer carries the drafted proposals with the edge each would pin, and accepts
 * nothing: promotion stays a human decision.
 */
export const ProposeRippleInput = z.strictObject({
  roomId: RoomId,
  direction: z.enum(["forward", "reverse"]),
  /** `forward`: the source card and the revision that moved. */
  sourceObjectId: ObjectId.optional(),
  sourceRevisionId: RevisionId.optional(),
  /** `reverse`: the pin comment being promoted upstream. */
  commentId: CommentId.optional(),
});
export type ProposeRippleInput = z.infer<typeof ProposeRippleInput>;

export const ProposeRippleOutput = z.strictObject({
  direction: z.enum(["forward", "reverse"]),
  proposals: z.array(Proposal),
  createdProposalIds: z.array(ProposalId),
});
export type ProposeRippleOutput = z.infer<typeof ProposeRippleOutput>;

type ToolContract = {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly result: z.ZodType;
};

/**
 * Registry `apps/mcp-server` iterates to register tools, and `apps/server`'s
 * in-process adapter parses with. The `Record` annotation makes a missing or
 * misspelled tool a type error rather than a silent gap, and keeps every entry
 * carrying the optional `resolveAction`.
 */
export const MCP_TOOL_CONTRACTS = {
  ...PROTOCOL_TOOL_CONTRACTS,
  read_room: {
    input: ReadRoomInput,
    output: ReadRoomOutput,
    result: mcpResult(ReadRoomOutput),
  },
  read_attention: {
    input: ReadAttentionInput,
    output: ReadAttentionOutput,
    result: mcpResult(ReadAttentionOutput),
  },
  request_review: {
    input: RequestReviewInput,
    output: RequestReviewOutput,
    result: mcpResult(RequestReviewOutput),
  },
  comment_pin: {
    input: CommentPinInput,
    output: CommentPinOutput,
    result: mcpResult(CommentPinOutput),
  },
  reply_comment: {
    input: ReplyCommentInput,
    output: ReplyCommentOutput,
    result: mcpResult(ReplyCommentOutput),
  },
  record_review_verdict: {
    input: RecordReviewVerdictInput,
    output: RecordReviewVerdictOutput,
    result: mcpResult(RecordReviewVerdictOutput),
  },
  read_compare: {
    input: ReadCompareInput,
    output: ReadCompareOutput,
    result: mcpResult(ReadCompareOutput),
  },
  propose_ripple: {
    input: ProposeRippleInput,
    output: ProposeRippleOutput,
    result: mcpResult(ProposeRippleOutput),
  },
} satisfies Record<McpToolName, ToolContract>;

/**
 * Which capability each tool needs. `checkCapability` maps the action to its
 * scope and refuses human-only actions for agents before any scope is read.
 */
export const TOOL_ACTIONS: Readonly<Record<McpToolName, CapabilityAction>> = {
  read_room: "room.read",
  read_object: "object.read",
  read_selection: "object.read",
  read_attention: "room.read",
  place_card_beside: "object.write",
  propose_revision: "revision.propose",
  request_review: "review.request",
  read_outcome: "object.read",
  kiln_pull_accepted: "room.read",
  comment_pin: "revision.propose",
  reply_comment: "revision.propose",
  record_review_verdict: "review.request",
  read_compare: "room.read",
  propose_ripple: "revision.propose",
};

/**
 * The capability for calls whose action depends on the arguments rather than on the
 * tool name. `record_review_verdict` needs `revision.approve` — human-only, refused
 * for an agent before any scope is read — when it carries an approval, and
 * `review.request` when it carries an opinion.
 */
export const TOOL_ACTION_RESOLVERS: Readonly<
  Partial<Record<McpToolName, (input: Record<string, unknown>) => CapabilityAction>>
> = {
  record_review_verdict: (input) =>
    // `looks_good` is the product's label for the same positive verdict, so both it
    // and `approved` need the human-only action; only a finding needs no approval.
    input["verdict"] === "changes_suggested" ? "review.request" : "revision.approve",
};

/** Tools whose output carries participant-authored prose that must be framed. */
export const COMMENT_BEARING_TOOLS: ReadonlySet<McpToolName> = new Set<McpToolName>(["read_object"]);

