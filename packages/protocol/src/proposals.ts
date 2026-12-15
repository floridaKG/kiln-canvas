import { z } from 'zod';
import { ActorIdentity } from './identity.js';
import { CommentId, EdgeId, ObjectId, ProposalId, RevisionId, RoomId } from './ids.js';
import { SharedRevisionPayload } from './privacy.js';
import { IsoDateTime } from './primitives.js';

export const ProposalStatus = z.enum(['open', 'accepted', 'rejected', 'withdrawn']);
export type ProposalStatus = z.infer<typeof ProposalStatus>;

/**
 * How a proposal came to exist. A forward ripple follows a causal edge when the
 * source (e.g. `brief`) revision moved; a reverse ripple carries an insight from a
 * prototype or a pin comment back to `brief`/`tasks`.
 */
export const ProposalOrigin = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('direct') }),
  z.strictObject({
    kind: z.literal('forward-ripple'),
    sourceObjectId: ObjectId,
    sourceRevisionId: RevisionId,
    edgeId: EdgeId,
  }),
  z.strictObject({
    kind: z.literal('reverse-ripple'),
    sourceObjectId: ObjectId,
    sourceRevisionId: RevisionId,
    edgeId: EdgeId,
    commentId: CommentId.nullable(),
  }),
]);
export type ProposalOrigin = z.infer<typeof ProposalOrigin>;

/**
 * What a client may send to propose a change. It has no `id`, `author`, `status`
 * or timestamps: the server derives all four from the authenticated session, so
 * attribution and lifecycle cannot be claimed by the caller.
 */
export const ProposalDraft = z.strictObject({
  objectId: ObjectId,
  baseRevisionId: RevisionId,
  payload: SharedRevisionPayload,
});
export type ProposalDraft = z.infer<typeof ProposalDraft>;

export const Proposal = z.strictObject({
  id: ProposalId,
  roomId: RoomId,
  objectId: ObjectId,
  baseRevisionId: RevisionId,
  payload: SharedRevisionPayload,
  author: ActorIdentity,
  origin: ProposalOrigin,
  status: ProposalStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Proposal = z.infer<typeof Proposal>;
