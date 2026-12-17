"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueStatusListOptions } from "@multica/core/issue-statuses";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { childIssueProgressOptions } from "@multica/core/issues";
import { labelListOptions } from "@multica/core/labels/queries";
import { useRequiredWorkspaceSlug, paths } from "@multica/core/paths";
import { findCollabWorkflow, gateKeysOf } from "../collab";
import { REQUIREMENT_LABEL_NAME } from "../model";
import { requirementFromIssue, type Requirement } from "./model";

export const deliveryRequirementKeys = {
  all: (wsId: string) => ["custom-requirements", "delivery-requirements", wsId] as const,
  list: (wsId: string, labelId: string, projectId: string | null = null) =>
    [...deliveryRequirementKeys.all(wsId), projectId ?? "all", labelId] as const,
};

/**
 * Requirements are issues carrying the seeded `需求` label. Passing a
 * `projectId` scopes the projection to that project and issues the list
 * query with `project_id`; `null` disables the query (no selected project).
 * Omitting the argument keeps the workspace-wide projection the legacy
 * delivery console still consumes.
 */
export function useDeliveryRequirements(projectId?: string | null): {
  requirements: readonly Requirement[];
  isLoading: boolean;
  isError: boolean;
  refresh: () => void;
} {
  const scoped = projectId !== undefined;
  const scopeProjectId = typeof projectId === "string" && projectId.trim() ? projectId.trim() : null;
  const wsId = useWorkspaceId();
  const slug = useRequiredWorkspaceSlug();
  const labels = useQuery(labelListOptions(wsId));
  const requirementLabel = useMemo(
    () => labels.data?.find((label) => label.name.trim() === REQUIREMENT_LABEL_NAME),
    [labels.data],
  );
  const enabled = Boolean(requirementLabel) && (!scoped || Boolean(scopeProjectId));
  const issues = useQuery({
    queryKey: deliveryRequirementKeys.list(
      wsId,
      requirementLabel?.id ?? "missing",
      scopeProjectId,
    ),
    queryFn: () =>
      api.listIssues({
        ...(scopeProjectId ? { project_id: scopeProjectId } : {}),
        label_ids: [requirementLabel!.id],
        limit: 100,
        sort_by: "updated_at",
        sort_direction: "desc",
      }),
    enabled,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  const statuses = useQuery(issueStatusListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  const progress = useQuery(childIssueProgressOptions(wsId));
  // The workflow/status/progress reads only enrich the Epic projection: a
  // workspace that cannot read one still gets the requirement rows.
  const statusNames = useMemo(
    () =>
      Object.fromEntries((statuses.data ?? []).map((entry) => [entry.key, entry.name])) as Record<
        string,
        string
      >,
    [statuses.data],
  );

  const requirements = useMemo(
    () =>
      (issues.data?.issues ?? [])
        .filter((issue) => !scopeProjectId || issue.project_id === scopeProjectId)
        .map((issue) => {
          const workflow = workflows.data ? findCollabWorkflow(workflows.data, issue.project_id) : null;
          const gateKeys = workflow ? gateKeysOf(workflow, statusNames) : undefined;
          return {
            ...requirementFromIssue(issue, {
              slices: progress.data?.get(issue.id),
              statusNames,
              gateKeys,
            }),
            href: paths.workspace(slug).requirementWorkbench(issue.id),
          };
        }),
    [issues.data, scopeProjectId, slug, workflows.data, statusNames, progress.data],
  );

  return {
    requirements,
    isLoading: labels.isLoading || (enabled && issues.isLoading),
    isError: labels.isError || (enabled && issues.isError),
    refresh: () => {
      void labels.refetch();
      void issues.refetch();
      void statuses.refetch();
      void workflows.refetch();
      void progress.refetch();
    },
  };
}
