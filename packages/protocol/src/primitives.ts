import { z } from 'zod';

/**
 * Canvas geometry feeds layout maths and diffing, so a coordinate that is `NaN`
 * or `Infinity` is always a bug rather than a valid state. Zod's `z.number()`
 * accepts both, hence the explicit finiteness check.
 */
export const FiniteNumber = z.number().refine(Number.isFinite, {
  message: 'must be a finite number',
});

/** ISO-8601 UTC instant, e.g. `2026-12-15T10:00:00.000Z`. */
export const IsoDateTime = z.iso.datetime();
export type IsoDateTime = z.infer<typeof IsoDateTime>;

/** Required, non-empty string with an upper bound. */
export function boundedString(max: number) {
  return z.string().min(1).max(max);
}

/** CSS selector or section anchor used by checks, findings and merge parts. */
export const Selector = z.string().min(1).max(300);
