import { z } from 'zod';
import { ObjectId, RevisionId } from './ids.js';
import { boundedString } from './primitives.js';

/** Stable machine codes shared by the REST, WebSocket and MCP surfaces. */
export const ErrorCode = z.enum([
  'unauthorized',
  'forbidden',
  'out-of-scope',
  'not-found',
  'conflict',
  'stale-base-revision',
  'rebase-conflict',
  'state-limit',
  'import-blocked',
  'import-limit',
  'already-imported',
  'manifest-invalid',
  'manifest-unknown-revision',
  'manifest-foreign-room',
  'section-unknown',
  'section-not-kept',
  'section-duplicate',
  'compose-incomplete',
  'stale-sequence',
  'invalid',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/**
 * HTTP 409 for "the base revision is no longer current". A decision names the base
 * it approved; when that base has been superseded the promotion is refused and the
 * caller gets both revisions so the UI can show the conflict.
 */
export const StaleBaseConflict = z.strictObject({
  type: z.literal('conflict'),
  status: z.literal(409),
  code: z.literal('stale-base-revision'),
  objectId: ObjectId,
  baseRevisionId: RevisionId,
  currentRevisionId: RevisionId,
  message: boundedString(500),
});
export type StaleBaseConflict = z.infer<typeof StaleBaseConflict>;

export const ErrorEnvelope = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('error'),
    status: z.number().int().min(400).max(599),
    code: ErrorCode,
    message: boundedString(500),
    retryable: z.boolean(),
  }),
  StaleBaseConflict,
]);
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;
