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
  AttentionEntry,
  AttentionReport,
  Card,
  CardType,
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

/** Every tool this server exposes: the protocol's set plus this lane's reads. */
export const MCP_TOOL_NAMES = [...PROTOCOL_TOOL_NAMES, "read_attention"] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

type ToolContract = {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly result: z.ZodType;
};

/**
 * Registry `apps/mcp-server` iterates to register tools, and `apps/server`'s
 * in-process adapter parses with. `satisfies` makes a missing or misspelled tool a
 * type error rather than a silent gap.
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
};

/** Tools whose output carries participant-authored prose that must be framed. */
export const COMMENT_BEARING_TOOLS: ReadonlySet<McpToolName> = new Set<McpToolName>(["read_object"]);

