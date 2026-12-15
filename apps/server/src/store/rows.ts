import {
  AgentSession,
  AgentSessionId,
  AutoresearchLoop,
  Branch,
  VariantId,
  BriefCard,
  CheckRun,
  CheckResult,
  CheckSuite,
  CardContent,
  CausalEdge,
  CherryPickRequest,
  Decision,
  MergePart,
  MergeStatus,
  ObjectId,
  PinComment,
  Proposal,
  ProposalId,
  ProposalOrigin,
  ProposalStatus,
  PrototypeCard,
  PrototypeSource,
  RebaseId,
  RunId,
  StateEntry,
  RunStatus,
  ReviewFinding,
  ReviewRequest,
  ReviewVerdict,
  Revision,
  Room,
  RoomId,
  RoomRole,
  ScopedToken,
  Sponsor,
  SponsorId,
  TasksCard,
  Trial,
  TrialOutcome,
  Variant,
  BranchId,
  RevisionId,
  ActorIdentity,
  IsoDateTime,
  type Card,
} from '@kiln/protocol';
import type { SQLOutputValue } from 'node:sqlite';
import type { RoomProvider } from '../generation/room-provider.ts';

/**
 * `node:sqlite` hands back untyped rows. These readers are the only place a column
 * becomes a value, and every assembled entity is then re-parsed by its protocol
 * schema, so a schema drift or a widened column fails loudly instead of leaking a
 * wrong shape into the API.
 */
export type Row = Record<string, SQLOutputValue>;

export function column(row: Row, name: string): SQLOutputValue {
  const value = row[name];
  if (value === undefined) throw new Error(`row is missing column "${name}"`);
  return value;
}

export function text(row: Row, name: string): string {
  const value = column(row, name);
  if (typeof value !== 'string') throw new Error(`column "${name}" is not text`);
  return value;
}

export function numeric(row: Row, name: string): number {
  const value = column(row, name);
  if (typeof value !== 'number') throw new Error(`column "${name}" is not numeric`);
  return value;
}

export function optionalText(row: Row, name: string): string | null {
  const value = column(row, name);
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(`column "${name}" is not text or null`);
  return value;
}

export function optionalNumeric(row: Row, name: string): number | null {
  const value = column(row, name);
  if (value === null) return null;
  if (typeof value !== 'number') throw new Error(`column "${name}" is not numeric or null`);
  return value;
}

export function optionalJson(row: Row, name: string): unknown {
  const value = column(row, name);
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(`column "${name}" is not JSON text or null`);
  return JSON.parse(value);
}

function json(row: Row, name: string): unknown {
  return JSON.parse(text(row, name));
}

export function sponsorFrom(row: Row): Sponsor {
  return Sponsor.parse({
    id: text(row, 'id'),
    displayName: text(row, 'display_name'),
    color: text(row, 'color'),
    badge: text(row, 'badge'),
  });
}

export function roomFrom(row: Row, memberSponsorIds: readonly string[]): Room {
  return Room.parse({
    id: text(row, 'id'),
    name: text(row, 'name'),
    ownerSponsorId: text(row, 'owner_sponsor_id'),
    memberSponsorIds,
    privacyMode: text(row, 'privacy_mode'),
    settings: json(row, 'settings_json'),
    createdAt: text(row, 'created_at'),
  });
}

export type CardPlacementInput = {
  readonly id: ObjectId;
  readonly roomId: RoomId;
  readonly ownerSponsorId: SponsorId;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zIndex: number;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
};

/** A card is content plus placement; `lastCheckRunId` is live state, never content. */
export function assembleCard(
  content: CardContent,
  placement: CardPlacementInput,
  lastCheckRunId: string | null,
): Card {
  switch (content.type) {
    case 'brief':
      return BriefCard.parse({ ...content, ...placement });
    case 'prototype':
      return PrototypeCard.parse({ ...content, ...placement, lastCheckRunId });
    case 'tasks':
      return TasksCard.parse({ ...content, ...placement });
  }
}

