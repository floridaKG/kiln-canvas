import { z } from 'zod';
import { RevisionDiff } from './diff.js';
import { HumanActor } from './identity.js';
import { DecisionId, ObjectId, RevisionId } from './ids.js';
import { IsoDateTime, boundedString } from './primitives.js';
import { Proposal } from './proposals.js';
import { Revision } from './revisions.js';

/**
 * `keep`/`discard` close an autoresearch trial, `approve`/`decline` answer a
 * review request, `restore` brings back a historical revision.
 */
export const DecisionKind = z.enum(['approve', 'decline', 'keep', 'discard', 'restore']);
export type DecisionKind = z.infer<typeof DecisionKind>;

/**
 * `decidedBy` is a `HumanActor`, not an `ActorIdentity`: an agent-signed decision
 * cannot even be parsed, which is the record-level half of human-only promotion.
 * `baseRevisionId` names the revision that was current when the human reviewed, so
 * a stale approval can be detected and refused with HTTP 409 semantics.
 */
/**
 * How a decision came to exist. The kit's changelog reports it, because an engineer
 * pulling a delta wants to know whether a human cleared a backlog item from the
 * approval queue or accepted a specific comparison by hand.
 */
export const DecisionOrigin = z.enum(['revision-compare', 'approval-queue', 'restore']);
export type DecisionOrigin = z.infer<typeof DecisionOrigin>;

export const Decision = z.strictObject({
  id: DecisionId,
  objectId: ObjectId,
  revisionId: RevisionId,
  baseRevisionId: RevisionId,
  kind: DecisionKind,
  decidedBy: HumanActor,
  rationale: boundedString(2000),
  /** Optional: a decision recorded before this field existed has no origin. */
  origin: DecisionOrigin.optional(),
  createdAt: IsoDateTime,
});
export type Decision = z.infer<typeof Decision>;

/**
 * Compare view model: two revisions of the same object side by side, used for the
 * human Compare/Accept flow over a cherry-pick candidate.
 *
 * `diff` is optional and additive: a comparison built before typed diffs existed
 * still parses, and a client that receives it renders the change without deriving
 * anything from the two payloads itself.
 */
export const RevisionComparison = z
  .strictObject({
    objectId: ObjectId,
    left: Revision,
    right: Revision,
    diff: RevisionDiff.optional(),
  })
  .refine(
    (comparison) =>
      comparison.left.objectId === comparison.objectId &&
      comparison.right.objectId === comparison.objectId,
    { message: 'compared revisions must belong to the comparison object' },
  );
export type RevisionComparison = z.infer<typeof RevisionComparison>;

/**
 * The other half of Compare: an open proposal against the revision it was drafted
 * on. Its right-hand side is a `Proposal`, not a `Revision`, because nothing has
 * landed yet, so it cannot be the same shape as `RevisionComparison`.
 */
export const ProposalComparison = z
  .strictObject({
    objectId: ObjectId,
    baseRevision: Revision,
    proposal: Proposal,
    diff: RevisionDiff,
  })
  .refine(
    (comparison) =>
      comparison.baseRevision.objectId === comparison.objectId &&
      comparison.proposal.objectId === comparison.objectId,
    { message: 'compared proposal and base revision must belong to the comparison object' },
  );
export type ProposalComparison = z.infer<typeof ProposalComparison>;

/** What `GET /rooms/:roomId/compare` answers, whichever side the caller named. */
export const CompareResult = z.union([RevisionComparison, ProposalComparison]);
export type CompareResult = z.infer<typeof CompareResult>;
