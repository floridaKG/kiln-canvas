import { z } from 'zod';
import { ActorIdentity } from './identity.js';
import { CommentId, EdgeId, ItemId, ObjectId, ProposalId, RevisionId, RoomId } from './ids.js';
import { SharedRevisionPayload } from './privacy.js';
import { IsoDateTime } from './primitives.js';
import { TaskStatus, type TasksContent } from './cards.js';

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

/**
 * The one row a task proposal is about, and the fields it changes.
 *
 * A row change is why two agents can claim two different rows of one card at once: the
 * proposal is not a whole-card draft pinned to a base, so a second row moving does not
 * make the first stale. `at` is carried so a client can show when the claim was made,
 * which the landed revision records as its own time.
 */
export const RowChange = z
  .strictObject({
    owner: ActorIdentity.nullable().optional(),
    status: TaskStatus.optional(),
    selfServe: z.boolean().optional(),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined), {
    message: 'a row change must change at least one field',
  });
export type RowChange = z.infer<typeof RowChange>;

export const RowScope = z.strictObject({
  rowId: ItemId,
  changes: RowChange,
});
export type RowScope = z.infer<typeof RowScope>;

/**
 * Applies a row change to a tasks card's content, returning new content. The card is
 * the unit of storage, so this is how one row moves without rewriting the rest: the
 * caller applies it to whatever the head is *now*, which is what makes two claims on
 * different rows independent.
 */
export function applyRowChange(content: TasksContent, scope: RowScope): TasksContent {
  const index = content.rows.findIndex((row) => row.id === scope.rowId);
  if (index < 0) throw new Error(`task row ${scope.rowId} is not on card ${content.title}`);
  const row = content.rows[index];
  if (row === undefined) throw new Error(`task row ${scope.rowId} is not on card ${content.title}`);
  const { owner, status, selfServe } = scope.changes;
  const next = {
    ...row,
    ...(owner === undefined ? {} : { owner }),
    ...(status === undefined ? {} : { status }),
    ...(selfServe === undefined ? {} : { selfServe }),
  };
  const rows = [...content.rows];
  rows[index] = next;
  return { ...content, rows };
}

export const Proposal = z.strictObject({
  id: ProposalId,
  roomId: RoomId,
  objectId: ObjectId,
  baseRevisionId: RevisionId,
  payload: SharedRevisionPayload,
  author: ActorIdentity,
  origin: ProposalOrigin,
  status: ProposalStatus,
  /**
   * Present when the proposal changes one row of a tasks card rather than the whole
   * card. Such a proposal never goes stale on its base and lands by applying this
   * change to the head as it is at decision time.
   */
  rowScope: RowScope.optional(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Proposal = z.infer<typeof Proposal>;
