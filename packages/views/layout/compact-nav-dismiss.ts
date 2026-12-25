"use client";

import { useCallback, type MouseEvent } from "react";
import { useSidebarSafe } from "@multica/ui/components/ui/sidebar";

/**
 * Wraps a panel row's click so that, below `md`, following the row also
 * dismisses the compact nav sheet. The sheet closes itself on a pathname
 * change, but many rows differ from the current page only in the query
 * string (`/boards?view=…`, `/overview?board=…`), which would leave the sheet
 * covering the page they just opened. Modified and non-primary clicks open
 * a new tab or window, so they keep the sheet open.
 */
export function useCompactNavDismiss<E extends HTMLElement>(
  onClick?: (event: MouseEvent<E>) => void,
): (event: MouseEvent<E>) => void {
  const sidebar = useSidebarSafe();
  const isCompact = sidebar?.isCompact ?? false;
  const setOpenMobile = sidebar?.setOpenMobile;
  return useCallback(
    (event: MouseEvent<E>) => {
      onClick?.(event);
      if (!isCompact || !setOpenMobile) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      setOpenMobile(false);
    },
    [onClick, isCompact, setOpenMobile],
  );
}
