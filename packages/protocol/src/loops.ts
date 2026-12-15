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
  createdAt: IsoDateTime,
});
export type AutoresearchLoop = z.infer<typeof AutoresearchLoop>;

/** A prototype parameter set bound to a revision, on a competing branch. */
export const Variant = z.strictObject({
  id: VariantId,
  loopId: LoopId,
  branchId: BranchId,
  label: boundedString(80),
  params: z.record(z.string(), z.union([z.string(), FiniteNumber, z.boolean()])),
  revisionId: RevisionId,
  createdAt: IsoDateTime,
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
  outcome: TrialOutcome,
  measuredAt: IsoDateTime,
});
export type Trial = z.infer<typeof Trial>;
