import { useEffect } from 'react';

/**
 * Mount-only effect for external-system subscriptions (window listeners, iframe
 * messaging). The React docs recommend event handlers or derived state first;
 * this escape hatch exists for the cases where a real subscription is the answer.
 */
export function useMountEffect(effect: () => void | (() => void)): void {
  useEffect(effect, []);
}
