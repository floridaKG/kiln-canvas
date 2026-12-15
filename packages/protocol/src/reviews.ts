import { z } from 'zod';
import { ActorIdentity } from './identity.js';
import { CommentId, ObjectId, ReviewId, RevisionId, RoomId, SponsorId } from './ids.js';
import { IsoDateTime, Selector, boundedString } from './primitives.js';

export const ReviewVerdict = z.enum(['pending', 'changes_suggested', 'approved']);
export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

export const FindingSeverity = z.enum(['blocking', 'major', 'minor', 'nit']);
export type FindingSeverity = z.infer<typeof FindingSeverity>;

/** An agent may file findings; it may never turn them into an approval. */
export const ReviewFinding = z.strictObject({
  severity: FindingSeverity,
  message: boundedString(1000),
  selector: Selector.optional(),
  commentId: CommentId.optional(),
});
export type ReviewFinding = z.infer<typeof ReviewFinding>;

export const ReviewRequest = z
  .strictObject({
    id: ReviewId,
    roomId: RoomId,
    objectId: ObjectId,
    revisionId: RevisionId,
    requestedBy: ActorIdentity,
    reviewerSponsorId: SponsorId,
    verdict: ReviewVerdict,
    findings: z.array(ReviewFinding),
    createdAt: IsoDateTime,
    decidedAt: IsoDateTime.nullable(),
  })
  .refine(
    (review) => (review.verdict === 'pending' ? review.decidedAt === null : review.decidedAt !== null),
    { message: 'a decided review must carry decidedAt, a pending review must not' },
  );
export type ReviewRequest = z.infer<typeof ReviewRequest>;