export function cardFrom(row: Row): Card {
  const content = CardContent.parse(json(row, 'content_json'));
  return assembleCard(
    content,
    {
      id: ObjectId.parse(text(row, 'id')),
      roomId: RoomId.parse(text(row, 'room_id')),
      ownerSponsorId: SponsorId.parse(text(row, 'owner_sponsor_id')),
      x: numeric(row, 'x'),
      y: numeric(row, 'y'),
      width: numeric(row, 'width'),
      height: numeric(row, 'height'),
      zIndex: numeric(row, 'z_index'),
      createdAt: text(row, 'created_at'),
      updatedAt: text(row, 'updated_at'),
    },
    optionalText(row, 'last_check_run_id'),
  );
}

export function revisionFrom(row: Row): Revision {
  return Revision.parse({
    revisionId: text(row, 'revision_id'),
    objectId: text(row, 'object_id'),
    parentRevisionId: optionalText(row, 'parent_revision_id'),
    seq: numeric(row, 'seq'),
    author: json(row, 'author_json'),
    payload: json(row, 'payload_json'),
    // Absent for content authored in the app; present for an import or a draft.
    ...(optionalJson(row, 'source_json') === null
      ? {}
      : { source: optionalJson(row, 'source_json') }),
    createdAt: text(row, 'created_at'),
  });
}

export function proposalFrom(row: Row): Proposal {
  return Proposal.parse({
    id: text(row, 'id'),
    roomId: text(row, 'room_id'),
    objectId: text(row, 'object_id'),
    baseRevisionId: text(row, 'base_revision_id'),
    payload: json(row, 'payload_json'),
    author: json(row, 'author_json'),
    origin: ProposalOrigin.parse(json(row, 'origin_json')),
    status: ProposalStatus.parse(text(row, 'status')),
    ...(optionalJson(row, 'row_scope_json') === null
      ? {}
      : { rowScope: optionalJson(row, 'row_scope_json') }),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
  });
}

export function commentFrom(row: Row): PinComment {
  return PinComment.parse({
    id: text(row, 'id'),
    roomId: text(row, 'room_id'),
    anchor: json(row, 'anchor_json'),
    author: json(row, 'author_json'),
    body: text(row, 'body'),
    parentCommentId: optionalText(row, 'parent_comment_id'),
    resolved: numeric(row, 'resolved') === 1,
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
  });
}

export function edgeFrom(row: Row): CausalEdge {
  const rationale = optionalText(row, 'rationale');
  return CausalEdge.parse({
    id: text(row, 'id'),
    roomId: text(row, 'room_id'),
    relation: text(row, 'relation'),
    from: json(row, 'from_json'),
    to: json(row, 'to_json'),
    ...(rationale === null ? {} : { rationale }),
    createdAt: text(row, 'created_at'),
  });
}

export function decisionFrom(row: Row): Decision {
  return Decision.parse({
    id: text(row, 'id'),
    objectId: text(row, 'object_id'),
    revisionId: text(row, 'revision_id'),
    baseRevisionId: text(row, 'base_revision_id'),
    kind: text(row, 'kind'),
    decidedBy: json(row, 'decided_by_json'),
    rationale: text(row, 'rationale'),
    ...(optionalText(row, 'origin') === null ? {} : { origin: optionalText(row, 'origin') }),
    createdAt: text(row, 'created_at'),
  });
}

export function reviewFrom(row: Row): ReviewRequest {
  return ReviewRequest.parse({
    id: text(row, 'id'),
    roomId: text(row, 'room_id'),
    objectId: text(row, 'object_id'),
    revisionId: text(row, 'revision_id'),
    requestedBy: json(row, 'requested_by_json'),
    reviewerSponsorId: text(row, 'reviewer_sponsor_id'),
    verdict: ReviewVerdict.parse(text(row, 'verdict')),
    findings: ReviewFinding.array().parse(json(row, 'findings_json')),
    createdAt: text(row, 'created_at'),
    decidedAt: optionalText(row, 'decided_at'),
  });
}

