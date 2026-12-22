import { queryOptions, type QueryKey } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import type { DashboardWorkload, DashboardWorkloadGranularity } from "@multica/core/types";

export interface WorkloadScope {
  wsId: string;
  viewerId: string;
  timeZone: string;
  projectId: string | null;
}

async function getWorkload(
  scope: WorkloadScope,
  window: { days: number; granularity?: DashboardWorkloadGranularity } | { from: string; to: string; granularity?: DashboardWorkloadGranularity },
) {
  const data = await api.getDashboardWorkload({
    ...window, ...("days" in window ? { deferCode: true } : {}), project_id: scope.projectId ?? undefined, tz: scope.timeZone,
  });
  // Reject a malformed fallback or an older server ignoring the project
  // filter. A workspace-wide figure must never be labelled as project usage.
  if (!(Date.parse(data.to) > Date.parse(data.from)) ||
      (scope.projectId && (!data.projects || data.projects.some((p) => p.project_id !== scope.projectId)))) {
    throw new Error("Invalid workload response");
  }
  return data;
}

export const workloadKeys = {
  all: (wsId: string) => ["dashboard", wsId, "workload"] as const,
};

function workloadKey({ wsId, viewerId, projectId, timeZone }: WorkloadScope) {
  return [...workloadKeys.all(wsId), viewerId, projectId, timeZone] as const;
}

/**
 * What a board refresh refetches: the rolling-window reads on screen. The
 * pinned range read is left alone; the refreshed window answers with a new
 * cutoff, so the board asks for the matching range once instead of re-running
 * the old window's repository sweep as well.
 */
export function workloadRefreshFilter(wsId: string) {
  return {
    queryKey: workloadKeys.all(wsId),
    type: "active" as const,
    predicate: (query: { queryKey: readonly unknown[] }) => query.queryKey[6] === "days",
  };
}

export function dashboardWorkloadOptions(
  scope: WorkloadScope,
  days: number,
  today: string,
  granularity?: DashboardWorkloadGranularity,
) {
  return queryOptions({
    queryKey: [...workloadKey(scope), "days", days, today, granularity ?? "day"],
    queryFn: () => getWorkload(scope, granularity ? { days, granularity } : { days }),
    staleTime: 30_000,
    enabled: !!scope.wsId && !!scope.viewerId,
  });
}

export function dashboardWorkloadRangeOptions(
  scope: WorkloadScope,
  from: string,
  to: string,
  granularity?: DashboardWorkloadGranularity,
) {
  return queryOptions({
    queryKey: [...workloadKey(scope), "range", from, to, granularity ?? "day"],
    queryFn: () => getWorkload(scope, granularity ? { from, to, granularity } : { from, to }),
    enabled: !!scope.wsId && !!scope.viewerId && !!from && !!to,
    retry: false,
    refetchOnMount: "always",
  });
}

/** Position of the moving cutoff (`to`) in a pinned-window query key. */
const CUTOFF_INDEX = 8;

/** True when two pinned-window keys differ in nothing but the cutoff. */
function sameWindowStart(previous: QueryKey | undefined, next: QueryKey): boolean {
  return (
    previous !== undefined &&
    previous.length === next.length &&
    next.every((part, index) => index === CUTOFF_INDEX || part === previous[index])
  );
}

/**
 * The second half of a deferred board read. Every refresh moves the cutoff and
 * with it the key, so the previous answer stays up while the next one loads.
 * It is never carried to another workspace, viewer, project, zone, range start
 * or bucket size. The comparison panes use the plain range read instead: there
 * the end date is the reader's choice, not a moving clock.
 */
export function dashboardWorkloadCodeOptions(
  scope: WorkloadScope,
  from: string,
  to: string,
  granularity?: DashboardWorkloadGranularity,
) {
  const base = dashboardWorkloadRangeOptions(scope, from, to, granularity);
  return queryOptions({
    ...base,
    placeholderData: (previous: DashboardWorkload | undefined, query: { queryKey: QueryKey } | undefined) =>
      sameWindowStart(query?.queryKey, base.queryKey) ? previous : undefined,
  });
}
