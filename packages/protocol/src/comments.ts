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
