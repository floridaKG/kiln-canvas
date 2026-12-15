import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusableInside(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.offsetParent !== null || element === document.activeElement,
  );
}

/**
 * Keyboard containment for a modal panel.
 *
 * Three things a dialog owes a keyboard user, and nothing else: focus moves into
 * it when it opens, Tab cycles inside it instead of wandering into the board
 * behind the backdrop, and closing returns focus to the control that opened it —
 * otherwise the user lands back at the top of the document and has to find their
 * place again. Escape closes, because that is the one shortcut every dialog shares.
 *
 * The panel is focused itself rather than its first control: a screen reader then
 * announces the dialog's own label before its contents, which is the order the
 * markup already expresses.
 */
export function useDialogFocus(
  panelRef: RefObject<HTMLElement | null>,
  onClose: () => void,
): void {
  // The close handler is usually a fresh closure each render, and re-running the
  // focus dance on every keystroke would steal the caret out of an input. The
  // effect mounts with the dialog, so it reads the newest handler through a ref.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const panel = panelRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (panel !== null) panel.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || panel === null) return;
      const focusable = focusableInside(panel);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first === undefined || last === undefined) {
        // Nothing to move to: keep the ring on the panel rather than letting Tab
        // reach the board behind the backdrop.
        event.preventDefault();
        panel.focus({ preventScroll: true });
        return;
      }
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);
      if (event.shiftKey && (!inside || active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      // The opener may be gone by now (a row's button after the list re-rendered),
      // so restoring is best-effort and never throws.
      if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [panelRef]);
}
