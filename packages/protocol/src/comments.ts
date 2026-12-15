import { z } from 'zod';
import { ActorIdentity } from './identity.js';
import { CommentId, ObjectId, RevisionId, RoomId } from './ids.js';
import { FiniteNumber, IsoDateTime, boundedString } from './primitives.js';

/** Pin position plus what the pin is attached to, if anything. */
export const CommentAnchor = z.strictObject({
  x: FiniteNumber,
  y: FiniteNumber,
  objectId: ObjectId.nullable(),
  revisionId: RevisionId.nullable(),
  /**
   * A CSS selector into the anchored prototype's DOM, so a pin survives reload by
   * re-attaching to the element instead of only the x/y point. Omitted (or null) on
   * every anchor written before the field existed, and meaningless anywhere a
   * selector cannot resolve, which the authority refuses at creation time.
   */
  selector: boundedString(500).nullable().optional(),
});
export type CommentAnchor = z.infer<typeof CommentAnchor>;

export const PinComment = z.strictObject({
  id: CommentId,
  roomId: RoomId,
  anchor: CommentAnchor,
  author: ActorIdentity,
  body: boundedString(4000),
  parentCommentId: CommentId.nullable(),
  resolved: z.boolean(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type PinComment = z.infer<typeof PinComment>;
