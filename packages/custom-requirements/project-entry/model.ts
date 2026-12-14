import type { Label } from "@multica/core/types";
import { REQUIREMENT_LABEL_NAME } from "../model";

/**
 * The launch entry a project detail page uses to start its requirement
 * pipeline (MULT-41).
 *
 * The root requirement issue this module creates is the anchor the collab
 * workbench resolves from: the issue carries `project_id`, and the workbench
 * reads that project's workflow. Idempotency is part of the model, not the
 * page: a project's root is recognised by a marker in its description, so a
 * second click opens the existing root instead of creating a second one.
 */

/** The marker a root requirement issue's description carries. */
export const PIPELINE_ROOT_MARKER = "requirement:pipeline:root";

/** The rows this feature reads: enough to tell whether a root already exists. */
export interface PipelineRootIssueRow {
  id: string;
  project_id: string | null;
  description?: string | null;
}

/** The HTML comment a root issue carries; invisible when the description renders. */
export function pipelineRootMarker(projectId: string): string {
  return `<!-- ${PIPELINE_ROOT_MARKER} project=${projectId} -->`;
}

/** Whether this issue is the launch entry's root requirement for the project. */
export function isPipelineRootIssue(issue: PipelineRootIssueRow, projectId: string): boolean {
  if (issue.project_id !== projectId) return false;
  return (issue.description ?? "").includes(pipelineRootMarker(projectId));
}

/**
 * The project's existing root requirement, or null when the project has none.
 * The list is read in creation order, so every click lands on the same issue.
 */
export function findPipelineRootIssue(
  issues: readonly PipelineRootIssueRow[],
  projectId: string,
): PipelineRootIssueRow | null {
  return issues.find((issue) => isPipelineRootIssue(issue, projectId)) ?? null;
}

/** The root issue's title: the project's own name plus the requirement suffix. */
export function pipelineRootTitle(projectTitle: string): string {
  return `${projectTitle.trim()} 需求`;
}

/** The root issue body: the idempotency marker first, then what it anchors. */
export function pipelineRootDescription(input: { projectId: string; projectTitle: string }): string {
  return [
    pipelineRootMarker(input.projectId),
    "",
    `项目：${input.projectTitle.trim()}`,
    "",
    "本 Issue 是该项目的根需求项：协同工作台的阶段与处理者来自该项目绑定的 Workflow，由工作台按项目解析。",
  ].join("\n");
}

/** The seeded 需求 label, when the workspace has it; the root stays creatable without it. */
export function requirementLabelIds(labels: readonly Label[]): string[] {
  const requirement = labels.find((label) => label.name === REQUIREMENT_LABEL_NAME);
  return requirement ? [requirement.id] : [];
}

/** The first station column: the structural mark of the nine-station workflow. */
export const FIRST_STATION_KEY = "station_1";

/** Only the workflow steps an entry needs to choose a creation status. */
export interface WorkflowStatusSource {
  steps: readonly { status_key: string }[];
}

/**
 * The status a new root issue must be filed in for its project's workflow.
 * The nine-station workflow has no `backlog` column, so filing there is rejected
 * by the server; a station workflow starts at `station_1`, a normal workflow at
 * its own first column. The fallback is only for a workspace with no workflows.
 */
export function initialWorkflowStatus(
  workflow: WorkflowStatusSource | null | undefined,
  fallback = "backlog",
): string {
  if (!workflow) return fallback;
  return (
    workflow.steps.find((step) => step.status_key === FIRST_STATION_KEY)?.status_key ??
    workflow.steps[0]?.status_key ??
    fallback
  );
}
