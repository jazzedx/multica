"use client";

import { useCallback } from "react";
import type { TimelineEntry } from "@multica/core/types";
import { useSharedAgentOutcomeT } from "./i18n";

type OutcomeT = ReturnType<typeof useSharedAgentOutcomeT>["t"];

/** The rule name of a blocked, cancelled or reopened sub-issue (SystemRuleChildStuck). */
const CHILD_STUCK = "child_stuck";

const REASONS: Record<string, (t: OutcomeT) => string> = {
  agent_runtime_required: (t) => t(($) => $.wake_reason_setup),
  target_unavailable: (t) => t(($) => $.wake_reason_unavailable),
  invocation_not_allowed: (t) => t(($) => $.wake_reason_not_allowed),
  project_access_blocked: (t) => t(($) => $.wake_reason_project),
  runtime_offline: (t) => t(($) => $.wake_reason_offline),
};

const str = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Says in the timeline why a wakeup reached no shared agent. `plain` is the
 * common sentence for the entry; it is returned for every entry that needs no
 * explanation. For a wakeup somebody scheduled it claims that the agent woke, so
 * a refused one is worded here from the start.
 */
export function useWakeRefusalText() {
  const { t } = useSharedAgentOutcomeT();
  return useCallback(
    (entry: TimelineEntry, plain: string, getActorName: (type: string, id: string) => string) => {
      const details = entry.details ?? {};
      const stuck = details.rule === CHILD_STUCK;
      if (entry.action !== "wakeup_triggered" || details.outcome !== "none") return plain;
      const reason = REASONS[str(details.reason)];
      const type = str(details.target_type);
      const id = str(details.target_id);
      if (!stuck && (!reason || !type || !id)) return plain;
      const what = stuck ? t(($) => $.wake_stuck) : details.rule ? plain : t(($) => $.wake_due);
      if (!type || !id) return what;
      return t(($) => $.wake_refused, {
        what,
        name: getActorName(type, id),
        reason: reason ? reason(t) : t(($) => $.wake_reason_unknown),
      });
    },
    [t],
  );
}
