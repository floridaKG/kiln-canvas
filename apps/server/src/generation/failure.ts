import { VariantGenerationError } from './seam.ts';
import { invalid, upstream, type ApiError } from '../errors.ts';

/**
 * Maps a generator failure onto the room's error surface: a part the source branch
 * does not contain is the caller's mistake (400), anything the provider did is a
 * retryable dependency failure (502). A non-generator error returns `null` so the
 * caller rethrows the original rather than masking a bug as a dependency failure.
 */
export function asApiError(error: unknown): ApiError | null {
  if (!(error instanceof VariantGenerationError)) return null;
  if (error.failure === 'missing-parts') return invalid(error.message);
  return upstream(error.message);
}
