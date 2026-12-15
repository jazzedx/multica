import type { Issue, IssueWorkflow, Project } from "@multica/core/types";
import { statusCategoryOfKey } from "@multica/core/issues";
import {
  defaultWorkflow,
  issueStatusWorkflow,
} from "@multica/core/issue-workflows/queries";
import type { CollaborationIndex, TaskRow } from "../boards-model";
import { buildTaskRows } from "../boards-model";

export type WorkflowScope = { kind: "all" } | { kind: "workflow"; workflowId: string };

export function defaultWorkflowScope(
  workflows: readonly IssueWorkflow[] | undefined,
): WorkflowScope {
  const d = defaultWorkflow(workflows);
  return d ? { kind: "workflow", workflowId: d.id } : { kind: "all" };
}

export function workflowScopeFromParam(
  value: string | null,
  workflows?: readonly IssueWorkflow[] | undefined,
): WorkflowScope {
  if (value === "all") return defaultWorkflowScope(workflows);
  if (value) return { kind: "workflow", workflowId: value };
  return defaultWorkflowScope(workflows);
}

export function workflowScopeToParam(
  scope: WorkflowScope,
  workflows?: readonly IssueWorkflow[] | undefined,
): string | null {
  const d = defaultWorkflow(workflows);
  const workflowId = scope.kind === "workflow" ? scope.workflowId : d?.id;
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
  return defaultWorkflow(workflows);
}

export function workflowForIssue(
  workflows: readonly IssueWorkflow[] | undefined,
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined,
  issue: Pick<Issue, "project_id">,
): IssueWorkflow | null {
  return issueStatusWorkflow(workflows, projects, issue);
}

export type IssueProjectLookup = (issueId: string) => string | null;

export function taskRowMatchesScope(
  row: TaskRow,
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined,
  projectIdOf: IssueProjectLookup = () => null,
): boolean {
  const target = workflowForScope(scope, workflows);
  if (!target) return true;
  const wf = workflowForIssue(workflows, projects, { project_id: projectIdOf(row.issue.id) });
  return wf?.id === target.id;
}

export function filteredTaskRows(
  index: CollaborationIndex,
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined,
  projectIdOf: IssueProjectLookup = () => null,
): TaskRow[] {
  return buildTaskRows(index).filter((row) =>
    taskRowMatchesScope(row, scope, workflows, projects, projectIdOf),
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
      match: (status: string) => boolean;
    };

export function flowStatRows(
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
): FlowStatRow[] {
  const wf = workflowForScope(scope, workflows);
  if (!wf) return [];
  return wf.steps.map((step) => ({
    kind: "step" as const,
    statusKey: step.status_key,
    label: step.status_key,
    handlerLabel: step.handler.type === "none" ? null : step.handler.type,
    isDone: step.status_key === "done" || statusCategoryOfKey(step.status_key) === "done",
  }));
}

export function rowsAtFlowRow(
  row: FlowStatRow,
  taskRows: TaskRow[],
): TaskRow[] {
  if (row.kind === "category") {
    return taskRows.filter((t) => row.match(t.issue.status));
  }
  return taskRows.filter((t) => t.issue.status === row.statusKey);
}
