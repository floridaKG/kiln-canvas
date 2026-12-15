import { z } from 'zod';
import { ActorIdentity } from './identity.js';
import { BranchId, ObjectId, RevisionId, RoomId } from './ids.js';
import { SharedRevisionPayload } from './privacy.js';
import { IsoDateTime, boundedString } from './primitives.js';

/** Per-object, monotonic, 1-based. A gap or a repeat means the chain is broken. */
export const RevisionSeq = z.number().int().min(1);
export type RevisionSeq = z.infer<typeof RevisionSeq>;

/**
 * Where a revision's content came from, when it was not typed into the app.
 *
 * An imported brief names the URL it was fetched from (or the digest of the text
 * that was pasted); a prototype the provider drafted names the brief it was drafted
 * from. A reader can therefore tell generated content from authored content without
 * guessing, and an import is idempotent per source because the source is on the
 * revision rather than in a side table.
 */
export const RevisionSource = z.strictObject({
  kind: z.enum(['import-url', 'import-markdown', 'import-note', 'generated']),
  /** The URL, `sha256:<hex>` of the pasted text, or the id of the brief it came from. */
  ref: boundedString(1000),
  /** When the content was fetched; null for text that was pasted rather than fetched. */
  fetchedAt: IsoDateTime.nullable(),
});
export type RevisionSource = z.infer<typeof RevisionSource>;

/**
 * A landed revision. Identity, sequence and timestamp are assigned by the server,
 * every field is strict, and the parsed value is frozen, so nothing a client sends
 * can rewrite a revision that already exists: a change is only ever a new revision
 * whose `parentRevisionId` points at this one.
 *
 * `source` is absent for content authored in the app, which is the common case.
 */
export const Revision = z
  .strictObject({
    revisionId: RevisionId,
    objectId: ObjectId,
    parentRevisionId: RevisionId.nullable(),
    seq: RevisionSeq,
    author: ActorIdentity,
    payload: SharedRevisionPayload,
    source: RevisionSource.optional(),
    createdAt: IsoDateTime,
  })
  .readonly();
export type Revision = z.infer<typeof Revision>;

/**
 * A competing line of work on one prototype. Two branches off the same parent
 * revision let variants race, and a cherry-pick merge joins their winning parts.
 */
export const Branch = z.strictObject({
  id: BranchId,
  roomId: RoomId,
  objectId: ObjectId,
  name: boundedString(80),
  parentRevisionId: RevisionId,
  headRevisionId: RevisionId,
  createdBy: ActorIdentity,
  createdAt: IsoDateTime,
});
export type Branch = z.infer<typeof Branch>;

export type RevisionChainError =
  | { readonly code: 'mixed-objects'; readonly revisionId: RevisionId; readonly objectId: ObjectId }
  | { readonly code: 'duplicate-revision'; readonly revisionId: RevisionId }
  | { readonly code: 'duplicate-sequence'; readonly seq: RevisionSeq }
  | { readonly code: 'missing-root' }
  | { readonly code: 'multiple-roots'; readonly count: number }
  | { readonly code: 'root-sequence'; readonly revisionId: RevisionId; readonly seq: RevisionSeq }
  | {
      readonly code: 'missing-parent';
      readonly revisionId: RevisionId;
      readonly parentRevisionId: RevisionId;
    }
  | {
      readonly code: 'parent-sequence-mismatch';
      readonly revisionId: RevisionId;
      readonly parentRevisionId: RevisionId;
      readonly expectedParentSeq: RevisionSeq;
      readonly parentSeq: RevisionSeq;
    }
  | { readonly code: 'sequence-gap'; readonly expectedSeq: RevisionSeq; readonly foundSeq: RevisionSeq };

export type RevisionChainResult =
  | { readonly ok: true; readonly head: Revision | null }
  | { readonly ok: false; readonly errors: readonly RevisionChainError[] };

/**
 * Validates that a set of revisions forms one append-only chain: a single root at
 * seq 1, contiguous sequence numbers, every parent present and exactly one behind.
 * Input order is irrelevant; the chain is read through `seq`.
 */
export function validateRevisionChain(revisions: readonly Revision[]): RevisionChainResult {
  const first = revisions[0];
  if (first === undefined) return { ok: true, head: null };

  const errors: RevisionChainError[] = [];
  const byId = new Map<RevisionId, Revision>();
  const bySeq = new Map<RevisionSeq, Revision>();

  for (const revision of revisions) {
    if (revision.objectId !== first.objectId) {
      errors.push({
        code: 'mixed-objects',
        revisionId: revision.revisionId,
        objectId: revision.objectId,
      });
    }
    if (byId.has(revision.revisionId)) {
      errors.push({ code: 'duplicate-revision', revisionId: revision.revisionId });
    } else {
      byId.set(revision.revisionId, revision);
    }
    if (bySeq.has(revision.seq)) {
      errors.push({ code: 'duplicate-sequence', seq: revision.seq });
    } else {
      bySeq.set(revision.seq, revision);
    }
  }

  const roots = revisions.filter((revision) => revision.parentRevisionId === null);
  if (roots.length === 0) {
    errors.push({ code: 'missing-root' });
  } else if (roots.length > 1) {
    errors.push({ code: 'multiple-roots', count: roots.length });
  }

  for (const revision of revisions) {
    const parentRevisionId = revision.parentRevisionId;
    if (parentRevisionId === null) {
      if (revision.seq !== 1) {
        errors.push({ code: 'root-sequence', revisionId: revision.revisionId, seq: revision.seq });
      }
      continue;
    }
    const parent = byId.get(parentRevisionId);
    if (parent === undefined) {
      errors.push({ code: 'missing-parent', revisionId: revision.revisionId, parentRevisionId });
      continue;
    }
    if (parent.seq !== revision.seq - 1) {
      errors.push({
        code: 'parent-sequence-mismatch',
        revisionId: revision.revisionId,
        parentRevisionId,
        expectedParentSeq: revision.seq - 1,
        parentSeq: parent.seq,
      });
    }
  }

  const seqs = [...bySeq.keys()].sort((a, b) => a - b);
  for (const [index, seq] of seqs.entries()) {
    const expectedSeq = index + 1;
    if (seq !== expectedSeq) {
      errors.push({ code: 'sequence-gap', expectedSeq, foundSeq: seq });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const head = revisions.reduce((highest, revision) =>
    revision.seq > highest.seq ? revision : highest,
  );
  return { ok: true, head };
}
