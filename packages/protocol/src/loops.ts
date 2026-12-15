import { z } from 'zod';
import {
  BranchId,
  LoopId,
  ObjectId,
  RevisionId,
  RoomId,
  RunId,
  SuiteId,
  TrialId,
  VariantId,
} from './ids.js';
import { FiniteNumber, IsoDateTime, boundedString } from './primitives.js';

export const MetricDirection = z.enum(['maximize', 'minimize']);
export type MetricDirection = z.infer<typeof MetricDirection>;

export const LoopStatus = z.enum(['open', 'running', 'converged', 'abandoned']);
export type LoopStatus = z.infer<typeof LoopStatus>;

/**
 * One Try -> Measure -> Keep/Discard loop against a prototype. Its target is a
 * check suite (the Check Bar assertion set), so a trial score is always tied to
 * the exact assertions that produced it.
 */
export const AutoresearchLoop = z.strictObject({
  id: LoopId,
  roomId: RoomId,
  objectId: ObjectId,
  suiteId: SuiteId,
  metricName: boundedString(80),
  direction: MetricDirection,
  iterationBudget: z.number().int().min(1).max(1000),
  iterationsUsed: z.number().int().min(0),
  status: LoopStatus,
  // The best measurement the loop has taken so far, in its own direction, and the
  // variant that produced it. Both stay null until the first trial is measured.
  bestScore: FiniteNumber.nullable(),
  bestVariantId: VariantId.nullable(),
  createdAt: IsoDateTime,
});
export type AutoresearchLoop = z.infer<typeof AutoresearchLoop>;

/**
 * How a variant was proposed: the label a client shows and the rationale that
 * justifies trying it. A direction travels with its variant, so a reader of the
 * variant alone knows why it was entered into the race.
 */
export const VariantDirection = z.strictObject({
  label: boundedString(80),
  rationale: boundedString(300).nullable(),
});
export type VariantDirection = z.infer<typeof VariantDirection>;

/**
 * A prototype parameter set bound to a revision, on a competing branch. `direction`
 * records how it was proposed and `parentVariantId` where it sits in the tree: a
 * root variant has no parent, a derived one names the variant it descends from.
 */
export const Variant = z
  .strictObject({
    id: VariantId,
    loopId: LoopId,
    branchId: BranchId,
    label: boundedString(80),
    params: z.record(z.string(), z.union([z.string(), FiniteNumber, z.boolean()])),
    revisionId: RevisionId,
    parentVariantId: VariantId.nullable(),
    direction: VariantDirection,
    createdAt: IsoDateTime,
  })
  .refine((variant) => variant.parentVariantId !== variant.id, {
    message: 'a variant cannot be its own parent',
  });
export type Variant = z.infer<typeof Variant>;

/**
 * Keep names the revision the kept variant produced, so a winner is always
 * traceable to landed work; discard carries nothing.
 */
export const TrialOutcome = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('keep'), producedRevisionId: RevisionId }),
  z.strictObject({ outcome: z.literal('discard') }),
]);
export type TrialOutcome = z.infer<typeof TrialOutcome>;

export const Trial = z.strictObject({
  id: TrialId,
  loopId: LoopId,
  variantId: VariantId,
  runId: RunId,
  score: FiniteNumber,
  // Change against the reference the loop measured this trial against: the loop
  // baseline for a root variant, the parent variant's best for a derived one. A
  // negative delta is a real regression, so it is valid; a non-finite one is not.
  scoreDelta: FiniteNumber.nullable(),
  outcome: TrialOutcome,
  measuredAt: IsoDateTime,
});
export type Trial = z.infer<typeof Trial>;