export function mergeFrom(row: Row): CherryPickRequest {
  return CherryPickRequest.parse({
    id: text(row, 'id'),
    roomId: text(row, 'room_id'),
    sourceBranchId: optionalText(row, 'source_branch_id'),
    sourceObjectId: text(row, 'source_object_id'),
    sourceRevisionId: text(row, 'source_revision_id'),
    targetObjectId: text(row, 'target_object_id'),
    targetRevisionId: text(row, 'target_revision_id'),
    parts: MergePart.array().parse(json(row, 'parts_json')),
    candidateRevisionId: optionalText(row, 'candidate_revision_id'),
    conflict: text(row, 'conflict'),
    status: MergeStatus.parse(text(row, 'status')),
    requestedBy: json(row, 'requested_by_json'),
    acceptedBy: optionalJson(row, 'accepted_by_json'),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
  });
}

export type StoredToken = {
  readonly token: ScopedToken;
  readonly actor: ActorIdentity;
};

export function storedTokenFrom(row: Row): StoredToken {
  const shareObjectId = optionalText(row, 'share_object_id');
  const token = ScopedToken.parse({
    tokenId: text(row, 'token_id'),
    sponsorId: text(row, 'sponsor_id'),
    roomId: text(row, 'room_id'),
    scopes: json(row, 'scopes_json'),
    issuedAt: text(row, 'issued_at'),
    expiresAt: text(row, 'expires_at'),
    // Present only on a share link's token, so the binding travels with the token.
    ...(shareObjectId === null ? {} : { share: { objectId: shareObjectId } }),
  });
  const kind = text(row, 'actor_kind');
  const agentSessionId = optionalText(row, 'agent_session_id');
  if (kind === 'human') {
    return { token, actor: { kind: 'human', sponsorId: token.sponsorId } };
  }
  if (kind === 'agent' && agentSessionId !== null) {
    return {
      token,
      actor: {
        kind: 'agent',
        sponsorId: token.sponsorId,
        agentSessionId: AgentSessionId.parse(agentSessionId),
      },
    };
  }
  throw new Error(`token ${token.tokenId} has no actor binding`);
}

export function branchFrom(row: Row): Branch {
  return Branch.parse({
    id: text(row, 'id'),
    roomId: text(row, 'room_id'),
    objectId: text(row, 'object_id'),
    name: text(row, 'name'),
    parentRevisionId: text(row, 'parent_revision_id'),
    headRevisionId: text(row, 'head_revision_id'),
    createdBy: json(row, 'created_by_json'),
    createdAt: text(row, 'created_at'),
  });
}

export function checkSuiteFrom(row: Row): CheckSuite {
  return CheckSuite.parse({
    id: text(row, 'id'),
    roomId: text(row, 'room_id'),
    objectId: text(row, 'object_id'),
    name: text(row, 'name'),
    checks: json(row, 'checks_json'),
    createdAt: text(row, 'created_at'),
  });
}

export function checkRunFrom(row: Row): CheckRun {
  return CheckRun.parse({
    id: text(row, 'id'),
    suiteId: text(row, 'suite_id'),
    roomId: text(row, 'room_id'),
    objectId: text(row, 'object_id'),
    revisionId: text(row, 'revision_id'),
    status: RunStatus.parse(text(row, 'status')),
    results: CheckResult.array().parse(json(row, 'results_json')),
    startedAt: text(row, 'started_at'),
    finishedAt: optionalText(row, 'finished_at'),
  });
}

export function loopFrom(row: Row): AutoresearchLoop {
  const bestVariantId = optionalText(row, 'best_variant_id');
  return AutoresearchLoop.parse({
    id: text(row, 'id'),
    roomId: text(row, 'room_id'),
    objectId: text(row, 'object_id'),
    suiteId: text(row, 'suite_id'),
    metricName: text(row, 'metric_name'),
    direction: text(row, 'direction'),
    iterationBudget: numeric(row, 'iteration_budget'),
    iterationsUsed: numeric(row, 'iterations_used'),
    status: text(row, 'status'),
    bestScore: optionalNumeric(row, 'best_score'),
    bestVariantId: bestVariantId === null ? null : VariantId.parse(bestVariantId),
    createdAt: text(row, 'created_at'),
  });
}

