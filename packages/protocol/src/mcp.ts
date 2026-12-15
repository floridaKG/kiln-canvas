import { z } from 'zod';
import { Card, CardType, PrototypeSource, TaskRow, ViewportMode } from './cards.js';
import { LiveCheckBar } from './checks.js';
import { PinComment } from './comments.js';
import { CausalEdge, StalenessRecord } from './edges.js';
import { StaleBaseConflict } from './errors.js';
import { Sponsor } from './identity.js';
import { LoopId, ObjectId, RevisionId, RoomId, SponsorId } from './ids.js';
import { AutoresearchLoop, Trial, Variant } from './loops.js';
import { FiniteNumber, boundedString } from './primitives.js';
import { Proposal, ProposalDraft } from './proposals.js';
import { Revision } from './revisions.js';
import { ReviewRequest } from './reviews.js';
import { Room } from './rooms.js';
import { Scope } from './scopes.js';

export const McpErrorCode = z.enum([
  'unauthorized',
  'out-of-scope',
  'stale',
  'not-found',
  'invalid',
  'internal',
]);
export type McpErrorCode = z.infer<typeof McpErrorCode>;

/**
 * Structured failure for an agent tool call. `requiredScope` tells the agent what
 * the token lacked, and `conflict` carries the 409 body when the call went stale.
 */
export const McpError = z.strictObject({
  code: McpErrorCode,
  message: boundedString(500),
  retryable: z.boolean(),
  requiredScope: Scope.nullable(),
  conflict: StaleBaseConflict.nullable(),
});
export type McpError = z.infer<typeof McpError>;

/** Success/failure envelope every tool returns. */
export function mcpResult<Output extends z.ZodType>(output: Output) {
  return z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), output }),
    z.strictObject({ ok: z.literal(false), error: McpError }),
  ]);
}

export const ReadRoomInput = z.strictObject({ roomId: RoomId });
export type ReadRoomInput = z.infer<typeof ReadRoomInput>;

export const ReadRoomOutput = z.strictObject({
  room: Room,
  cards: z.array(Card),
  sponsors: z.array(Sponsor),
  stale: z.array(StalenessRecord),
});
export type ReadRoomOutput = z.infer<typeof ReadRoomOutput>;

export const ReadObjectInput = z.strictObject({ objectId: ObjectId });
export type ReadObjectInput = z.infer<typeof ReadObjectInput>;

export const ReadObjectOutput = z.strictObject({
  card: Card,
  revisions: z.array(Revision),
  headRevisionId: RevisionId.nullable(),
  comments: z.array(PinComment),
  edges: z.array(CausalEdge),
});
export type ReadObjectOutput = z.infer<typeof ReadObjectOutput>;

export const ReadSelectionInput = z.strictObject({
  roomId: RoomId,
  objectIds: z.array(ObjectId).min(1).max(50),
});
export type ReadSelectionInput = z.infer<typeof ReadSelectionInput>;

export const ReadSelectionOutput = z.strictObject({
  cards: z.array(Card),
  focusObjectId: ObjectId.nullable(),
});
export type ReadSelectionOutput = z.infer<typeof ReadSelectionOutput>;

export const PlaceCardBesideInput = z.strictObject({
  roomId: RoomId,
  besideObjectId: ObjectId,
  type: CardType,
  offset: z.strictObject({ x: FiniteNumber, y: FiniteNumber }),
});
export type PlaceCardBesideInput = z.infer<typeof PlaceCardBesideInput>;

export const PlaceCardBesideOutput = z.strictObject({ card: Card });
export type PlaceCardBesideOutput = z.infer<typeof PlaceCardBesideOutput>;

/** Same shape as a proposal draft: no author, status or id may be supplied. */
export const ProposeRevisionInput = ProposalDraft;
export type ProposeRevisionInput = z.infer<typeof ProposeRevisionInput>;

export const ProposeRevisionOutput = z.strictObject({ proposal: Proposal });
export type ProposeRevisionOutput = z.infer<typeof ProposeRevisionOutput>;

export const RequestReviewInput = z.strictObject({
  objectId: ObjectId,
  revisionId: RevisionId,
  reviewerSponsorId: SponsorId,
  note: z.string().max(1000).optional(),
});
export type RequestReviewInput = z.infer<typeof RequestReviewInput>;

