import {
  ActorIdentity,
  AgentSession,
  AgentSessionId,
  AutoresearchLoop,
  Branch,
  BranchId,
  CheckRun,
  CheckSuite,
  Card,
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
  ProposalId,
  PinComment,
  PrototypeCard,
  TaskStatus,
  PrototypeSource,
  RevisionSource,
  Proposal,
  ProposalOrigin,
  ReviewFinding,
  Revision,
  RevisionDiff,
  ReviewRequest,
  Room,
  RoomMembership,
  RoomRole,
  RoomSettings,
  ScopedToken,
  TokenId,
  Scope,
  SharedRevisionPayload,
  Sponsor,
  SponsorBadge,
  SponsorColor,
  SponsorId,
  BriefCard,
  CausalEdge,
  CherryPickRequest,
  Decision,
  RevisionId,
  RoomId,
  LoopId,
  Trial,
  TrialId,
  Variant,
  VariantId,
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

/** A second owner cannot be invited: ownership is fixed when the room is created. */
export const InviteRole = z.enum(['member', 'observer']);
export type InviteRole = z.infer<typeof InviteRole>;

/**
 * The owner mints a link, not a token: the body names the role the link confers and
 * how long it stays valid. The code itself is server-minted. A link is worth one
 * redemption unless `maxUses` says otherwise, so the default is the original
 * single-use link and the demo room can hand one bounded link to many judges.
 * A member link with many uses still confers no approval power: capability rules
 * stay the owner's, role only decides scopes.
 */
export const CreateInviteBody = z.strictObject({
  role: InviteRole,
  ttlSeconds: z.number().int().min(60).max(30 * 86_400).optional(),
  maxUses: z.number().int().min(1).max(1000).optional(),
});
export type CreateInviteBody = z.infer<typeof CreateInviteBody>;

/**
 * What the owner copies into a link. No token, and nothing about any sponsor. The
 * count is here so the owner's UI can say "3 of 200 used" without another read.
 */
export const InviteResponse = z.strictObject({
  code: boundedString(120),
  role: InviteRole,
  expiresAt: IsoDateTime,
  maxUses: z.number().int().min(1).max(1000),
  uses: z.number().int().min(0).max(1000),
});
export type InviteResponse = z.infer<typeof InviteResponse>;

/**
 * One link as the owner sees it: what it confers, how much of it is left, and whether
 * it is dead. `uses` is the effective count (a legacy row with a set `used_at` counts as
 * one), so a UI can say "3 of 200 used" without knowing the legacy rule itself.
 */
export const InviteSummary = z.strictObject({
  code: boundedString(120),
  role: InviteRole,
  maxUses: z.number().int().min(1).max(1000),
  uses: z.number().int().min(0).max(1000),
  expiresAt: IsoDateTime,
  usedAt: IsoDateTime.nullable(),
  revokedAt: IsoDateTime.nullable(),
});
export type InviteSummary = z.infer<typeof InviteSummary>;

export const InviteListResponse = z.strictObject({
  invites: z.array(InviteSummary),
});
export type InviteListResponse = z.infer<typeof InviteListResponse>;

/**
 * The room's own generation endpoint. The key is optional on an update: omitted means
 * "keep the stored one", so changing the model or the URL does not require pasting the
 * secret again.
 */
export const SetProviderBody = z.strictObject({
  baseUrl: z
    .string()
    .max(400)
    .refine(
      (value) => {
        try {
          const url = new URL(value);
          return url.protocol === 'http:' || url.protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: 'baseUrl must be an http(s) URL' },
    ),
  model: boundedString(120),
  apiKey: z.string().min(1).max(400).optional(),
});
export type SetProviderBody = z.infer<typeof SetProviderBody>;

/** What the owner may read back: everything about the provider except the key itself. */
export const RoomProviderResponse = z.strictObject({
  roomId: RoomId,
  baseUrl: boundedString(400),
  model: boundedString(120),
  keySet: z.boolean(),
  updatedAt: IsoDateTime,
  updatedBy: SponsorId,
});
export type RoomProviderResponse = z.infer<typeof RoomProviderResponse>;

/** `?seq=N` for a replay: the sequence to reconstruct, never a timestamp or a delta. */
export const ReplayQuery = z.strictObject({
  seq: z.coerce.number().int().min(0),
});
export type ReplayQuery = z.infer<typeof ReplayQuery>;

/** The owner's kill switch receipt: the code and when it stopped being redeemable. */
export const InviteRevocationResponse = z.strictObject({
  code: boundedString(120),
  revokedAt: IsoDateTime,
});
export type InviteRevocationResponse = z.infer<typeof InviteRevocationResponse>;

/** A joiner supplies a name; the role comes from the code they hold. */
export const JoinInviteBody = z.strictObject({
  displayName: boundedString(80),
});
export type JoinInviteBody = z.infer<typeof JoinInviteBody>;

/**
 * The joiner's own identity: their sponsor, their membership, and a token minted for
 * them. The owner's token is never part of this answer, because the joiner never held
 * it and never needs it.
 */
export const JoinedInviteResponse = z.strictObject({
  room: Room,
  sponsor: Sponsor,
  membership: RoomMembership,
  token: z.string().min(1),
  scopedToken: ScopedToken,
});
export type JoinedInviteResponse = z.infer<typeof JoinedInviteResponse>;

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

/**
 * A forward ripple names the upstream revision that moved and nothing else. The
 * dependents, their edges and the drafted content are all derived server-side, so
 * there is no field here a caller could use to claim the ripple's content.
 */
export const ForwardRippleBody = z.strictObject({
  sourceObjectId: ObjectId,
  sourceRevisionId: RevisionId,
});
export type ForwardRippleBody = z.infer<typeof ForwardRippleBody>;

/**
 * A reverse ripple names the pin comment. The prototype it is pinned to, the
 * upstream brief and tasks cards, and the drafted content are derived server-side.
 */
export const ReverseRippleBody = z.strictObject({
  commentId: CommentId,
});
export type ReverseRippleBody = z.infer<typeof ReverseRippleBody>;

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
  // The proposal this decision answers, when it answers one: naming it is what closes
  // it (`rejected` for a decline, `accepted` for an approve) without touching the head.
  proposalId: ProposalId.optional(),
});
export type RecordDecisionBody = z.infer<typeof RecordDecisionBody>;

