"use client";

import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueStatusListOptions } from "@multica/core/issue-statuses";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { childIssueProgressOptions } from "@multica/core/issues";
import { labelListOptions } from "@multica/core/labels/queries";
import { propertyListOptions } from "@multica/core/properties";
import { useRequiredWorkspaceSlug, paths } from "@multica/core/paths";
import { findCollabWorkflow, gateKeysOf } from "../collab";
import { linearNodeOwnerOf } from "../linear-flow/pipeline-nodes";
import { readRootMarkers } from "../dispatch/markers";
import {
  requirementLifecycle,
  requirementOriginOf,
  requirementSlicesOf,
  statusNeedsGateEvidence,
  type RequirementWorkbenchSlice,
} from "../lifecycle";
import { REQUIREMENT_LABEL_NAME, parseSourceTrace, requirementMetaFromIssue } from "../model";
import { chainStageOfRequirement, needsChainGateEvidence } from "../stage-chain/model";
import { requirementFromIssue, type Requirement } from "./model";

export const deliveryRequirementKeys = {
  all: (wsId: string) => ["custom-requirements", "delivery-requirements", wsId] as const,
  list: (wsId: string, labelId: string, projectId: string | null = null) =>
    [...deliveryRequirementKeys.all(wsId), projectId ?? "all", labelId] as const,
  evidence: (wsId: string, issueId: string) =>
    [...deliveryRequirementKeys.all(wsId), "evidence", issueId] as const,
};

export interface DeliveryRequirementSlices {
  research: readonly Requirement[];
  docs: readonly Requirement[];
  dev: readonly Requirement[];
}

const EMPTY_SLICES: DeliveryRequirementSlices = { research: [], docs: [], dev: [] };

/**
 * Requirements are issues carrying the seeded `需求` label. Passing a
 * `projectId` scopes the projection to that project and issues the list
 * query with `project_id`; `null` disables the query (no selected project).
 * Omitting the argument keeps the workspace-wide projection. Each row carries
 * the MULT-92 derived lifecycle, workbench slices and source trace.
 */
