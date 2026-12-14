/**
 * Pure resolution rules for the workspace-level nine-station workbench entry.
 *
 * The sidebar link is deliberately stable: `/{workspace}/workbench` carries no
 * issue id. These rules turn the workspace's data into the issue the existing
 * collab workbench renders, and stay separate from the React component so the
 * resolution can be tested without a DOM or a query client.
 */

import { isProjectArchived } from "@multica/core/projects";
import type { Issue, IssueWorkflow, Project } from "@multica/core/types";
import { FIRST_STATION_KEY, findPipelineRootIssue } from "./model";

export { FIRST_STATION_KEY } from "./model";

/** The workflow seeded with `station_1`, or null for an unseeded workspace. */
export function stationWorkflow(workflows: readonly IssueWorkflow[]): IssueWorkflow | null {
  return (
    workflows.find((workflow) =>
      workflow.steps.some((step) => step.status_key === FIRST_STATION_KEY),
    ) ?? null
  );
}

/** The active project explicitly bound to that workflow. */
export function boundProject(
  projects: readonly Project[],
  workflow: IssueWorkflow | null,
): Project | null {
  if (!workflow) return null;
  return (
    projects.find(
      (project) => project.workflow_id === workflow.id && !isProjectArchived(project),
    ) ?? null
  );
}

/** The project's root requirement, or its first listed issue when no root exists yet. */
export function workbenchIssue(issues: readonly Issue[], projectId: string): Issue | null {
  const root = findPipelineRootIssue(issues, projectId);
  if (root) return issues.find((issue) => issue.id === root.id) ?? null;
  return issues[0] ?? null;
}