/**
 * A re-base answers with the proposal as it now stands plus the run that measured it.
 * A prototype has a check bar to re-run; a brief or a tasks card has nothing to
 * measure, so `run` is null rather than an invented empty result.
 */
export const RebaseResponse = z.strictObject({
  status: z.literal('rebased'),
  proposal: Proposal,
  previousBaseRevisionId: RevisionId,
  baseRevisionId: RevisionId,
  headRevisionId: RevisionId,
  diff: RevisionDiff,
  run: CheckRun.nullable(),
});
export type RebaseResponse = z.infer<typeof RebaseResponse>;

/** Which shot of a revision to fetch. */
export const ScreenshotQuery = z.strictObject({
  viewport: z.enum(['desktop', 'mobile']),
});
export type ScreenshotQuery = z.infer<typeof ScreenshotQuery>;

/** One point on a loop's score frontier, in the order the trials were measured. */
export const FrontierPoint = z.strictObject({
  variantId: VariantId,
  parentVariantId: VariantId.nullable(),
  label: boundedString(80),
  /** 1-based position of the trial that measured this variant, in measurement order. */
  trialSeq: z.number().int().min(1),
  trialId: TrialId,
  score: FiniteNumber,
  scoreDelta: FiniteNumber.nullable(),
  /** The best score over every point up to and including this one. */
  frontierScore: FiniteNumber,
  state: z.enum(['kept', 'discarded', 'pending']),
});
export type FrontierPoint = z.infer<typeof FrontierPoint>;

/**
 * The frontier as a client plots it: points already ordered by trial, each carrying the
 * running best, so a climbing line needs no recomputation and no re-sorting.
 */
export const LoopFrontier = z.strictObject({
  loopId: LoopId,
  objectId: ObjectId,
  direction: MetricDirection,
  metricName: boundedString(80),
  bestScore: FiniteNumber.nullable(),
  bestVariantId: VariantId.nullable(),
  points: z.array(FrontierPoint),
});
export type LoopFrontier = z.infer<typeof LoopFrontier>;

/** Compile one prototype revision: the head when no revision is named. */
export const CompilePrototypeBody = z.strictObject({
  revisionId: RevisionId.optional(),
});
export type CompilePrototypeBody = z.infer<typeof CompilePrototypeBody>;

