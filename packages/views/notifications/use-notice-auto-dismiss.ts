"use client";

import { useEffect, useRef } from "react";
import {
  dismissInAppNotice,
  NOTICE_AUTO_DISMISS_MS,
  type InAppNotice,
} from "@multica/core/notifications/in-app-notice-store";

const TICK_MS = 250;

/**
 * Counts down each non-sticky notice and dismisses it when the time is up.
 * Hovering or focusing inside the panel (`paused`) freezes the countdown;
 * sticky notices (failures, questions) never auto-dismiss.
 */
export function useNoticeAutoDismiss(notices: InAppNotice[], paused: boolean): void {
  const remainingRef = useRef(new Map<string, number>());

  useEffect(() => {
    const remaining = remainingRef.current;
    const liveIds = new Set(notices.map((notice) => notice.id));
    for (const id of [...remaining.keys()]) {
      if (!liveIds.has(id)) remaining.delete(id);
    }
    for (const notice of notices) {
      if (notice.sticky) {
        remaining.delete(notice.id);
      } else if (!remaining.has(notice.id)) {
        remaining.set(notice.id, NOTICE_AUTO_DISMISS_MS);
      }
    }
    if (paused) return;

    const timer = window.setInterval(() => {
      for (const notice of notices) {
        if (notice.sticky) continue;
        const left = remaining.get(notice.id);
        if (left === undefined) continue;
        const next = left - TICK_MS;
        if (next <= 0) {
          remaining.delete(notice.id);
          dismissInAppNotice(notice.id);
        } else {
          remaining.set(notice.id, next);
        }
      }
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [notices, paused]);
}
