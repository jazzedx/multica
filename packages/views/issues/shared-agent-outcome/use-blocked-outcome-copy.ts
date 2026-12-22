"use client";

import { useCallback } from "react";
import type { CommentTriggerOutcome } from "@multica/core/types";
import type { useT } from "../../i18n";
import { blockedReasonLabel, blockedShortReasonLabel } from "../blocked-trigger-copy";
import { useSharedAgentOutcomeT } from "./i18n";

type IssuesT = ReturnType<typeof useT<"issues">>["t"];

const needsOwnCopy = (outcome: CommentTriggerOutcome, named: boolean) =>
  outcome.reason_code === "shared_agent_setup_required" ||
  (!named && outcome.reason_code === "agent_runtime_required");

/**
 * Labels for a blocked comment target. Adds the shared-agent cases to the
 * common labels and leaves every other reason to them.
 *
 * `named` says whether the comment itself mentions the target. An unnamed
 * target that needs a runtime is a shared squad role whose copy the member
 * still has to set up; the server reports no other unnamed one.
 */
export function useBlockedOutcomeCopy(issuesT: IssuesT) {
  const { t } = useSharedAgentOutcomeT();
  const full = useCallback(
    (outcome: CommentTriggerOutcome, named: boolean) => {
      if (outcome.reason_code === "shared_agent_unavailable") return t(($) => $.unavailable);
      if (needsOwnCopy(outcome, named)) return t(($) => $.setup);
      return blockedReasonLabel(outcome.reason_code, issuesT);
    },
    [t, issuesT],
  );
  const short = useCallback(
    (outcome: CommentTriggerOutcome, named: boolean) => {
      if (outcome.reason_code === "shared_agent_unavailable") return t(($) => $.unavailable_short);
      if (needsOwnCopy(outcome, named)) return t(($) => $.setup_short);
      return blockedShortReasonLabel(outcome.reason_code, issuesT);
    },
    [t, issuesT],
  );
  /** The toast for a posted comment that named nobody and started nothing. */
  const postedNotStarted = useCallback(
    (outcome: CommentTriggerOutcome) =>
      t(($) => $.posted_not_started, { reason: full(outcome, false) }),
    [t, full],
  );
  return { full, short, postedNotStarted };
}