/** The imports a compiled prototype needs, mapped to the vendored runtime. */
export const CompiledImport = z.strictObject({
  specifier: z.string().min(1).max(120),
  url: z.string().min(1).max(200),
});
export type CompiledImport = z.infer<typeof CompiledImport>;

/** A runnable ES module plus the import map the sandbox installs before loading it. */
export const CompiledPrototype = z.strictObject({
  status: z.literal('compiled'),
  objectId: ObjectId,
  revisionId: RevisionId,
  module: z.string().min(1),
  imports: z.array(CompiledImport),
  importMap: z.record(z.string().min(1).max(120), z.string().min(1).max(200)),
});
export type CompiledPrototype = z.infer<typeof CompiledPrototype>;

/** One compiler diagnostic: 1-based line and column, and no path or stack anywhere. */
export const CompileDiagnosticBody = z.strictObject({
  text: z.string().min(1).max(500),
  line: z.number().int().min(1).nullable(),
  column: z.number().int().min(1).nullable(),
  lineText: z.string().max(500).nullable(),
});

/** A refused compile: the diagnostics, and never the error object behind them. */
export const CompileFailure = z.strictObject({
  status: z.literal('failed'),
  objectId: ObjectId,
  revisionId: RevisionId,
  message: z.string().min(1).max(500),
  diagnostics: z.array(CompileDiagnosticBody).min(1),
});
export type CompileFailure = z.infer<typeof CompileFailure>;

/** The live state a prototype's controls write: `{ cardId, patch }`, null removes. */
export { StatePatch as StatePatchBody, RoomStateResponse } from '@kiln/protocol';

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
 * Accept carries no content: the candidate is the one `synthesize` composed and
 * stored server-side. A body that tries to supply `candidate` is refused rather than
 * silently ignored, so a client can never believe it promoted its own payload.
 */
export const AcceptMergeBody = z.strictObject({});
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
  // A racing variant is created first (`POST .../variants`) and measured by naming
  // it here; without it the trial mints its own variant, as v1 did.
  variantId: VariantId.optional(),
});
export type RecordTrialBody = z.infer<typeof RecordTrialBody>;

/**
 * One direction entered into a race, bound to a branch and a revision. `Variant`
 * carries its own `direction`, so this is only the request shape: a client may omit
 * the rationale it does not have.
 */
export const CreateVariantBody = z.strictObject({
  branchId: BranchId,
  revisionId: RevisionId,
  direction: z.strictObject({
    label: boundedString(80),
    rationale: boundedString(300).optional(),
  }),
  params: z.record(z.string(), z.union([z.string(), FiniteNumber, z.boolean()])),
  parentVariantId: VariantId.optional(),
});
export type CreateVariantBody = z.infer<typeof CreateVariantBody>;

/**
 * One node of the variant tree. `kept` means a trial on this variant landed a
 * revision, `discarded` means it was measured and rejected, `pending` means the
 * direction is entered but not yet measured. The variant carries its own direction
 * and parent, and each trial carries the delta it was measured against, so a node
 * adds only what the tree read computes: the binding, the source and the children.
 */
export const VariantNode = z.strictObject({
  variant: Variant,
  branch: Branch,
  revision: Revision,
  // The source a generator proposed for this variant; null for a direction a client
  // entered by hand, whose source is the revision it is bound to.
  source: PrototypeSource.nullable(),
  trials: z.array(Trial),
  bestScore: FiniteNumber.nullable(),
  state: z.enum(['kept', 'discarded', 'pending']),
  childVariantIds: z.array(VariantId),
});
export type VariantNode = z.infer<typeof VariantNode>;

/** Roots plus every descendant, so a client can rebuild the tree from one read. */
export const LoopTreeResponse = z.strictObject({
  loop: AutoresearchLoop,
  suite: CheckSuite,
  roots: z.array(VariantId),
  variants: z.array(VariantNode),
});
export type LoopTreeResponse = z.infer<typeof LoopTreeResponse>;

export const CreatedVariantResponse = z.strictObject({
  variant: Variant,
  branch: Branch,
  revision: Revision,
});
export type CreatedVariantResponse = z.infer<typeof CreatedVariantResponse>;

export const TrialResponse = z.strictObject({
  variant: Variant,
  run: CheckRun,
  trial: Trial,
  loop: AutoresearchLoop,
});
export type TrialResponse = z.infer<typeof TrialResponse>;

