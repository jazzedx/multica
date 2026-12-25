import { useEffect, useInsertionEffect, useRef, type RefObject } from "react";

/**
 * Focus for the full-window viewer: in on open, back to the opener on close.
 *
 * A preview button can leave focus in the editor or dialog behind the viewer,
 * whose own Escape handling would then see the key first, so the panel takes
 * it. Content that already focused itself (the zoom canvas) keeps it.
 *
 * Without the way back, focus falls to the body and the next letters typed run
 * the page's single-key shortcuts instead of reaching the editor. It returns as
 * soon as `open` turns false, not after the exit animation, and only when
 * nothing else has taken it since.
 */
export function useViewerFocus(open: boolean, panelRef: RefObject<HTMLElement | null>) {
  const openerRef = useRef<Element | null>(null);

  // Read before refs attach: the zoom canvas focuses itself from its ref, so a
  // layout or passive effect could already see the canvas instead of the opener.
  useInsertionEffect(() => {
    if (open) openerRef.current = document.activeElement;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    return () => {
      const opener = openerRef.current;
      const active = document.activeElement;
      const focusIsFree = !active || active === document.body || panel?.contains(active);
      if (focusIsFree && opener instanceof HTMLElement && opener !== document.body && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open, panelRef]);
}
