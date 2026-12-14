"use client";

import { useMemo, useState } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCreateIssue } from "@multica/core/issues";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { labelListOptions } from "@multica/core/labels/queries";
import { projectListOptions } from "@multica/core/projects/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Workflow } from "@multica/ui/icons";
import { RequirementWorkbench } from "../collab";
import {
  initialWorkflowStatus,
  pipelineRootDescription,
  pipelineRootTitle,
  requirementLabelIds,
} from "./model";
import { WORKBENCH_COPY } from "./workbench-copy";
import { boundProject, stationWorkflow, workbenchIssue } from "./workbench-model";

/**
 * Workspace-level entry to the nine-station workbench. The sidebar link has
 * no issue id: this resolver finds the seeded station workflow, the project
 * bound to it, and that project's root requirement, then renders the same
 * workbench the collab route renders. It stays on `/{ws}/workbench` so the
 * sidebar link remains active and every workspace shares one stable URL.
 *
 * Nothing here seeds data. A workspace without the station pipeline sees a
 * plain message; creation happens only on the existing project-page button,
 * never as a side effect of opening a navigation entry.
 */

export function NineStationWorkbenchEntry() {
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const workflowsQuery = useQuery(issueWorkflowListOptions(wsId));
  const projectsQuery = useQuery(projectListOptions(wsId));

  const workflow = useMemo(
    () => stationWorkflow(workflowsQuery.data ?? []),
    [workflowsQuery.data],
  );
  const project = useMemo(
    () => boundProject(projectsQuery.data ?? [], workflow),
    [projectsQuery.data, workflow],
  );

  const issuesQuery = useQuery(
    queryOptions({
      queryKey: ["workbench", "station-root", wsId, project?.id ?? ""],
      queryFn: () =>
        api.listIssues({ workspace_id: wsId, project_ids: [project!.id], limit: 100 }),
      enabled: !!wsId && !!project,
    }),
  );

  const issue = useMemo(
    () => workbenchIssue(issuesQuery.data?.issues ?? [], project?.id ?? ""),
    [issuesQuery.data, project],
  );

  // `isPending` is also true for the issue query while it is disabled (no
  // project yet), which would leave the entry loading forever. `isLoading`
  // excludes that idle state.
  const loading =
    workflowsQuery.isLoading || projectsQuery.isLoading || issuesQuery.isLoading;
  const failed = workflowsQuery.isError || projectsQuery.isError || issuesQuery.isError;
  const missing = !loading && !failed && (!workflow || !project);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {loading ? (
        <div className="flex flex-1 items-center justify-center text-body text-muted-foreground">
          {WORKBENCH_COPY.loading}
        </div>
      ) : failed ? (
        <div className="flex flex-1 items-center justify-center">
          <div role="alert" className="max-w-md text-center text-body text-destructive">
            {WORKBENCH_COPY.loadFailed}
          </div>
        </div>
      ) : missing ? (
        <div className="flex flex-1 items-center justify-center">
          <div role="status" className="max-w-md text-center text-body text-muted-foreground">
            {WORKBENCH_COPY.notSeeded}
          </div>
        </div>
      ) : issue ? (
        <RequirementWorkbench issueId={issue.id} />
      ) : (
        <NoRootIssue
          projectId={project!.id}
          projectTitle={project!.title}
          initialStatus={initialWorkflowStatus(workflow)}
          qc={qc}
          wsId={wsId}
        />
      )}
    </div>
  );
}

/**
 * The seeded project has no issue yet. There is deliberately no auto-create:
 * the entry is navigation, and starting a pipeline is an explicit act.
 */
function NoRootIssue({
  projectId,
  projectTitle,
  initialStatus,
  qc,
  wsId,
}: {
  projectId: string;
  projectTitle: string;
  initialStatus: string;
  qc: ReturnType<typeof useQueryClient>;
  wsId: string;
}) {
  const createIssue = useCreateIssue();
  const labelsQuery = useQuery(labelListOptions(wsId));
  const [failure, setFailure] = useState<string | null>(null);

  async function start() {
    setFailure(null);
    try {
      await createIssue.mutateAsync({
        title: pipelineRootTitle(projectTitle),
        description: pipelineRootDescription({ projectId, projectTitle }),
        project_id: projectId,
        // The station workflow has no backlog column; filing there is rejected
        // by the server. Its first status is the only valid starting point.
        status: initialStatus,
        label_ids: requirementLabelIds(labelsQuery.data ?? []),
      });
      await qc.invalidateQueries({ queryKey: ["workbench", "station-root", wsId, projectId] });
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <div className="flex flex-1 items-center justify-center">
      <div className="max-w-md space-y-3 text-center">
        <Workflow className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
        <p className="text-body text-muted-foreground">{WORKBENCH_COPY.noRoot}</p>
        <Button size="sm" onClick={() => void start()} disabled={createIssue.isPending}>
          {WORKBENCH_COPY.start}
        </Button>
        {failure ? (
          <p role="alert" className="text-caption text-destructive">
            {WORKBENCH_COPY.createFailed}
            {failure}
          </p>
        ) : null}
      </div>
    </div>
  );
}
