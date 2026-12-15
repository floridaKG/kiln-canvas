import {
  AgentSessionId,
  BranchId,
  CheckId,
  CommentId,
  DecisionId,
  EdgeId,
  ItemId,
  LoopId,
  MergeRequestId,
  ObjectId,
  ProposalId,
  ReviewId,
  RebaseId,
  RevisionId,
  RoomId,
  RunId,
  SponsorId,
  SuiteId,
  TokenId,
  TrialId,
  VariantId,
} from '@kiln/protocol';
import { randomBytes } from 'node:crypto';

/**
 * Ids are minted here and nowhere else: every factory parses its own output, so a
 * generator change that breaks the `prefix_body` contract fails at the mint rather
 * than at the first client that reads the id.
 */
function idBody(): string {
  return randomBytes(8).toString('hex');
}

export function newRoomId(): RoomId {
  return RoomId.parse(`room_${idBody()}`);
}

export function newSponsorId(): SponsorId {
  return SponsorId.parse(`spn_${idBody()}`);
}

export function newObjectId(): ObjectId {
  return ObjectId.parse(`obj_${idBody()}`);
}

export function newRevisionId(): RevisionId {
  return RevisionId.parse(`rev_${idBody()}`);
}

export function newProposalId(): ProposalId {
  return ProposalId.parse(`prp_${idBody()}`);
}

export function newCommentId(): CommentId {
  return CommentId.parse(`cmt_${idBody()}`);
}

export function newEdgeId(): EdgeId {
  return EdgeId.parse(`edg_${idBody()}`);
}

export function newDecisionId(): DecisionId {
  return DecisionId.parse(`dec_${idBody()}`);
}

export function newReviewId(): ReviewId {
  return ReviewId.parse(`rvw_${idBody()}`);
}

export function newMergeRequestId(): MergeRequestId {
  return MergeRequestId.parse(`mrg_${idBody()}`);
}

export function newItemId(): ItemId {
  return ItemId.parse(`itm_${idBody()}`);
}

export function newCheckId(): CheckId {
  return CheckId.parse(`chk_${idBody()}`);
}

export function newBranchId(): BranchId {
  return BranchId.parse(`brn_${idBody()}`);
}

export function newSuiteId(): SuiteId {
  return SuiteId.parse(`sut_${idBody()}`);
}

export function newRunId(): RunId {
  return RunId.parse(`run_${idBody()}`);
}

export function newLoopId(): LoopId {
  return LoopId.parse(`lop_${idBody()}`);
}

export function newVariantId(): VariantId {
  return VariantId.parse(`var_${idBody()}`);
}

export function newTrialId(): TrialId {
  return TrialId.parse(`tri_${idBody()}`);
}

export function newAgentSessionId(): AgentSessionId {
  return AgentSessionId.parse(`ags_${idBody()}`);
}

export function newRebaseId(): RebaseId {
  return RebaseId.parse(`reb_${idBody()}`);
}

/** One row of the append-only card-delegate log. */
export function newDelegateId(): string {
  return `dlg_${idBody()}`;
}

export function newTokenId(): TokenId {
  return TokenId.parse(`tok_${idBody()}`);
}

/** Bearer secret handed to the client once; only its hash is stored. */
export function newTokenSecret(): string {
  return randomBytes(32).toString('base64url');
}
