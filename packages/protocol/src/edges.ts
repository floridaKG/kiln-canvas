import { z } from 'zod';
import { EdgeId, ObjectId, RevisionId, RoomId } from './ids.js';
import { IsoDateTime } from './primitives.js';

export const EdgeRelation = z.enum(['drives', 'revises', 'verifies', 'merges']);
export type EdgeRelation = z.infer<typeof EdgeRelation>;

/**
 * Edge endpoints name either a whole card or a specific revision of one. Only a
 * revision endpoint pins `sourceRevisionId`, so only those can go stale.
 */
export const EdgeEndpoint = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('object'), objectId: ObjectId }),
  z.strictObject({ kind: z.literal('revision'), objectId: ObjectId, revisionId: RevisionId }),
]);
export type EdgeEndpoint = z.infer<typeof EdgeEndpoint>;

export const CausalEdge = z
  .strictObject({
    id: EdgeId,
    roomId: RoomId,
    relation: EdgeRelation,
    from: EdgeEndpoint,
    to: EdgeEndpoint,
    rationale: z.string().max(1000).optional(),
    createdAt: IsoDateTime,
  })
  .refine((edge) => !sameEndpoint(edge.from, edge.to), {
    message: 'an edge cannot point at itself',
  });
export type CausalEdge = z.infer<typeof CausalEdge>;

function sameEndpoint(a: EdgeEndpoint, b: EdgeEndpoint): boolean {
  return (
    a.kind === b.kind &&
    a.objectId === b.objectId &&
    (a.kind !== 'revision' || b.kind !== 'revision' || a.revisionId === b.revisionId)
  );
}

/** A dependent card whose causal source has moved on since the edge was built. */
export const StalenessRecord = z.strictObject({
  edgeId: EdgeId,
  objectId: ObjectId,
  sourceObjectId: ObjectId,
  staleSinceRevisionId: RevisionId,
  detectedAt: IsoDateTime,
});
export type StalenessRecord = z.infer<typeof StalenessRecord>;

/**
 * Marks every downstream card that is stale because its edge's source revision is
 * no longer that source card's head. `heads` maps each source card to the
 * revision currently landed on it.
 */
export function evaluateStaleness(
  edges: readonly CausalEdge[],
  heads: ReadonlyMap<ObjectId, RevisionId>,
  detectedAt: IsoDateTime,
): StalenessRecord[] {
  const records: StalenessRecord[] = [];
  for (const edge of edges) {
    if (edge.from.kind !== 'revision') continue;
    const current = heads.get(edge.from.objectId);
    if (current !== undefined && current !== edge.from.revisionId) {
      records.push({
        edgeId: edge.id,
        objectId: edge.to.objectId,
        sourceObjectId: edge.from.objectId,
        staleSinceRevisionId: current,
        detectedAt,
      });
    }
  }
  return records;
}
