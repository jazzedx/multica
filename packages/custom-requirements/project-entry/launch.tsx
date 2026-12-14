"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCreateIssue } from "@multica/core/issues";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { labelListOptions } from "@multica/core/labels/queries";
import { projectDetailOptions } from "@multica/core/projects/queries";
import { paths, useWorkspaceSlug } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { Workflow } from "@multica/ui/icons";
import { useNavigation } from "@multica/views/navigation";
import { PIPELINE_ENTRY_COPY } from "./copy";
import {
  findPipelineRootIssue,
  initialWorkflowStatus,
  pipelineRootDescription,
  pipelineRootTitle,
  requirementLabelIds,
} from "./model";

/**
 * The project detail page's launch entry (MULT-41).
 *
 * One click creates the project's root requirement issue — carrying
 * `project_id`, so the collab workbench resolves that project's workflow — and
 * opens the workbench. A project has one root: before creating anything the
 * entry re-reads the project's root issues and opens an existing root instead,
 * so a second click never starts a second pipeline.
 */

export type PipelineLaunchState = "loading" | "ready" | "pending" | "error";

export interface PipelineLaunchButtonProps {
  state: PipelineLaunchState;
  message?: string;
  onLaunch: () => void;
}

/** The button itself, with no data dependencies, so its states are testable. */
export function PipelineLaunchButton({ state, message, onLaunch }: PipelineLaunchButtonProps) {
  const busy = state === "loading" || state === "pending";
  return (
    <span className="relative inline-flex">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        aria-busy={busy}
        onClick={onLaunch}
      >
        <Workflow className="size-3.5" />
        {state === "pending" ? PIPELINE_ENTRY_COPY.launching : PIPELINE_ENTRY_COPY.launch}
      </Button>
      {state === "error" && message ? (
        <span
          role="alert"
          className="absolute right-0 top-full z-10 mt-1 max-w-72 rounded-md border bg-background px-2 py-1 text-caption text-destructive shadow-sm"
        >
          {message}
        </span>
      ) : null}
    </span>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : String(error);
}

export function RequirementPipelineLaunchEntry({ projectId }: { projectId: string }) {
  const wsId = useWorkspaceId();
  const slug = useWorkspaceSlug();
  const router = useNavigation();
  const qc = useQueryClient();
  const project = useQuery(projectDetailOptions(wsId, projectId));
  const labels = useQuery(labelListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  const workflow =
    workflows.data?.find((item) => item.id === project.data?.workflow_id) ?? null;
  const rootsKey = ["custom-requirements", "pipeline-roots", wsId, projectId] as const;
  const roots = useQuery({
    queryKey: rootsKey,
    queryFn: () => api.listIssues({ project_id: projectId, top_level_only: true, limit: 100 }),
  });
  const createIssue = useCreateIssue();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const unavailable = !project.data || !slug;
  const state: PipelineLaunchState = pending
    ? "pending"
    : project.isLoading ||
        roots.isLoading ||
        labels.isLoading ||
        workflows.isLoading ||
        unavailable
      ? "loading"
      : failure || project.isError || roots.isError || workflows.isError
        ? "error"
        : "ready";
  const message = failure
    ? `${PIPELINE_ENTRY_COPY.failed}${failure}`
    : project.isError
      ? PIPELINE_ENTRY_COPY.projectFailed
      : roots.isError
        ? `${PIPELINE_ENTRY_COPY.rootsFailed}${errorMessage(roots.error)}`
        : workflows.isError
          ? `${PIPELINE_ENTRY_COPY.workflowsFailed}${errorMessage(workflows.error)}`
          : undefined;

  async function launch() {
    if (!project.data || !slug || pending) return;
    setPending(true);
    setFailure(null);
    try {
      // Read the project's roots again before deciding: a cached page may have
      // been open while another tab started this project's pipeline.
      const fresh = await roots.refetch();
      if (fresh.error) throw fresh.error;
      const existing = findPipelineRootIssue(fresh.data?.issues ?? [], projectId);
      if (existing) {
        router.push(paths.workspace(slug).requirementWorkbench(existing.id));
        return;
      }

      const created = await createIssue.mutateAsync({
        title: pipelineRootTitle(project.data.title),
        description: pipelineRootDescription({
          projectId,
          projectTitle: project.data.title,
        }),
        project_id: projectId,
        // The project's workflow decides the first column. A station-bound
        // project has no backlog column, so a hardcoded backlog is rejected.
        status: initialWorkflowStatus(workflow),
        label_ids: requirementLabelIds(labels.data ?? []),
      });
      await qc.invalidateQueries({ queryKey: rootsKey });
      router.push(paths.workspace(slug).requirementWorkbench(created.id));
    } catch (cause) {
      setFailure(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return <PipelineLaunchButton state={state} message={message} onLaunch={() => void launch()} />;
}
