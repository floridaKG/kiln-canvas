import {
  ActorIdentity,
  AgentSession,
  AutoresearchLoop,
  Branch,
  BranchId,
  CheckRun,
  CheckSuite,
  CardContent,
  CommentAnchor,
  CommentId,
  DecisionKind,
  EdgeEndpoint,
  EdgeRelation,
  FiniteNumber,
  IsoDateTime,
  MergePart,
  MetricDirection,
  ObjectId,
  ProposalDraft,
  ProposalOrigin,
  ReviewFinding,
  Revision,
  ReviewRequest,
  Room,
  RoomRole,
  RoomSettings,
  ScopedToken,
  Scope,
  SharedRevisionPayload,
  Sponsor,
  SponsorBadge,
  SponsorColor,
  SponsorId,
  CausalEdge,
  Decision,
  RevisionId,
  RoomId,
  Trial,
  Variant,
  boundedString,
} from '@kiln/protocol';
import { z } from 'zod';

/**
 * Every request body the server accepts. All shapes are strict and carry no
 * server-authoritative field (no id, author, seq or timestamp), so a body that
 * tries to claim one is a 400 rather than a silent override.
 */
export const CreateRoomBody = z.strictObject({
  name: boundedString(120),
  owner: z.strictObject({
    displayName: boundedString(80),
    color: SponsorColor,
    badge: SponsorBadge,
  }),
  settings: RoomSettings.optional(),
});
export type CreateRoomBody = z.infer<typeof CreateRoomBody>;

export const DEFAULT_ROOM_SETTINGS: RoomSettings = { gridSize: 16, snapToGrid: true, maxCards: 50 };

/** A second owner cannot be added: ownership is fixed when the room is created. */
export const AddMemberBody = z.strictObject({
  displayName: boundedString(80),
  color: SponsorColor,
  badge: SponsorBadge,
  role: z.enum(['member', 'observer']),
});
export type AddMemberBody = z.infer<typeof AddMemberBody>;

export const IssueTokenBody = z.strictObject({
  agentLabel: boundedString(80),
  scopes: z.array(Scope).min(1),
  ttlSeconds: z.number().int().min(60).max(86_400).optional(),
});
export type IssueTokenBody = z.infer<typeof IssueTokenBody>;

export const CreateCardBody = z.strictObject({
  content: CardContent,
  x: FiniteNumber,
  y: FiniteNumber,
  width: FiniteNumber.refine((value) => value > 0, { message: 'must be greater than 0' }),
  height: FiniteNumber.refine((value) => value > 0, { message: 'must be greater than 0' }),
  zIndex: z.number().int(),
});
export type CreateCardBody = z.infer<typeof CreateCardBody>;

/** Placement is live state; content only ever moves through a revision. */
export const UpdateCardBody = z
  .strictObject({
    x: FiniteNumber.optional(),
    y: FiniteNumber.optional(),
    width: FiniteNumber.refine((value) => value > 0, { message: 'must be greater than 0' }).optional(),
    height: FiniteNumber.refine((value) => value > 0, { message: 'must be greater than 0' }).optional(),
    zIndex: z.number().int().optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: 'a card update needs at least one field',
  });
export type UpdateCardBody = z.infer<typeof UpdateCardBody>;

export const LandRevisionBody = z.strictObject({
  payload: SharedRevisionPayload,
  baseRevisionId: RevisionId.optional(),
});
export type LandRevisionBody = z.infer<typeof LandRevisionBody>;

export const CreateEdgeBody = z.strictObject({
  relation: EdgeRelation,
  from: EdgeEndpoint,
  to: EdgeEndpoint,
  rationale: z.string().max(1000).optional(),
});
export type CreateEdgeBody = z.infer<typeof CreateEdgeBody>;

export const CreateProposalBody = z.strictObject({
  draft: ProposalDraft,
  origin: ProposalOrigin,
});
export type CreateProposalBody = z.infer<typeof CreateProposalBody>;

export const PinCommentBody = z.strictObject({
  anchor: CommentAnchor,
  body: boundedString(4000),
  parentCommentId: CommentId.nullable(),
});
export type PinCommentBody = z.infer<typeof PinCommentBody>;

/**
 * A review request names the revision and the reviewer. There is no `note` field:
 * the locked `ReviewRequest` has nowhere to keep one, and a note that cannot be
 * read back would be silently lost.
 */
export const RequestReviewBody = z.strictObject({
  objectId: ObjectId,
  revisionId: RevisionId,
  reviewerSponsorId: SponsorId,
});
export type RequestReviewBody = z.infer<typeof RequestReviewBody>;

/** A verdict is an opinion; promotion authority is a `Decision`. */
export const RecordReviewVerdictBody = z.strictObject({
  verdict: z.enum(['changes_suggested', 'approved']),
  findings: z.array(ReviewFinding),
});
export type RecordReviewVerdictBody = z.infer<typeof RecordReviewVerdictBody>;

