import type { IssueWorkflow, Project } from "@multica/core/types";
import { segmentsForRow, type DurationSegments } from "./task-stats-data";
import type { CollaborationIndex, TaskRow } from "../boards-model";
import { formatWaitSpan } from "./task-board-format";
import {
  filteredTaskRows,
  flowStatRows,
  rowsAtFlowRow,
  type FlowStatRow,
  type IssueProjectLookup,
  type WorkflowScope,
} from "./task-board-scope";
import { waitMsSince } from "./task-board-format";

const STALE_MS = 48 * 60 * 60 * 1000;

export type FlowMetricsRow = {
  flow: FlowStatRow;
  wip: number;
  avgSegments: DurationSegments | null;
  maxElapsedMs: number | null;
  returns: number;
  staleCount: number;
  doneLast7: number | null;
};

function averageSegments(rows: TaskRow[], index: CollaborationIndex, nowIso: string): DurationSegments | null {
  if (rows.length === 0) return null;
  const totals: DurationSegments = { agentMs: 0, humanMs: 0, runtimeMs: 0, queueMs: 0 };
  for (const row of rows) {
    const s = segmentsForRow(row, nowIso, index);
    totals.agentMs += s.agentMs;
    totals.humanMs += s.humanMs;
    totals.runtimeMs += s.runtimeMs;
    totals.queueMs += s.queueMs;
  }
  const n = rows.length;
  return {
    agentMs: totals.agentMs / n,
    humanMs: totals.humanMs / n,
    runtimeMs: totals.runtimeMs / n,
    queueMs: totals.queueMs / n,
  };
}

export function buildFlowMetrics(
  index: CollaborationIndex,
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined,
  nowIso: string,
  projectIdOf?: IssueProjectLookup,
): FlowMetricsRow[] {
  const taskRows = filteredTaskRows(index, scope, workflows, projects, projectIdOf);
  const inProgress = taskRows.filter(
    (r) => r.issue.status !== "backlog" && r.issue.status_category !== "done" && r.issue.status !== "cancelled",
  );
  return flowStatRows(scope, workflows).map((flow) => {
    const atStep = rowsAtFlowRow(flow, inProgress);
    const avgSegments = flow.isDone ? null : averageSegments(atStep, index, nowIso);
    const maxElapsedMs =
      atStep.length === 0
        ? null
        : Math.max(
            ...atStep.map((r) => {
              const s = segmentsForRow(r, nowIso, index);
              return s.agentMs + s.humanMs + s.runtimeMs + s.queueMs;
            }),
          );
    let staleCount = 0;
    for (const row of atStep) {
      if (row.lastActivity && waitMsSince(row.lastActivity, nowIso) >= STALE_MS) staleCount += 1;
    }
    return {
      flow,
      wip: flow.isDone ? 0 : atStep.length,
      avgSegments,
      maxElapsedMs,
      returns: atStep.reduce((n, r) => n + r.failedRuns, 0),
      staleCount,
      doneLast7: flow.isDone ? countDoneInWindow(index, scope, workflows, projects, projectIdOf) : null,
    };
  });
}

function countDoneInWindow(
  index: CollaborationIndex,
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined,
  projectIdOf?: IssueProjectLookup,
): number {
  return filteredTaskRows(index, scope, workflows, projects, projectIdOf).filter(
    (r) => r.issue.status_category === "done",
  ).length;
}

export function formatFlowCap(scope: WorkflowScope, stepCount: number, workflowName: string | null): string {
  if (scope.kind === "all") return "all";
  return workflowName ? `${workflowName} · ${stepCount}` : String(stepCount);
}

export { formatWaitSpan };