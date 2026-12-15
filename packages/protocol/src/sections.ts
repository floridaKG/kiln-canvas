import { z } from 'zod';
import { BranchId, ObjectId, RevisionId } from './ids.js';
import { boundedString } from './primitives.js';

/**
 * One top-level section of a prototype revision, found in its TSX.
 *
 * The rule, and the only rule: the sections are the JSX elements that sit directly
 * inside the root element the default-exported component returns. A section's key is,
 * in order of preference, its `id` attribute, its `data-section` attribute, or
 * `<tag>#<n>` where n is its 1-based position among the root's element children. Line
 * numbers are 1-based and refer to the revision's TSX, so a client can open the source
 * at the section it is naming.
 */
export const PrototypeSection = z.strictObject({
  key: boundedString(120),
  label: boundedString(200),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
});
export type PrototypeSection = z.infer<typeof PrototypeSection>;

/** Every section of one revision, in the order the JSX renders them. */
export const PrototypeSectionIndex = z.strictObject({
  objectId: ObjectId,
  revisionId: RevisionId,
  sections: z.array(PrototypeSection).max(50),
});
export type PrototypeSectionIndex = z.infer<typeof PrototypeSectionIndex>;

/** One branch's contribution: this branch, this revision, these sections, in order. */
export const ComposeSectionPart = z.strictObject({
  fromBranchId: BranchId,
  revisionId: RevisionId,
  sectionKeys: z.array(boundedString(120)).min(1).max(20),
});
export type ComposeSectionPart = z.infer<typeof ComposeSectionPart>;

/**
 * A compose names the branches it takes from, never the source itself: the server reads
 * each section out of the revision it was told to read and splices them in the order
 * given. Two parts are required — a compose of one branch is a copy, not a merge — and
 * the same section may not come from both sides.
 */
export const ComposeSectionsBody = z.strictObject({
  parts: z.array(ComposeSectionPart).min(1).max(2),
});
export type ComposeSectionsBody = z.infer<typeof ComposeSectionsBody>;

/**
 * The composed candidate and the evidence for it. `green` is every check passing; the
 * merge is never accepted here, so a human still decides whether the composition lands.
 */
export const ComposeSectionsResponse = z.strictObject({
  mergeId: z.string().min(1).max(80),
  revisionId: RevisionId,
  source: z.strictObject({
    html: z.string().max(200_000),
    css: z.string().max(100_000),
    js: z.string().max(200_000),
  }),
  sections: z.array(
    z.strictObject({
      key: boundedString(120),
      fromBranchId: BranchId,
      revisionId: RevisionId,
    }),
  ),
  run: z.unknown(),
  green: z.boolean(),
});
export type ComposeSectionsResponse = z.infer<typeof ComposeSectionsResponse>;