/**
 * A race fans out through the variant generator: `count` candidates are measured in
 * one step, and only the best passing one is kept.
 */
export const RaceBody = z.strictObject({
  count: z.number().int().min(1).max(8),
  direction: z
    .strictObject({
      label: boundedString(80),
      rationale: boundedString(300).optional(),
    })
    .optional(),
});
export type RaceBody = z.infer<typeof RaceBody>;

/** One candidate of a race: what was proposed, what it measured, what it scored. */
export const RaceCandidate = z.strictObject({
  variant: Variant,
  run: CheckRun,
  trial: Trial,
  source: PrototypeSource,
});
export type RaceCandidate = z.infer<typeof RaceCandidate>;

export const RaceResponse = z.strictObject({
  loop: AutoresearchLoop,
  branch: Branch,
  variants: z.array(RaceCandidate),
  keptVariantId: VariantId.nullable(),
  keptRevisionId: RevisionId.nullable(),
});
export type RaceResponse = z.infer<typeof RaceResponse>;

/** The synthesized candidate is measured against this loop's suite. */
export const SynthesizeBody = z.strictObject({
  loopId: LoopId.optional(),
});
export type SynthesizeBody = z.infer<typeof SynthesizeBody>;

export const SynthesizeResponse = z.strictObject({
  merge: CherryPickRequest,
  branch: Branch,
  candidateRevisionId: RevisionId.nullable(),
  revision: Revision,
  run: CheckRun,
});
export type SynthesizeResponse = z.infer<typeof SynthesizeResponse>;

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

/**
 * One connected agent as the owner's panel reads it: who it acts for, what it may do,
 * when it dies, and whether it is still live. A session can hold more than one live
 * token (a refresh piles them up), so the scope set is the union of the live ones and
 * `issuedAt`/`expiresAt` are the newest token's.
 */
export const ConnectedAgent = z.strictObject({
  agentSessionId: AgentSessionId,
  label: boundedString(80),
  sponsor: Sponsor,
  startedAt: IsoDateTime,
  scopes: z.array(Scope),
  issuedAt: IsoDateTime.nullable(),
  expiresAt: IsoDateTime.nullable(),
  liveTokens: z.number().int().min(0),
  active: z.boolean(),
});
export type ConnectedAgent = z.infer<typeof ConnectedAgent>;

export const ConnectedAgentList = z.strictObject({
  roomId: RoomId,
  agents: z.array(ConnectedAgent),
});
export type ConnectedAgentList = z.infer<typeof ConnectedAgentList>;

/** The revoke receipt: what was cut off and when, so the panel can say so. */
export const RevokedAgentResponse = z.strictObject({
  agentSessionId: AgentSessionId,
  revokedAt: IsoDateTime,
  revokedTokens: z.number().int().min(0),
});
export type RevokedAgentResponse = z.infer<typeof RevokedAgentResponse>;

export const RoomHistoryResponse = z.strictObject({
  roomId: RoomId,
  revisions: z.array(Revision),
  decisions: z.array(Decision),
  edges: z.array(CausalEdge),
  reviews: z.array(ReviewRequest),
  branches: z.array(Branch),
  // Loops, variants and trials are the protocol shapes themselves: a loop carries its
  // best score and best variant, a variant its direction and parent, and a trial the
  // delta it was measured against. There is no parallel score or direction list.
  loops: z.array(AutoresearchLoop),
  variants: z.array(Variant),
  trials: z.array(Trial),
  checkRuns: z.array(CheckRun),
});
export type RoomHistoryResponse = z.infer<typeof RoomHistoryResponse>;

/**
 * One card's own chain, in `seq` order, with the head named so a UI can list the
 * restorable points without scanning the room-wide history.
 */
export const CardHistoryResponse = z.strictObject({
  objectId: ObjectId,
  headRevisionId: RevisionId.nullable(),
  revisions: z.array(Revision),
});
export type CardHistoryResponse = z.infer<typeof CardHistoryResponse>;

/**
 * The compare query. Either two revisions of one card, or one proposal compared
 * against the revision it was drafted on; nothing else is a comparison.
 */
export const CompareQuery = z.union([
  z.strictObject({
    objectId: ObjectId,
    leftRevisionId: RevisionId,
    rightRevisionId: RevisionId,
  }),
  z.strictObject({ proposalId: ProposalId }),
]);
export type CompareQuery = z.infer<typeof CompareQuery>;