export function variantFrom(row: Row): Variant {
  const parentVariantId = optionalText(row, 'parent_variant_id');
  return Variant.parse({
    id: text(row, 'id'),
    loopId: text(row, 'loop_id'),
    branchId: text(row, 'branch_id'),
    label: text(row, 'label'),
    params: json(row, 'params_json'),
    revisionId: text(row, 'revision_id'),
    parentVariantId: parentVariantId === null ? null : VariantId.parse(parentVariantId),
    direction: { label: text(row, 'label'), rationale: optionalText(row, 'rationale') },
    createdAt: text(row, 'created_at'),
  });
}

export function trialFrom(row: Row): Trial {
  return Trial.parse({
    id: text(row, 'id'),
    loopId: text(row, 'loop_id'),
    variantId: text(row, 'variant_id'),
    runId: text(row, 'run_id'),
    score: numeric(row, 'score'),
    scoreDelta: numeric(row, 'score_delta'),
    outcome: TrialOutcome.parse(json(row, 'outcome_json')),
    measuredAt: text(row, 'measured_at'),
  });
}

/** The source a generated variant proposed, kept so a race is inspectable later. */
export function variantSourceFrom(row: Row): PrototypeSource {
  return PrototypeSource.parse(json(row, 'source_json'));
}

/** Where the last cherry-pick synthesis landed, and the branch it was built on. */
export type MergeAttemptRow = {
  readonly mergeBranchId: BranchId | null;
  readonly attemptRevisionId: RevisionId | null;
};

export function mergeAttemptFrom(row: Row): MergeAttemptRow {
  const mergeBranchId = optionalText(row, 'merge_branch_id');
  const attemptRevisionId = optionalText(row, 'attempt_revision_id');
  return {
    mergeBranchId: mergeBranchId === null ? null : BranchId.parse(mergeBranchId),
    attemptRevisionId: attemptRevisionId === null ? null : RevisionId.parse(attemptRevisionId),
  };
}

/**
 * One connected agent, with the revoke record. A revoked session keeps its row so the
 * owner can still see which agent was cut off and when.
 */
export type StoredAgentSession = {
  readonly session: AgentSession;
  readonly revokedAt: IsoDateTime | null;
};

export function agentSessionFrom(row: Row): StoredAgentSession {
  return {
    session: AgentSession.parse({
      id: text(row, 'id'),
      agentLabel: text(row, 'agent_label'),
      sponsorId: text(row, 'sponsor_id'),
      roomId: text(row, 'room_id'),
      startedAt: text(row, 'started_at'),
    }),
    revokedAt: optionalText(row, 'revoked_at'),
  };
}

/**
 * An invite link worth a bounded number of redemptions. `usedAt`/`usedBy` record the
 * FIRST redemption, so a code that has been redeemed can be told apart from one that
 * never existed, and `revokedAt` is the owner's kill switch for a code that leaked
 * before it was exhausted.
 */
export type StoredInvite = {
  readonly code: string;
  readonly roomId: RoomId;
  readonly role: RoomRole;
  readonly createdBy: SponsorId;
  readonly createdAt: IsoDateTime;
  readonly expiresAt: IsoDateTime;
  readonly usedAt: IsoDateTime | null;
  readonly usedBy: SponsorId | null;
  readonly revokedAt: IsoDateTime | null;
  readonly maxUses: number;
  readonly uses: number;
};

/**
 * How many times a code has really been redeemed. A row written before the `uses`
 * column existed carries its one redemption only as a set `used_at` with `uses` still
 * 0, so counting `uses` alone would hand an exhausted single-use link a second life.
 * Every exhaustion check goes through this helper, never the raw column.
 */
export function effectiveInviteUses(invite: StoredInvite): number {
  return Math.max(invite.uses, invite.usedAt === null ? 0 : 1);
}

