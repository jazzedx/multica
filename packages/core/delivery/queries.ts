import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useWorkspaceId } from "../hooks";
import { projectKeys } from "../projects/queries";
import type { DeliveryRow, DeliveryRowsResponse, IssueStatusCategory, UpdateDeliveryFieldsRequest } from "../types";

// Project events and visibility changes invalidate the whole project tree.
// Local writes also refresh the list in case a realtime event is missed.
// Label events refresh row progress through invalidateProjectProgress; other
// issue events refresh what they move through issues/board-refresh.ts.
export const deliveryKeys = {
  all: (wsId: string) => [...projectKeys.all(wsId), "delivery"] as const,
  list: (wsId: string) => [...deliveryKeys.all(wsId), "list"] as const,
  risks: (wsId: string, today: string) => [...deliveryKeys.all(wsId), "risks", today] as const,
  groupRisks: (wsId: string, today: string, projectId: string | null) =>
    [...deliveryKeys.risks(wsId, today), "group", projectId ?? "__no_project__"] as const,
};

/** The risk and blocker task list, scoped to the board's "today". */
export function deliveryRisksOptions(wsId: string, today: string, timeZone?: string, dueSoonDays = 3) {
  return queryOptions({
    queryKey: deliveryKeys.risks(wsId, today),
    queryFn: () => api.listDeliveryRisks(wsId, { today, due_soon_days: dueSoonDays, tz: timeZone }),
    enabled: !!wsId && !!today,
  });
}

/**
 * The risk tasks of one project, or of the tasks without one (null). The
 * workspace-wide list is capped, so a drawer whose counts promise more tasks
 * than that list carries reads its own group.
 */
export function deliveryGroupRisksOptions(
  wsId: string,
  today: string,
  projectId: string | null,
  timeZone?: string,
  dueSoonDays = 3,
) {
  return queryOptions({
    queryKey: deliveryKeys.groupRisks(wsId, today, projectId),
    queryFn: () =>
      api.listDeliveryRisks(wsId, {
        today,
        due_soon_days: dueSoonDays,
        tz: timeZone,
        ...(projectId ? { project_id: projectId } : { no_project: true }),
      }),
    enabled: !!wsId && !!today,
  });
}

export function deliveryRowsOptions(wsId: string) {
  return queryOptions({
    queryKey: deliveryKeys.list(wsId),
    queryFn: () => api.listDeliveryPackages(wsId),
  });
}

/** One page of a project's tasks for the drill-down. */
export const DELIVERY_DRILLDOWN_LIMIT = 50;

// A collapsed project is marked stale without an extra network request.
export const deliveryIssueKeys = {
  all: (wsId: string) => [...deliveryKeys.all(wsId), "issues"] as const,
  byProject: (wsId: string, projectId: string) => [...deliveryIssueKeys.all(wsId), projectId] as const,
  noProject: (wsId: string) => [...deliveryIssueKeys.all(wsId), "__no_project__"] as const,
};

/**
 * A project's tasks in project order (pinned, then not yet ranked by recent
 * update, then manual). Fetched when a row is expanded and
 * never before: the total table is one request, and prefetching tasks for every
 * row would turn it into one request per project.
 */
export function projectDeliveryIssuesOptions(wsId: string, projectId: string, search = "") {
  return infiniteQueryOptions({
    queryKey: [...deliveryIssueKeys.byProject(wsId, projectId), search.trim()] as const,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api.listIssues({
        workspace_id: wsId,
        project_id: projectId,
        q: search.trim() || undefined,
        offset: pageParam,
        limit: DELIVERY_DRILLDOWN_LIMIT,
        // The same project-scoped order the workspace project tree reads.
        sort_by: "project_order",
        sort_direction: "asc",
      }),
    getNextPageParam: ({ issues, total }, _pages, offset) => {
      const next = offset + issues.length;
      return issues.length > 0 && next < total ? next : undefined;
    },
  });
}

/**
 * Every task outside a project, newest activity first, paged like a project's
 * drill-down. This is the full 无项目 list — the project rows' counterpart —
 * not only the ones carrying a risk.
 */
export function noProjectDeliveryIssuesOptions(wsId: string, search = "") {
  return infiniteQueryOptions({
    queryKey: [...deliveryIssueKeys.noProject(wsId), search.trim()] as const,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api.listIssues({
        workspace_id: wsId,
        include_no_project: true,
        q: search.trim() || undefined,
        offset: pageParam,
        limit: DELIVERY_DRILLDOWN_LIMIT,
        sort_by: "updated_at",
        sort_direction: "desc",
      }),
    getNextPageParam: ({ issues, total }, _pages, offset) => {
      const next = offset + issues.length;
      return issues.length > 0 && next < total ? next : undefined;
    },
  });
}

/**
 * The 无项目 group's completion, counted the way a project's progress is:
 * closed-category (cancelled) tasks leave the scope, done-category tasks count
 * as completed, started tasks drive the live bar, and percent is completed /
 * scope rounded down.
 */
export function noProjectDeliveryProgressOptions(wsId: string) {
  return queryOptions({
    queryKey: [...deliveryIssueKeys.noProject(wsId), "progress"] as const,
    queryFn: async () => {
      const count = async (status_categories?: IssueStatusCategory[]) =>
        (
          await api.listIssues({
            workspace_id: wsId,
            include_no_project: true,
            limit: 1,
            ...(status_categories ? { status_categories } : {}),
          })
        ).total;
      const [total, completed, started, cancelled] = await Promise.all([
        count(),
        count(["done"]),
        count(["started"]),
        count(["closed"]),
      ]);
      const scope = Math.max(0, total - cancelled);
      return {
        total,
        progress: {
          unit: "issues" as const,
          scope,
          completed,
          started,
          unstarted: Math.max(0, scope - completed - started),
          cancelled,
          percent: scope > 0 ? Math.floor((completed * 100) / scope) : 0,
        },
      };
    },
    enabled: !!wsId,
  });
}

/**
 * Saves one row's three fields. The response is the whole row, so the cache is
 * replaced in place instead of refetched: a refetch would also re-sort the table
 * under the cursor while the person is still editing.
 */
export function useUpdateDeliveryPackage() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ projectId, ...fields }: { projectId: string } & UpdateDeliveryFieldsRequest) =>
      api.updateDeliveryPackage(wsId, projectId, fields),
    onSuccess: (row: DeliveryRow | null, { projectId }) => {
      if (!row) return;
      // Ask the server what the list looks like once, rather than trusting a
      // hand-built row: health and progress are server-derived and the save can
      // race another member's change to the same project.
      qc.setQueryData<DeliveryRowsResponse>(deliveryKeys.list(wsId), (old) =>
        old
          ? {
              ...old,
              items: old.items.map((item) => (item.project.id === projectId ? row : item)),
            }
          : old,
      );
    },
    onSettled: (row) => {
      // The row above covers the happy path; a rejected or unparseable write
      // still has to leave the cache consistent with what the server holds.
      if (!row) qc.invalidateQueries({ queryKey: deliveryKeys.list(wsId) });
    },
  });
}