/**
 * Restore names the old revision to bring back and the head it must still be
 * appended to. It carries no payload: the restored content is the named revision's
 * own, read server-side, so a client cannot smuggle a different payload in.
 */
export const RestoreRevisionBody = z.strictObject({
  revisionId: RevisionId,
  baseRevisionId: RevisionId,
});
export type RestoreRevisionBody = z.infer<typeof RestoreRevisionBody>;

/** The appended head, the decision that authorized it, and the card as it now reads. */
export const RestoreResponse = z.strictObject({
  decision: Decision,
  revision: Revision,
  card: Card,
});
export type RestoreResponse = z.infer<typeof RestoreResponse>;

/**
 * What a client may paste in. A screenshot note travels as text, and the response
 * says so, because the server does not read images: a client that promises an OCR
 * import would be promising something this route does not do.
 */
export const ImportSourceBody = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('markdown'),
    // Generous transport bound: the import's own character cap is enforced in the
    // authority so an over-long paste is refused with `import-limit`, not a field error.
    text: z.string().min(1).max(200_000),
    x: FiniteNumber.optional(),
    y: FiniteNumber.optional(),
  }),
  z.strictObject({
    kind: z.literal('note'),
    text: z.string().min(1).max(200_000),
    x: FiniteNumber.optional(),
    y: FiniteNumber.optional(),
  }),
  z.strictObject({
    kind: z.literal('url'),
    url: boundedString(2_000),
    x: FiniteNumber.optional(),
    y: FiniteNumber.optional(),
  }),
]);
export type ImportSourceBody = z.infer<typeof ImportSourceBody>;

/**
 * An import either lands both cards or lands the brief alone with a named reason.
 * `generation.status` is how a client tells the two apart without inspecting
 * `prototype === null`, and `note` is the plain-language caveat for the kind that was
 * imported.
 */
export const ImportResponse = z.strictObject({
  status: z.literal('imported'),
  source: RevisionSource,
  brief: BriefCard,
  prototype: PrototypeCard.nullable(),
  edge: CausalEdge.nullable(),
  generation: z.discriminatedUnion('status', [
    z.strictObject({
      status: z.literal('generated'),
      label: boundedString(200),
      rationale: boundedString(2_000),
    }),
    z.strictObject({ status: z.literal('unavailable'), reason: boundedString(500) }),
  ]),
  note: boundedString(500),
});
export type ImportResponse = z.infer<typeof ImportResponse>;

/**
 * Minting a preview link. `displayName` is who the link is for (a client, a judge) and
 * becomes the author name its pins carry; `ttlSeconds` is bounded above by a month so
 * a link cannot become a permanent grant by accident.
 */
export const CreateShareBody = z.strictObject({
  displayName: boundedString(80).optional(),
  ttlSeconds: z
    .number()
    .int()
    .min(60)
    .max(30 * 24 * 60 * 60)
    .optional(),
});
export type CreateShareBody = z.infer<typeof CreateShareBody>;

/** The secret is answered exactly once, at mint; only its hash is stored. */
export const ShareGrantResponse = z.strictObject({
  token: z.string().min(1),
  scopedToken: ScopedToken,
  share: z.strictObject({
    objectId: ObjectId,
    sponsorId: SponsorId,
    displayName: boundedString(80),
    expiresAt: IsoDateTime,
    sharedBy: SponsorId,
  }),
});
export type ShareGrantResponse = z.infer<typeof ShareGrantResponse>;

export const ShareRevocationResponse = z.strictObject({
  tokenId: TokenId,
  objectId: ObjectId,
  revokedAt: IsoDateTime,
});
export type ShareRevocationResponse = z.infer<typeof ShareRevocationResponse>;

/**
 * Everything the standalone preview renders, and nothing else in the room. `authors`
 * carries the sponsors this page actually names (the head revision's author and every
 * comment's author), because a guest who pinned a comment is not room presence and so
 * is not in the snapshot's sponsor list.
 */
export const CardPreviewResponse = z.strictObject({
  card: Card,
  revision: Revision,
  comments: z.array(PinComment),
  authors: z.array(Sponsor),
});
export type CardPreviewResponse = z.infer<typeof CardPreviewResponse>;

