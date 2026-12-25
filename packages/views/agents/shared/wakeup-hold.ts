"use client";

import type { IssueWakeup } from "@multica/core/types";
import { useSharedAgentsT } from "./i18n";

type Holdable = Pick<IssueWakeup, "enabled" | "hold_reason">;

/** An enabled wakeup that waits for something outside it; no run has failed. */
export function isHeldWakeup(wakeup: Holdable) {
  return wakeup.enabled && !!wakeup.hold_reason;
}

/** Says what a held wakeup waits for, or null when it is not held. */
export function useWakeupHold() {
  const { t } = useSharedAgentsT();
  return (wakeup: Holdable) =>
    wakeup.enabled && wakeup.hold_reason ? t(($) => $.wakeup[wakeup.hold_reason!]) : null;
}