export const RequestReviewOutput = z.strictObject({ review: ReviewRequest });
export type RequestReviewOutput = z.infer<typeof RequestReviewOutput>;

export const ReadOutcomeInput = z.strictObject({ loopId: LoopId });
export type ReadOutcomeInput = z.infer<typeof ReadOutcomeInput>;

export const ReadOutcomeOutput = z.strictObject({
  loop: AutoresearchLoop,
  variants: z.array(Variant),
  trials: z.array(Trial),
  keptRevisionIds: z.array(RevisionId),
});
export type ReadOutcomeOutput = z.infer<typeof ReadOutcomeOutput>;

export const ProjectKitPrototype = z.strictObject({
  objectId: ObjectId,
  revisionId: RevisionId,
  title: boundedString(200),
  source: PrototypeSource,
  viewport: ViewportMode,
  // The accepted revision's own check bar, shipped with the source so the kit's
  // generated test is readable next to the assertion it protects.
  checkBar: LiveCheckBar,
});
export type ProjectKitPrototype = z.infer<typeof ProjectKitPrototype>;

/**
 * One file the kit ships beside `SPEC.md`. `path` is always relative to the kit
 * root, so two pulls of one revision are byte-identical wherever they land.
 */
export const ProjectKitTest = z.strictObject({
  path: boundedString(200),
  content: z.string().min(1).max(200_000),
});
export type ProjectKitTest = z.infer<typeof ProjectKitTest>;

export const ProjectKitTasks = z.strictObject({
  objectId: ObjectId,
  revisionId: RevisionId,
  title: boundedString(200),
  rows: z.array(TaskRow),
});
export type ProjectKitTasks = z.infer<typeof ProjectKitTasks>;

/** Export Project Kit: `SPEC.md` plus the accepted prototypes, tasks and their tests. */
export const ProjectKit = z.strictObject({
  specMarkdown: z.string().min(1),
  prototypes: z.array(ProjectKitPrototype),
  tasks: z.array(ProjectKitTasks),
  // Generated from the accepted revisions' passing check bar: one named test per
  // behaviour, so the engineer's CI runs something on the first pull.
  tests: z.array(ProjectKitTest).max(20),
});
export type ProjectKit = z.infer<typeof ProjectKit>;

export const PullAcceptedInput = z.strictObject({
  roomId: RoomId,
  objectIds: z.array(ObjectId).min(1).max(100),
});
export type PullAcceptedInput = z.infer<typeof PullAcceptedInput>;

export const PullAcceptedOutput = z.strictObject({ kit: ProjectKit });
export type PullAcceptedOutput = z.infer<typeof PullAcceptedOutput>;

export const MCP_TOOL_NAMES = [
  'read_room',
  'read_object',
  'read_selection',
  'place_card_beside',
  'propose_revision',
  'request_review',
  'read_outcome',
  'kiln_pull_accepted',
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

type ToolContract = {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly result: z.ZodType;
};

/**
 * Registry `apps/mcp-server` iterates to register tools. `satisfies` makes a
 * missing or misspelled tool a type error rather than a silent gap.
 */
export const MCP_TOOL_CONTRACTS = {
  read_room: {
    input: ReadRoomInput,
    output: ReadRoomOutput,
    result: mcpResult(ReadRoomOutput),
  },
  read_object: {
    input: ReadObjectInput,
    output: ReadObjectOutput,
    result: mcpResult(ReadObjectOutput),
  },
  read_selection: {
    input: ReadSelectionInput,
    output: ReadSelectionOutput,
    result: mcpResult(ReadSelectionOutput),
  },
  place_card_beside: {
    input: PlaceCardBesideInput,
    output: PlaceCardBesideOutput,
    result: mcpResult(PlaceCardBesideOutput),
  },
  propose_revision: {
    input: ProposeRevisionInput,
    output: ProposeRevisionOutput,
    result: mcpResult(ProposeRevisionOutput),
  },
  request_review: {
    input: RequestReviewInput,
    output: RequestReviewOutput,
    result: mcpResult(RequestReviewOutput),
  },
  read_outcome: {
    input: ReadOutcomeInput,
    output: ReadOutcomeOutput,
    result: mcpResult(ReadOutcomeOutput),
  },
  kiln_pull_accepted: {
    input: PullAcceptedInput,
    output: PullAcceptedOutput,
    result: mcpResult(PullAcceptedOutput),
  },
} satisfies Record<McpToolName, ToolContract>;
