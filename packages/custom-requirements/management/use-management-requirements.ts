"use client";

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueStatusListOptions } from "@multica/core/issue-statuses";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { childrenByParentsOptions } from "@multica/core/issues";
import { useRequiredWorkspaceSlug } from "@multica/core/paths";
import { projectListOptions } from "@multica/core/projects/queries";
import type { Issue, IssueStatusCategory, IssueWorkflow, Project } from "@multica/core/types";
import { useDeliveryRequirements } from "../delivery-control/use-delivery-requirements";
import {
  buildRequirementHierarchy,
  epicOfNode,
  filterManagementNodes,
  findManagedNode,
  managementMetrics,
  managementPhaseCounts,
  type ManagementMetrics,
  type ManagementPhaseFilter,
  type ManagementQuery,
  type ManagedRequirementNode,
} from "./model";

const EMPTY_CHILDREN: ReadonlyMap<string, readonly Issue[]> = new Map();

export interface UseManagementRequirementsResult {
  wsId: string;
  slug: string;
  projects: readonly Project[];
  workflows: readonly IssueWorkflow[];
  statusNames: Readonly<Record<string, string>>;
  /** Full workspace hierarchy. */
  nodes: readonly ManagedRequirementNode[];
  /** Nodes matching the current query (including phase tab). */
  visible: readonly ManagedRequirementNode[];
  counts: Record<ManagementPhaseFilter, number>;
  metrics: ManagementMetrics;
  selected: ManagedRequirementNode | null;
  selectedEpic: ManagedRequirementNode | null;
  /** Selected node exists in the hierarchy but current filters hide it. */
  selectedHidden: boolean;
  isLoading: boolean;
  isError: boolean;
  notSeeded: boolean;
  /** Number of requirements loaded into the projection (capped page). */
  loaded: number;
  total: number;
  devIssuesLoading: boolean;
  devIssuesError: boolean;
  refresh: () => void;
}

/**
 * Loads the workspace requirement pool plus the projects, workflows, statuses
 * and child issues needed to draw the Epic → Feature/Story → dev Issue ledger.
 */
export function useManagementRequirements(
  query: ManagementQuery,
): UseManagementRequirementsResult {
  const wsId = useWorkspaceId() ?? "";
  const slug = useRequiredWorkspaceSlug();
  const queryClient = useQueryClient();
  const requirementsState = useDeliveryRequirements();

  const projectsQuery = useQuery(projectListOptions(wsId));
  const workflowsQuery = useQuery(issueWorkflowListOptions(wsId));
  const statusesQuery = useQuery(issueStatusListOptions(wsId));

  const projects = useMemo(
    () => (projectsQuery.data ?? []) as Project[],
    [projectsQuery.data],
  );
  const workflows = useMemo<readonly IssueWorkflow[]>(
    () => workflowsQuery.data ?? [],
    [workflowsQuery.data],
  );
  const statusNames = useMemo(
    () =>
      Object.fromEntries((statusesQuery.data ?? []).map((entry) => [entry.key, entry.name])) as Record<
        string,
        string
      >,
    [statusesQuery.data],
  );
  const statusCategories = useMemo(
    () =>
      Object.fromEntries(
        (statusesQuery.data ?? []).map((entry) => [entry.key, entry.category]),
      ) as Record<string, IssueStatusCategory>,
    [statusesQuery.data],
  );

  // Feature/Story issues whose child issues may be dev issues.
  const featureIssueIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of requirementsState.requirements) {
      if (row.issueId && row.level === "L1") ids.add(row.issueId);
    }
    return [...ids].sort();
  }, [requirementsState.requirements]);

  const childrenQuery = useQuery(
    childrenByParentsOptions(wsId, featureIssueIds, queryClient),
  );
  const devIssuesByParentId = childrenQuery.data ?? EMPTY_CHILDREN;

  const nodes = useMemo(
    () =>
      buildRequirementHierarchy({
        requirements: requirementsState.requirements,
        devIssuesByParentId,
        projects,
        workflows,
        statusNames,
        statusCategories,
      }),
    [
      requirementsState.requirements,
      devIssuesByParentId,
      projects,
      workflows,
      statusNames,
      statusCategories,
    ],
  );

  const visible = useMemo(
    () => filterManagementNodes(nodes, query),
    [nodes, query],
  );
  const counts = useMemo(
    () => managementPhaseCounts(nodes, query),
    [nodes, query],
  );
  const metrics = useMemo(() => managementMetrics(visible), [visible]);

  const selected = useMemo(() => findManagedNode(nodes, query.req), [nodes, query.req]);
  const selectedEpic = useMemo(
    () => epicOfNode(nodes, selected),
    [nodes, selected],
  );
  const selectedHidden = selected ? !visible.includes(selected) : false;

  return {
    wsId,
    slug,
    projects,
    workflows,
    statusNames,
    nodes,
    visible,
    counts,
    metrics,
    selected,
    selectedEpic,
    selectedHidden,
    isLoading: requirementsState.isLoading,
    isError: requirementsState.isError,
    notSeeded: requirementsState.notSeeded,
    loaded: requirementsState.requirements.length,
    total: requirementsState.total,
    devIssuesLoading: childrenQuery.isLoading,
    devIssuesError: childrenQuery.isError,
    refresh: () => {
      requirementsState.refresh();
      void childrenQuery.refetch();
      void projectsQuery.refetch();
      void workflowsQuery.refetch();
      void statusesQuery.refetch();
    },
  };
}
