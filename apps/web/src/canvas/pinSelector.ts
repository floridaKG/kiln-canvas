import type { PinComment } from '@kiln/protocol';

/** Matches the protocol's `boundedString(500)` on `CommentAnchor.selector`. */
export const MAX_PIN_SELECTOR_LENGTH = 500;

export interface SelectorPoint {
  readonly x: number;
  readonly y: number;
}

/** Resolved element centres by selector; null means the element is absent now. */
export type SelectorPoints = Readonly<Record<string, SelectorPoint | null>>;

/**
 * Keeps a captured selector legal for the wire: non-empty, trimmed, and within the
 * protocol's 500-character bound. Anything else is dropped rather than refused by
 * the authority after the human has already written the note.
 */
export function normalizePinSelector(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PIN_SELECTOR_LENGTH) return null;
  return trimmed;
}

/** The selector a pin carries, if any (coordinate-only pins stay selector-less). */
export function commentSelector(comment: Pick<PinComment, 'anchor'>): string | null {
  return normalizePinSelector(comment.anchor.selector);
}

/**
 * Where a pin's marker sits: the resolved DOM element centre when a selector is
 * present and currently found, otherwise the stored x/y coordinates. A missing or
 * unresolved selector never hides the pin; it falls back to the coordinates the
 * human clicked.
 */
export function pinPosition(
  comment: Pick<PinComment, 'anchor'>,
  points: SelectorPoints = {},
): SelectorPoint {
  const selector = commentSelector(comment);
  if (selector !== null) {
    const point = points[selector];
    if (point !== null && point !== undefined) return point;
  }
  return { x: comment.anchor.x, y: comment.anchor.y };
}

/** The short label shown beside a pin in a comment thread. */
export function selectorLabel(selector: string): string {
  const normalized = normalizePinSelector(selector);
  return normalized ?? selector.trim().slice(0, MAX_PIN_SELECTOR_LENGTH);
}

/** The selector text a marker's accessible name/tooltip appends, or ''. */
export function selectorSuffix(selector: string | null | undefined): string {
  const normalized = normalizePinSelector(selector);
  return normalized === null ? '' : ` · element ${normalized}`;
}

/** Clamp a normalized coordinate into the prototype viewport. */
export function clampPoint(x: number, y: number): SelectorPoint {
  const safeX = Number.isFinite(x) ? x : 0.5;
  const safeY = Number.isFinite(y) ? y : 0.5;
  return {
    x: Math.min(1, Math.max(0, safeX)),
    y: Math.min(1, Math.max(0, safeY)),
  };
}
