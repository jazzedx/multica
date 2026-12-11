import { workflowNextStatus } from "@multica/core/issue-workflows";
import type { UpdateIssueMutationInput } from "@multica/core/issues";
import type { IssueWorkflow } from "@multica/core/types";
import type { IssuePlacement } from "./stage-model";

/**
 * The gate approval: a person on a gate column hands the issue to the next
 * column, which assigns it to that column's handler and starts its run.
 */

export interface ApprovalTarget {
  issueId: string;
  fromStatus: string;
  toStatus: string;
}

/**
 * Where approving `issue` would send it, or null when it cannot be approved
 * here: only a human gate is approvable, and only when the workflow has a
 * column after it. The seeded pipeline pins no `next_status_key`, so the
 * target is the next column in board order.
 */
export function approvalTarget(
  workflow: IssueWorkflow,
  issue: { id: string; status: string },
  placement: IssuePlacement | null,
  categoryOf: (statusKey: string) => string,
): ApprovalTarget | null {
  if (!placement || placement.state !== "waiting") return null;
  const toStatus = workflowNextStatus(workflow, issue.status, categoryOf);
  if (!toStatus) return null;
  return { issueId: issue.id, fromStatus: issue.status, toStatus };
}

/**
 * The write that applies an approval. `stop_previous_assignee_runs` is a
 * control field: the shared update mutation keeps it out of the optimistic
 * cache patch and sends it to the server as is.
 */
export function approveRequest(
  issueId: string,
  toStatus: string,
  stopPreviousRuns: boolean,
): UpdateIssueMutationInput {
  return {
    id: issueId,
    status: toStatus,
    ...(stopPreviousRuns ? { stop_previous_assignee_runs: true } : {}),
  };
}
