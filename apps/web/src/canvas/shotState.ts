/**
 * The screenshot panel's state machine, kept pure so it can be tested in this
 * package (vitest runs with no DOM here).
 *
 * `not-captured` is a first-class answer, not an error: a room measured by the
 * deterministic evaluator has no shots at all, and the visual evaluator drops a
 * shot that exceeded its storage bound. Both must read as "not captured", never as
 * a broken image or an empty frame.
 */
export type ScreenshotViewport = 'desktop' | 'mobile';

export type ShotState =
  | { kind: 'loading' }
  | { kind: 'ready'; url: string }
  | { kind: 'not-captured'; reason: string };

export interface ShotRequest {
  viewport: ScreenshotViewport;
  /** Resolves to PNG bytes, or null when the server has no shot for this revision. */
  load(viewport: ScreenshotViewport): Promise<Blob | null>;
}

/**
 * What to show for one load result. `blob` is the server's answer: null means the
 * named 404 ("no desktop screenshot was recorded…"), which is an honest absence.
 */
export function resolveShotState(
  result: unknown,
  viewport: ScreenshotViewport,
  makeUrl: (blob: Blob) => string = () => 'blob:kiln',
): ShotState {
  if (result instanceof Error) return { kind: 'not-captured', reason: result.message };
  if (result === null) {
    return {
      kind: 'not-captured',
      reason: `No ${viewport} screenshot was captured for this revision.`,
    };
  }
  return { kind: 'ready', url: makeUrl(result as Blob) };
}

/** The request for a revision's shot, or null when there is no revision to ask about. */
export function shotRequestFor(
  revisionId: string | null,
  objectId: string,
  load: (objectId: string, revisionId: string, viewport: ScreenshotViewport) => Promise<Blob | null>,
): ShotRequest | null {
  if (revisionId === null) return null;
  return { viewport: 'desktop', load: (viewport) => load(objectId, revisionId, viewport) };
}
