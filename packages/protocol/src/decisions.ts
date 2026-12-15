import { z } from 'zod';
import { HumanActor } from './identity.js';
import { DecisionId, ObjectId, RevisionId } from './ids.js';
import { IsoDateTime, boundedString } from './primitives.js';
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
export const Decision = z.strictObject({
  id: DecisionId,
  objectId: ObjectId,
  revisionId: RevisionId,
  baseRevisionId: RevisionId,
  kind: DecisionKind,
  decidedBy: HumanActor,
  rationale: boundedString(2000),
  createdAt: IsoDateTime,
});
export type Decision = z.infer<typeof Decision>;

/**
 * Compare view model: two revisions of the same object side by side, used for the
 * human Compare/Accept flow over a cherry-pick candidate.
 */
export const RevisionComparison = z
  .strictObject({
    objectId: ObjectId,
    left: Revision,
    right: Revision,
  })
  .refine(
    (comparison) =>
      comparison.left.objectId === comparison.objectId &&
      comparison.right.objectId === comparison.objectId,
    { message: 'compared revisions must belong to the comparison object' },
  );
export type RevisionComparison = z.infer<typeof RevisionComparison>;
