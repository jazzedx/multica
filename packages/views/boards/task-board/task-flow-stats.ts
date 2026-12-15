import type { IssueWorkflow } from "@multica/core/types";
import { segmentsForRow, type DurationSegments } from "./task-stats-data";
import type { CollaborationIndex, TaskRow } from "../boards-model";
import { flowStatRows, rowsAtFlowRow, type FlowStatRow, type WorkflowScope } from "./task-board-scope";
import { waitMsSince } from "./task-board-format";

export { formatWaitSpan } from "./task-board-format";

export function isOpenTask(row: TaskRow) {
  return (
    !["backlog", "done", "cancelled", "canceled"].includes(row.issue.status) &&
    !["done", "closed", "cancelled"].includes(row.issue.status_category) &&
    row.standing !== "done"
  );
}

export function isStaleTask(row: TaskRow, nowIso: string) {
  return (
    isOpenTask(row) && !!row.lastActivity && waitMsSince(row.lastActivity, nowIso) >= 48 * 60 * 60 * 1000
  );
}

export type FlowMetricsRow = {
  flow: FlowStatRow;
  wip: number;
  avgSegments: DurationSegments | null;
  maxElapsedMs: number | null;
  returns: number;
  staleCount: number;
  doneCount: number | null;
};

export function buildFlowMetrics(
  index: CollaborationIndex,
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
  nowIso: string,
  rows: TaskRow[],
): FlowMetricsRow[] {
  const open = rows.filter(isOpenTask);
  return flowStatRows(scope, workflows).map((flow) => {
    const stepRows = flow.isDone ? [] : rowsAtFlowRow(flow, open);
    const totals: DurationSegments = { agentMs: 0, humanMs: 0, runtimeMs: 0, queueMs: 0 };
    let max = 0,
      failures = 0,
      staleCount = 0;
    for (const row of stepRows) {
      const s = segmentsForRow(row, nowIso, index);
      totals.agentMs += s.agentMs;
      totals.humanMs += s.humanMs;
      totals.runtimeMs += s.runtimeMs;
      totals.queueMs += s.queueMs;
      max = Math.max(max, s.agentMs + s.humanMs + s.runtimeMs + s.queueMs);
      failures += row.failedRuns;
      if (isStaleTask(row, nowIso)) staleCount++;
    }
    const count = stepRows.length;
    return {
      flow,
      wip: count,
      avgSegments: count
        ? {
            agentMs: totals.agentMs / count,
            humanMs: totals.humanMs / count,
            runtimeMs: totals.runtimeMs / count,
            queueMs: totals.queueMs / count,
          }
        : null,
      maxElapsedMs: count ? max : null,
      returns: failures,
      staleCount,
      doneCount: flow.isDone ? rowsAtFlowRow(flow, rows).length : null,
    };
  });
}