export function useDeliveryRequirements(projectId?: string | null): {
  requirements: readonly Requirement[];
  slices: DeliveryRequirementSlices;
  /** Server-reported total before the 100-row page clamp. */
  total: number;
  /** Labels loaded and the workspace has no seeded 需求 label. */
  notSeeded: boolean;
  isLoading: boolean;
  isError: boolean;
  refresh: () => void;
} {
  const scoped = projectId !== undefined;
  const scopeProjectId = typeof projectId === "string" && projectId.trim() ? projectId.trim() : null;
  const wsId = useWorkspaceId();
  const slug = useRequiredWorkspaceSlug();
  const labels = useQuery(labelListOptions(wsId));
  const properties = useQuery(propertyListOptions(wsId));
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

  const evidenceIssues = useMemo(() => {
    if (!issues.data || !properties.data) return [];
    return issues.data.issues.filter(
      (issue) =>
        (!scopeProjectId || issue.project_id === scopeProjectId) &&
        (statusNeedsGateEvidence(issue.status) || needsChainGateEvidence(issue.status)) &&
        requirementMetaFromIssue(issue, properties.data).requirementType === "标准",
    );
  }, [issues.data, scopeProjectId, properties.data]);

  const evidenceQueries = useQueries({
    queries: evidenceIssues.map((issue) => ({
      queryKey: deliveryRequirementKeys.evidence(wsId, issue.id),
      queryFn: () => api.listComments(issue.id),
      staleTime: 30_000,
      refetchOnWindowFocus: true,
    })),
  });

  // Gate and artifact evidence lives in the root issue's timeline, the same
  // markers the server reads, so a dragged status column cannot pass G5.
  const markersByIssue = useMemo(() => {
    const map = new Map<string, ReturnType<typeof readRootMarkers>>();
    evidenceIssues.forEach((issue, index) => {
      const comments = evidenceQueries[index]?.data;
      if (comments) map.set(issue.id, readRootMarkers(comments));
    });
    return map;
  }, [evidenceIssues, evidenceQueries]);

  const requirements = useMemo<Requirement[]>(() => {
    const rows = (issues.data?.issues ?? [])
      .filter((issue) => !scopeProjectId || issue.project_id === scopeProjectId)
      .map((issue) => {
        const workflow = workflows.data ? findCollabWorkflow(workflows.data, issue.project_id) : null;
        const gateKeys = workflow ? gateKeysOf(workflow, statusNames) : undefined;
        const base = requirementFromIssue(issue, {
          slices: progress.data?.get(issue.id),
          statusNames,
          gateKeys,
        });
        const meta = requirementMetaFromIssue(issue, properties.data ?? []);
        const sourceTrace = parseSourceTrace(issue.description);
        const markers = markersByIssue.get(issue.id);
        // MULT-261: the widened evidence fetch also feeds the chain stage;
        // lifecycle keeps its existing evidence gate so slices do not move.
        const lifecycleMarkers = statusNeedsGateEvidence(issue.status) ? markers : undefined;
        const lifecycle = requirementLifecycle({
          statusKey: issue.status,
          status: base.status,
          group: base.group,
          requirementType: meta.requirementType,
          startPhase: meta.startPhase,
          approvedGates: lifecycleMarkers?.approvedGates,
          artifacts: lifecycleMarkers?.artifacts,
        });
        const sliceInput = {
          requirementType: meta.requirementType,
          lifecycle,
          sourceTrace,
        };
        const pipelineOwner = linearNodeOwnerOf(workflow, issue.project_id, issue.status);
        const approvedGates = markers?.approvedGates;
        const chainStage = chainStageOfRequirement({
          statusKey: issue.status,
          status: base.status,
          requirementType: meta.requirementType,
          specStatus: base.specStatus,
          approvedGates,
          artifacts: markers?.artifacts,
          sourceTrace,
          lifecycle: lifecycle.state,
          blocked: lifecycle.blocked,
        });
        return {
          ...base,
          projectId: issue.project_id,
          ...(meta.level ? { level: meta.level } : {}),
          requirementType: meta.requirementType,
          startPhase: meta.startPhase,
          lifecycle: lifecycle.state,
          lifecycleLabel: lifecycle.label,
          lifecycleStage: lifecycle.stage,
          lifecycleStages: lifecycle.stages,
          blocked: lifecycle.blocked,
          progressDenominator: lifecycle.progressDenominator,
          origin: requirementOriginOf(sliceInput),
          workbenchSlices: requirementSlicesOf(sliceInput),
          sourceTrace,
          pipelineOwner,
          chainStage,
          ...(approvedGates !== undefined ? { approvedGates } : {}),
          href: paths.workspace(slug).requirementWorkbench(issue.id),
        };
      });
    // Legacy rows without a stored 需求层级 fall back to the parent link:
    // a child of another requirement item is an L1, everything else an L0.
    const requirementIssueIds = new Set(
      rows.map((row) => row.issueId).filter((id): id is string => Boolean(id)),
    );
    return rows.map((row) => {
      if (row.level) return row;
      const inherited =
        row.parentIssueId && requirementIssueIds.has(row.parentIssueId) ? "L1" : "L0";
      return { ...row, level: inherited };
    });
  }, [
      issues.data,
      scopeProjectId,
      markersByIssue,
      properties.data,
      slug,
      workflows.data,
      statusNames,
      progress.data,
    ],
  );

  const slices = useMemo<DeliveryRequirementSlices>(() => {
    if (requirements.length === 0) return EMPTY_SLICES;
    const bySlice = (slice: RequirementWorkbenchSlice) =>
      requirements.filter((row) => row.workbenchSlices?.includes(slice));
    return { research: bySlice("research"), docs: bySlice("docs"), dev: bySlice("dev") };
  }, [requirements]);

  return {
    requirements,
    slices,
    total: issues.data?.total ?? requirements.length,
    notSeeded: labels.isSuccess && !requirementLabel && !labels.isError,
    isLoading: labels.isLoading || (enabled && issues.isLoading),
    isError: labels.isError || (enabled && issues.isError),
    refresh: () => {
      void labels.refetch();
      void properties.refetch();
      void issues.refetch();
      void statuses.refetch();
      void workflows.refetch();
      void progress.refetch();
      for (const query of evidenceQueries) void query.refetch();
    },
  };
}
