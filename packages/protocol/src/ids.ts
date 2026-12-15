import { z } from 'zod';

/**
 * Every identifier carries its kind as a prefix, so an id can be validated on its
 * own (no lookup) and a revision id can never be smuggled into a card field.
 * Prefixes are mutually exclusive: none is a prefix of another, so cross-kind
 * parsing fails on the literal prefix rather than on a length heuristic.
 */
const ID_BODY = '[0-9a-z]{4,40}';

function prefixedId<const Brand extends string>(prefix: string) {
  return z
    .string()
    .regex(new RegExp(`^${prefix}_${ID_BODY}$`), `expected ${prefix}_<id>`)
    .brand<Brand>();
}

export const RoomId = prefixedId<'RoomId'>('room');
export type RoomId = z.infer<typeof RoomId>;

export const ObjectId = prefixedId<'ObjectId'>('obj');
export type ObjectId = z.infer<typeof ObjectId>;

export const RevisionId = prefixedId<'RevisionId'>('rev');
export type RevisionId = z.infer<typeof RevisionId>;

export const SponsorId = prefixedId<'SponsorId'>('spn');
export type SponsorId = z.infer<typeof SponsorId>;

export const DecisionId = prefixedId<'DecisionId'>('dec');
export type DecisionId = z.infer<typeof DecisionId>;

export const AgentSessionId = prefixedId<'AgentSessionId'>('ags');
export type AgentSessionId = z.infer<typeof AgentSessionId>;

export const ProposalId = prefixedId<'ProposalId'>('prp');
export type ProposalId = z.infer<typeof ProposalId>;

export const CommentId = prefixedId<'CommentId'>('cmt');
export type CommentId = z.infer<typeof CommentId>;

export const EdgeId = prefixedId<'EdgeId'>('edg');
export type EdgeId = z.infer<typeof EdgeId>;

export const CheckId = prefixedId<'CheckId'>('chk');
export type CheckId = z.infer<typeof CheckId>;

export const SuiteId = prefixedId<'SuiteId'>('sut');
export type SuiteId = z.infer<typeof SuiteId>;

export const RunId = prefixedId<'RunId'>('run');
export type RunId = z.infer<typeof RunId>;

export const LoopId = prefixedId<'LoopId'>('lop');
export type LoopId = z.infer<typeof LoopId>;

export const VariantId = prefixedId<'VariantId'>('var');
export type VariantId = z.infer<typeof VariantId>;

export const TrialId = prefixedId<'TrialId'>('tri');
export type TrialId = z.infer<typeof TrialId>;

export const BranchId = prefixedId<'BranchId'>('brn');
export type BranchId = z.infer<typeof BranchId>;

export const MergeRequestId = prefixedId<'MergeRequestId'>('mrg');
export type MergeRequestId = z.infer<typeof MergeRequestId>;

export const ReviewId = prefixedId<'ReviewId'>('rvw');
export type ReviewId = z.infer<typeof ReviewId>;

export const RebaseId = prefixedId<'RebaseId'>('reb');
export type RebaseId = z.infer<typeof RebaseId>;

export const TokenId = prefixedId<'TokenId'>('tok');
export type TokenId = z.infer<typeof TokenId>;

export const ItemId = prefixedId<'ItemId'>('itm');
export type ItemId = z.infer<typeof ItemId>;

/** Client-generated correlation id for REST request/response pairing. */
export const RequestId = prefixedId<'RequestId'>('req');
export type RequestId = z.infer<typeof RequestId>;