/**
 * Row-scoped task operations. `sponsorId` is accepted so an agent that tries to claim
 * for someone else is refused by name rather than silently claiming for itself.
 */
export const ClaimTaskBody = z.strictObject({
  sponsorId: SponsorId.optional(),
});
export type ClaimTaskBody = z.infer<typeof ClaimTaskBody>;

export const UpdateTaskStatusBody = z.strictObject({ status: TaskStatus });
export type UpdateTaskStatusBody = z.infer<typeof UpdateTaskStatusBody>;

export const SetRowSelfServeBody = z.strictObject({ selfServe: z.boolean() });
export type SetRowSelfServeBody = z.infer<typeof SetRowSelfServeBody>;

/**
 * Either the row landed (self-serve, the owner's own edit, or an accepted proposal) or
 * it is waiting for the owner's decision. A client renders the two differently, so the
 * answer says which rather than making it guess.
 */
export const TaskRowOutcome = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('applied'), card: Card, revision: Revision }),
  z.strictObject({ status: z.literal('proposed'), proposal: Proposal }),
]);
export type TaskRowOutcome = z.infer<typeof TaskRowOutcome>;

/**
 * The owner's backlog, ordered by what can be cleared now. `ready` is the only field a
 * client needs to enable a bulk action, and `reason` says why an entry is not ready so
 * the queue can explain itself without the client re-deriving the rules.
 */
export const ApprovalChecks = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('passing'),
    passed: z.number().int().min(0),
    total: z.number().int().min(0),
  }),
  z.strictObject({ status: z.literal('none') }),
  z.strictObject({
    status: z.literal('failing'),
    passed: z.number().int().min(0),
    total: z.number().int().min(0),
    failing: z.array(boundedString(200)),
  }),
]);
export type ApprovalChecks = z.infer<typeof ApprovalChecks>;

export const ApprovalEntry = z.strictObject({
  proposal: Proposal,
  card: Card,
  checks: ApprovalChecks,
  /** True when the proposal's base is still the card's head. */
  baseIsHead: z.boolean(),
  stale: z.boolean(),
  ready: z.boolean(),
  reason: boundedString(300),
});
export type ApprovalEntry = z.infer<typeof ApprovalEntry>;

export const ApprovalQueue = z.strictObject({
  roomId: RoomId,
  entries: z.array(ApprovalEntry),
});
export type ApprovalQueue = z.infer<typeof ApprovalQueue>;

export const AcceptApprovalsBody = z.strictObject({
  proposalIds: z.array(ProposalId).min(1).max(50),
});
export type AcceptApprovalsBody = z.infer<typeof AcceptApprovalsBody>;

/** Exactly what was accepted, and a named reason for every id that was not. */
export const AcceptApprovalsResponse = z.strictObject({
  roomId: RoomId,
  accepted: z.array(
    z.strictObject({ proposalId: ProposalId, revision: Revision, decision: Decision }),
  ),
  refused: z.array(
    z.strictObject({
      proposalId: ProposalId,
      code: boundedString(60),
      reason: boundedString(300),
    }),
  ),
});
export type AcceptApprovalsResponse = z.infer<typeof AcceptApprovalsResponse>;

/** `null` clears the delegation; the log keeps both rows. */
export const SetCardDelegateBody = z.strictObject({ sponsorId: SponsorId.nullable() });
export type SetCardDelegateBody = z.infer<typeof SetCardDelegateBody>;

export const CardDelegateResponse = z.strictObject({
  objectId: ObjectId,
  delegate: Sponsor.nullable(),
  setBy: SponsorId,
  updatedAt: IsoDateTime,
});
export type CardDelegateResponse = z.infer<typeof CardDelegateResponse>;

/**
 * The pull contract is the protocol's, re-exported here so the authority and the routes
 * import one shape: the kit, the manifest a client keeps, and the changelog a delta
 * carries.
 */
export { PullAcceptedInput, PullAcceptedOutput } from '@kiln/protocol';

/**
 * Section-level cherry-pick: the index of a revision's sections, and the compose that
 * takes chosen sections from two branches. The response carries the composed source, the
 * sections it was built from and the CheckRun measured against it.
 */
export {
  PrototypeSection,
  PrototypeSectionIndex,
  ComposeSectionPart,
  ComposeSectionsBody,
  ComposeSectionsResponse,
} from '@kiln/protocol';
