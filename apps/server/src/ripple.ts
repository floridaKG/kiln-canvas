import type {
  CommentId,
  EdgeId,
  ObjectId,
  ProposalOrigin,
  RevisionId,
  StalenessRecord,
} from '@kiln/protocol';

/**
 * The two ripple origins are derived, never sent. A caller says *which* upstream
 * revision moved or *which* pin comment carries the insight; the edge, the source
 * revision and the comment id come from the room, so nobody can aim a ripple at a
 * dependency they invented.
 */
export function forwardRippleOrigin(record: StalenessRecord): ProposalOrigin {
  return {
    kind: 'forward-ripple',
    sourceObjectId: record.sourceObjectId,
    sourceRevisionId: record.staleSinceRevisionId,
    edgeId: record.edgeId,
  };
}

export function reverseRippleOrigin(input: {
  readonly sourceObjectId: ObjectId;
  readonly sourceRevisionId: RevisionId;
  readonly edgeId: EdgeId;
  readonly commentId: CommentId;
}): ProposalOrigin {
  return {
    kind: 'reverse-ripple',
    sourceObjectId: input.sourceObjectId,
    sourceRevisionId: input.sourceRevisionId,
    edgeId: input.edgeId,
    commentId: input.commentId,
  };
}