export const RecordDecisionBody = z.strictObject({
  objectId: ObjectId,
  revisionId: RevisionId,
  baseRevisionId: RevisionId,
  kind: DecisionKind,
  rationale: boundedString(2000),
});
export type RecordDecisionBody = z.infer<typeof RecordDecisionBody>;

export const CreateMergeBody = z.strictObject({
  sourceBranchId: BranchId.nullable().optional(),
  sourceObjectId: ObjectId,
  sourceRevisionId: RevisionId,
  targetObjectId: ObjectId,
  targetRevisionId: RevisionId,
  parts: z.array(MergePart).min(1),
});
export type CreateMergeBody = z.infer<typeof CreateMergeBody>;

/**
 * The synthesized candidate is supplied by whoever ran the cherry-pick (canvas or
 * agent); the server lands it as a revision only when a human accepts.
 */
export const AcceptMergeBody = z.strictObject({
  candidate: SharedRevisionPayload,
});
export type AcceptMergeBody = z.infer<typeof AcceptMergeBody>;

export const CreateBranchBody = z.strictObject({
  objectId: ObjectId,
  name: boundedString(80),
  fromRevisionId: RevisionId,
});
export type CreateBranchBody = z.infer<typeof CreateBranchBody>;

/** A loop measures the check bar the target prototype carries right now. */
export const CreateLoopBody = z.strictObject({
  objectId: ObjectId,
  metricName: boundedString(80),
  direction: MetricDirection,
  iterationBudget: z.number().int().min(1).max(1000),
});
export type CreateLoopBody = z.infer<typeof CreateLoopBody>;

export const CreatedLoopResponse = z.strictObject({
  loop: AutoresearchLoop,
  suite: CheckSuite,
});
export type CreatedLoopResponse = z.infer<typeof CreatedLoopResponse>;

/** One Try step: a variant of a revision, on a branch, measured by the suite. */
export const RecordTrialBody = z.strictObject({
  branchId: BranchId,
  revisionId: RevisionId,
  label: boundedString(80),
  params: z.record(z.string(), z.union([z.string(), FiniteNumber, z.boolean()])),
});
export type RecordTrialBody = z.infer<typeof RecordTrialBody>;

export const TrialResponse = z.strictObject({
  variant: Variant,
  run: CheckRun,
  trial: Trial,
  loop: AutoresearchLoop,
});
export type TrialResponse = z.infer<typeof TrialResponse>;

/**
 * The mcp lane's single tool-call route. `actor` is a claim about who is calling;
 * identity still comes from the bearer token, so a mismatch is refused.
 */
export const McpToolCallBody = z.strictObject({
  input: z.unknown(),
  actor: ActorIdentity.optional(),
});
export type McpToolCallBody = z.infer<typeof McpToolCallBody>;

/** RFC-7662-shaped introspection: `active: false` rather than a 401. */
export const TokenIntrospectionResponse = z.strictObject({
  active: z.boolean(),
  token: ScopedToken.nullable(),
  actor: ActorIdentity.nullable(),
  sponsor: Sponsor.nullable(),
});
export type TokenIntrospectionResponse = z.infer<typeof TokenIntrospectionResponse>;

/** Responses that are not a single protocol entity. */
export const CreatedRoomResponse = z.strictObject({
  room: Room,
  sponsor: Sponsor,
  token: z.string().min(1),
  scopedToken: ScopedToken,
});
export type CreatedRoomResponse = z.infer<typeof CreatedRoomResponse>;

export const AddedMemberResponse = z.strictObject({
  sponsor: Sponsor,
  membership: z.strictObject({
    roomId: RoomId,
    sponsorId: SponsorId,
    role: RoomRole,
    joinedAt: IsoDateTime,
  }),
  token: z.string().min(1),
  scopedToken: ScopedToken,
});
export type AddedMemberResponse = z.infer<typeof AddedMemberResponse>;

export const IssuedTokenResponse = z.strictObject({
  token: z.string().min(1),
  scopedToken: ScopedToken,
  agentSession: AgentSession,
});
export type IssuedTokenResponse = z.infer<typeof IssuedTokenResponse>;

export const RoomHistoryResponse = z.strictObject({
  roomId: RoomId,
  revisions: z.array(Revision),
  decisions: z.array(Decision),
  edges: z.array(CausalEdge),
  reviews: z.array(ReviewRequest),
  branches: z.array(Branch),
  loops: z.array(AutoresearchLoop),
  variants: z.array(Variant),
  trials: z.array(Trial),
  checkRuns: z.array(CheckRun),
});
export type RoomHistoryResponse = z.infer<typeof RoomHistoryResponse>;
