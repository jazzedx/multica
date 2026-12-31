import type { Issue, IssueWorkflow, Project } from "@multica/core/types";
import { statusCategoryOfKey } from "@multica/core/issues";
import { defaultWorkflow, issueStatusWorkflow } from "@multica/core/issue-workflows/queries";
import type { TaskRow } from "../boards-model";

export type WorkflowScope = { kind: "all" } | { kind: "workflow"; workflowId: string };

export function defaultWorkflowScope(_workflows: readonly IssueWorkflow[] | undefined): WorkflowScope {
  return { kind: "all" };
}

export function workflowScopeFromParam(
  value: string | null,
  workflows?: readonly IssueWorkflow[] | undefined,
): WorkflowScope {
  if (value === "all") return { kind: "all" };
  if (value) return { kind: "workflow", workflowId: value };
  return defaultWorkflowScope(workflows);
}

export function workflowScopeToParam(
  scope: WorkflowScope,
  workflows?: readonly IssueWorkflow[] | undefined,
): string | null {
  const d = defaultWorkflow(workflows);
  if (scope.kind === "all") return "all";
  const workflowId = scope.workflowId;
  if (!workflowId) return null;
  if (d && workflowId === d.id) return null;
  return workflowId;
}

export function workflowForScope(
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
): IssueWorkflow | null {
  if (scope.kind === "workflow") {
    return workflows?.find((w) => w.id === scope.workflowId) ?? defaultWorkflow(workflows);
  }
  return null;
}

export function workflowForIssue(
  workflows: readonly IssueWorkflow[] | undefined,
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined,
  issue: Pick<Issue, "project_id">,
): IssueWorkflow | null {
  return issueStatusWorkflow(workflows, projects, issue);
}

// Resolve project ownership once per snapshot. An issue outside a project
// follows the workspace default, regardless of its position in the task list.
export function filterWorkflowRows(
  rows: TaskRow[],
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined,
): TaskRow[] {
  const target = workflowForScope(scope, workflows);
  if (!target || !projects || !workflows) return rows;
  const fallback = defaultWorkflow(workflows)?.id;
  const known = new Set(workflows.map((w) => w.id));
  const projectFlows = new Map(
    projects.map((project) => [
      project.id,
      project.workflow_id && known.has(project.workflow_id) ? project.workflow_id : fallback,
    ]),
  );
  return rows.filter(
    ({ issue }) => (issue.project_id ? projectFlows.get(issue.project_id) : fallback) === target.id,
  );
}

/** Rows whose task title, identifier or content contains the search text. */
export function filterTaskRowsBySearch(rows: TaskRow[], query: string): TaskRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter(({ issue }) =>
    issue.identifier.toLowerCase().includes(needle) ||
    issue.title.toLowerCase().includes(needle) ||
    (issue.description ?? "").toLowerCase().includes(needle),
  );
}

export type FlowStatRow =
  | {
      kind: "step";
      statusKey: string;
      label: string;
      handlerLabel: string | null;
      isDone: boolean;
    }
  | {
      kind: "category";
      key: "unstarted" | "started" | "done";
      label: string;
      isDone: boolean;
    };

export function flowStatRows(
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
): FlowStatRow[] {
  const wf = workflowForScope(scope, workflows);
  if (!wf)
    return (["unstarted", "started", "done"] as const).map((key) => ({
      kind: "category" as const,
      key,
      label: key,
      isDone: key === "done",
    }));
  return wf.steps.map((step) => ({
    kind: "step" as const,
    statusKey: step.status_key,
    label: step.status_key,
    handlerLabel: step.handler.type === "none" ? null : step.handler.type,
    isDone: step.status_key === "done" || statusCategoryOfKey(step.status_key) === "done",
  }));
}

export function rowsAtFlowRow(row: FlowStatRow, taskRows: TaskRow[]): TaskRow[] {
  if (row.kind === "category") {
    return taskRows.filter(({ issue }) => {
      const category = issue.status_category || statusCategoryOfKey(issue.status);
      if (category === "done") return row.key === "done";
      if (["closed", "cancelled"].includes(category)) return false;
      if (["backlog", "todo", "unstarted"].includes(category)) return row.key === "unstarted";
      return row.key === "started";
    });
  }
  return taskRows.filter((t) => t.issue.status === row.statusKey);
}
