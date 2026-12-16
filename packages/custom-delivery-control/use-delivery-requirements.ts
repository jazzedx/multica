"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { labelListOptions } from "@multica/core/labels/queries";
import { useRequiredWorkspaceSlug, paths } from "@multica/core/paths";
import { REQUIREMENT_LABEL_NAME } from "@multica/custom-requirements/model";
import { requirementFromIssue, type Requirement } from "./model";

export const deliveryRequirementKeys = {
  all: (wsId: string) => ["custom-delivery-control", "requirements", wsId] as const,
  list: (wsId: string, labelId: string) =>
    [...deliveryRequirementKeys.all(wsId), labelId] as const,
};

/**
 * Requirements are the workspace's top-level issues carrying the seeded
 * `需求` label. The query refetches on every mount so a requirement Mika
 * created in chat shows up as soon as the delivery console is opened again.
 */
export function useDeliveryRequirements(): {
  requirements: readonly Requirement[];
  isLoading: boolean;
  isError: boolean;
  refresh: () => void;
} {
  const wsId = useWorkspaceId();
  const slug = useRequiredWorkspaceSlug();
  const labels = useQuery(labelListOptions(wsId));
  const requirementLabel = useMemo(
    () => labels.data?.find((label) => label.name.trim() === REQUIREMENT_LABEL_NAME),
    [labels.data],
  );
  const issues = useQuery({
    queryKey: deliveryRequirementKeys.list(wsId, requirementLabel?.id ?? "missing"),
    queryFn: () =>
      api.listIssues({
        label_ids: [requirementLabel!.id],
        limit: 100,
        sort_by: "updated_at",
        sort_direction: "desc",
      }),
    enabled: Boolean(requirementLabel),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  const requirements = useMemo(
    () =>
      (issues.data?.issues ?? []).map((issue) => ({
        ...requirementFromIssue(issue),
        href: paths.workspace(slug).requirementWorkbench(issue.id),
      })),
    [issues.data, slug],
  );

  return {
    requirements,
    isLoading: labels.isLoading || (Boolean(requirementLabel) && issues.isLoading),
    isError: labels.isError || issues.isError,
    refresh: () => {
      void labels.refetch();
      void issues.refetch();
    },
  };
}
