import { z } from 'zod';
import { CheckId, ObjectId, RoomId, RevisionId, RunId, SuiteId } from './ids.js';
import { FiniteNumber, IsoDateTime, Selector, boundedString } from './primitives.js';

/**
 * A Live Check Bar entry. Every check is a fast deterministic probe, and the kind
 * decides which selector/threshold pair it needs.
 */
export const LiveCheck = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('console-error'),
    checkId: CheckId,
    label: boundedString(120),
    maxErrors: z.number().int().min(0),
  }),
  z.strictObject({
    kind: z.literal('overflow'),
    checkId: CheckId,
    label: boundedString(120),
    viewportWidth: z.number().int().min(200).max(4000),
    maxHorizontalOverflowPx: z.number().int().min(0),
  }),
  z.strictObject({
    kind: z.literal('contrast'),
    checkId: CheckId,
    label: boundedString(120),
    selector: Selector,
    minRatio: FiniteNumber.refine((value) => value >= 1 && value <= 21, {
      message: 'contrast ratio must be between 1 and 21',
    }),
  }),
  z.strictObject({
    kind: z.literal('a11y'),
    checkId: CheckId,
    label: boundedString(120),
    selector: Selector,
    maxViolations: z.number().int().min(0),
  }),
  z.strictObject({
    kind: z.literal('dom-assertion'),
    checkId: CheckId,
    label: boundedString(120),
    selector: Selector,
    assertion: z.enum(['exists', 'not-exists', 'text-equals', 'count-at-least']),
    expected: boundedString(300).optional(),
  }),
]);
export type LiveCheck = z.infer<typeof LiveCheck>;

/** Ordered check definitions; array order is execution order. */
export const LiveCheckBar = z.array(LiveCheck).min(1);
export type LiveCheckBar = z.infer<typeof LiveCheckBar>;

/**
 * Persisted form of a card's check bar. A `CheckRun` must pin the exact
 * definitions it executed, so a suite is an immutable snapshot of one check bar.
 */
export const CheckSuite = z.strictObject({
  id: SuiteId,
  roomId: RoomId,
  objectId: ObjectId,
  name: boundedString(120),
  checks: LiveCheckBar,
  createdAt: IsoDateTime,
});
export type CheckSuite = z.infer<typeof CheckSuite>;

export const CheckStatus = z.enum(['passed', 'failed', 'skipped', 'errored']);
export type CheckStatus = z.infer<typeof CheckStatus>;

export const CheckResult = z.strictObject({
  checkId: CheckId,
  status: CheckStatus,
  exitCode: z.number().int().nullable(),
  detail: z.string().max(1000).optional(),
  durationMs: z.number().int().min(0),
});
export type CheckResult = z.infer<typeof CheckResult>;

export const RunStatus = z.enum(['running', 'passed', 'failed', 'errored']);
export type RunStatus = z.infer<typeof RunStatus>;

export const CheckRun = z.strictObject({
  id: RunId,
  suiteId: SuiteId,
  roomId: RoomId,
  objectId: ObjectId,
  revisionId: RevisionId,
  status: RunStatus,
  results: z.array(CheckResult),
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime.nullable(),
});
export type CheckRun = z.infer<typeof CheckRun>;
