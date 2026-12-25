import type { AgentTask } from "../types";

/** A cancellation the server attributes to a person or an agent. */
function isActorCancelled(task: Pick<AgentTask, "cancelled_by">): boolean {
  return task.cancelled_by?.type === "member" || task.cancelled_by?.type === "agent";
}

/**
 * A wakeup run withdrawn before it began: the wakeup was disabled, edited or
 * deleted, or its issue closed, while the run was still waiting. The server
 * records no actor for these. Nothing ran, so there is nothing to retry. A
 * waiting run that someone stopped is not a withdrawal and keeps its Retry, nor
 * is one the server refused or cut off for a problem to fix: that one carries a
 * failure reason, which a withdrawal never does.
 */
export function isWithdrawnWakeupRun(
  task: Pick<AgentTask, "status" | "wakeup_id" | "started_at" | "cancelled_by" | "failure_reason">,
): boolean {
  return (
    task.status === "cancelled" &&
    !!task.wakeup_id &&
    !task.started_at &&
    !task.failure_reason &&
    !isActorCancelled(task)
  );
}

/**
 * A cancellation someone chose, or one that follows from a choice (the
 * triggering comment changed, the run moved to another agent, its wakeup was
 * withdrawn), is not a failure and must not raise the issue's failure hint.
 * This does not decide whether a run can be retried.
 */
export function isIntentionalCancellation(task: AgentTask): boolean {
  return (
    isActorCancelled(task) ||
    task.cancelled_by_comment_change === true ||
    !!task.reassigned_to_task_id ||
    isWithdrawnWakeupRun(task)
  );
}