/** One stored screenshot: the bytes and what a client needs to render them. */
export type StoredScreenshot = {
  readonly runId: RunId;
  readonly roomId: RoomId;
  readonly objectId: ObjectId;
  readonly revisionId: RevisionId;
  readonly viewport: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly bytes: Buffer;
  readonly createdAt: IsoDateTime;
};

/** One live-state row, mapped to the protocol entry the snapshot carries. */
export function stateEntryFrom(row: Row): StateEntry {
  return StateEntry.parse({
    key: text(row, 'key'),
    value: json(row, 'value_json'),
    updatedBy: json(row, 'updated_by_json'),
    updatedAt: text(row, 'updated_at'),
    stateSeq: numeric(row, 'state_seq'),
  });
}

/** One append-only re-base record: what the proposal became and the run that measured it. */
export type StoredProposalRebase = {
  readonly id: RebaseId;
  readonly roomId: RoomId;
  readonly proposalId: ProposalId;
  readonly objectId: ObjectId;
  readonly fromBaseRevisionId: RevisionId;
  readonly fromPayload: unknown;
  readonly toBaseRevisionId: RevisionId;
  readonly payload: unknown;
  /** Null when the card has no check bar to re-run (a brief or a tasks card). */
  readonly runId: RunId | null;
  /** The room sequence it was broadcast at; null only if the process died before stamping. */
  readonly seq: number | null;
  readonly createdAt: IsoDateTime;
};

export function proposalRebaseFrom(row: Row): StoredProposalRebase {
  return {
    id: RebaseId.parse(text(row, 'id')),
    roomId: RoomId.parse(text(row, 'room_id')),
    proposalId: ProposalId.parse(text(row, 'proposal_id')),
    objectId: ObjectId.parse(text(row, 'object_id')),
    fromBaseRevisionId: RevisionId.parse(text(row, 'from_base_id')),
    fromPayload: json(row, 'from_payload_json'),
    toBaseRevisionId: RevisionId.parse(text(row, 'to_base_id')),
    payload: json(row, 'payload_json'),
    runId: optionalText(row, 'run_id') === null ? null : RunId.parse(optionalText(row, 'run_id')),
    seq: optionalNumeric(row, 'seq'),
    createdAt: text(row, 'created_at'),
  };
}

/** One room-scoped provider row. `apiKey` is read only to build the outbound client. */
export function roomProviderFrom(row: Row): RoomProvider {
  return {
    roomId: RoomId.parse(text(row, 'room_id')),
    baseUrl: text(row, 'base_url'),
    model: text(row, 'model'),
    apiKey: text(row, 'api_key'),
    updatedAt: text(row, 'updated_at'),
    updatedBy: text(row, 'updated_by'),
  };
}

export function inviteFrom(row: Row): StoredInvite {
  return {
    code: text(row, 'code'),
    roomId: RoomId.parse(text(row, 'room_id')),
    role: RoomRole.parse(text(row, 'role')),
    createdBy: SponsorId.parse(text(row, 'created_by')),
    createdAt: text(row, 'created_at'),
    expiresAt: text(row, 'expires_at'),
    usedAt: optionalText(row, 'used_at'),
    usedBy: optionalText(row, 'used_by') === null ? null : SponsorId.parse(text(row, 'used_by')),
    revokedAt: optionalText(row, 'revoked_at'),
    maxUses: numeric(row, 'max_uses'),
    uses: numeric(row, 'uses'),
  };
}

/** One row of the card-delegate log: a hand-over, or the clearing of one. */
export type StoredDelegate = {
  readonly objectId: ObjectId;
  readonly sponsorId: SponsorId | null;
  readonly setBy: ActorIdentity;
  readonly createdAt: IsoDateTime;
};

export function delegateFrom(row: Row): StoredDelegate {
  return {
    objectId: ObjectId.parse(text(row, 'object_id')),
    sponsorId: optionalText(row, 'sponsor_id') === null
      ? null
      : SponsorId.parse(optionalText(row, 'sponsor_id')),
    setBy: ActorIdentity.parse(json(row, 'set_by_json')),
    createdAt: IsoDateTime.parse(text(row, 'created_at')),
  };
}
