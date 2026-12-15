import { z } from 'zod';
import { ActorIdentity, HumanActor } from './identity.js';
import {
  BranchId,
  MergeRequestId,
  ObjectId,
  RevisionId,
  RoomId,
} from './ids.js';
import { IsoDateTime, Selector, boundedString } from './primitives.js';

export const MergeConflictState = z.enum(['none', 'conflicted', 'resolved']);
export type MergeConflictState = z.infer<typeof MergeConflictState>;

export const MergeStatus = z.enum(['draft', 'ready', 'accepted', 'rejected']);
export type MergeStatus = z.infer<typeof MergeStatus>;

export const MergeGranularity = z.enum(['element', 'section']);
export type MergeGranularity = z.infer<typeof MergeGranularity>;

/** One selected winning part of the source, at element or section granularity. */
export const MergePart = z.strictObject({
  selector: Selector,
  granularity: MergeGranularity,
  label: boundedString(120).optional(),
});
export type MergePart = z.infer<typeof MergePart>;

/**
 * Cherry-pick merge: fuse selected parts of a source branch/revision into a target
 * revision, producing a synthesized candidate for a human to accept. Acceptance is
 * recorded as a `HumanActor`, so an agent cannot sign it off.
 */
export const CherryPickRequest = z
  .strictObject({
    id: MergeRequestId,
    roomId: RoomId,
    sourceBranchId: BranchId.nullable(),
    sourceObjectId: ObjectId,
    sourceRevisionId: RevisionId,
    targetObjectId: ObjectId,
    targetRevisionId: RevisionId,
    parts: z.array(MergePart).min(1),
    candidateRevisionId: RevisionId.nullable(),
    conflict: MergeConflictState,
    status: MergeStatus,
    requestedBy: ActorIdentity,
    acceptedBy: HumanActor.nullable(),
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
  })
  .refine(
    (request) =>
      request.status === 'accepted'
        ? request.acceptedBy !== null && request.candidateRevisionId !== null
        : true,
    { message: 'an accepted merge needs the accepting human and a candidate revision' },
  )
  .refine((request) => request.sourceObjectId !== request.targetObjectId, {
    message: 'a merge needs distinct source and target cards',
  });
export type CherryPickRequest = z.infer<typeof CherryPickRequest>;
