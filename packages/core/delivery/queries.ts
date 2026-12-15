import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useWorkspaceId } from "../hooks";
import type { DeliveryRow, DeliveryRowsResponse, Issue, UpdateDeliveryFieldsRequest } from "../types";

// The delivery board's rows carry a project's progress and its task health, so
// they go stale on exactly the events that already refresh project progress.
// The keys live under their own prefix; invalidateProjectProgress refreshes
// both, which is why the board never needs a second invalidation site.
export const deliveryKeys = {
  all: (wsId: string) => ["delivery", wsId] as const,
  list: (wsId: string) => [...deliveryKeys.all(wsId), "list"] as const,
};

export function deliveryRowsOptions(wsId: string) {
  return queryOptions({
    queryKey: deliveryKeys.list(wsId),
    queryFn: () => api.listDeliveryPackages(wsId),
  });
}

/**
 * How many of a project's tasks the drill-down asks for at a time. The listing
 * endpoint caps `limit` at 100, so one request cannot return a large project in
 * full; the drill-down pages with `offset` and shows the running total instead
 * of silently presenting the first page as the whole set.
 */
export const DELIVERY_DRILLDOWN_PAGE_SIZE = 50;

/** One page of a project's tasks, plus how many the project has in all. */
export type DeliveryIssuesPage = {
  issues: Issue[];
  total: number;
};

// Deliberately outside `deliveryKeys.list`: expanding a row must not be
// invalidated by the events that refresh progress, or every issue event would
// refetch every open drill-down.
export const deliveryIssueKeys = {
  all: (wsId: string) => [...deliveryKeys.all(wsId), "issues"] as const,
  byProject: (wsId: string, projectId: string) =>
    [...deliveryIssueKeys.all(wsId), projectId] as const,
};

/**
 * A project's tasks, newest activity first, one page at a time. Fetched when a
 * row is expanded and never before: the total table is one request, and
 * prefetching tasks for every row would turn it into one request per project.
 *
 * `getNextPageParam` walks by how many rows are already loaded rather than by
 * page index, so a page the server trims shorter than the page size (or a
 * second page racing an issue that was just deleted) still ends the walk
 * instead of skipping rows or looping on an empty page.
 */
export function projectDeliveryIssuesOptions(wsId: string, projectId: string) {
  return infiniteQueryOptions({
    queryKey: deliveryIssueKeys.byProject(wsId, projectId),
    queryFn: async ({ pageParam }): Promise<DeliveryIssuesPage> => {
      const res = await api.listIssues({
        project_id: projectId,
        limit: DELIVERY_DRILLDOWN_PAGE_SIZE,
        offset: pageParam,
        sort_by: "updated_at",
        sort_direction: "desc",
      });
      return { issues: res.issues, total: res.total };
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((count, page) => count + page.issues.length, 0);
      if (lastPage.issues.length === 0 || loaded >= lastPage.total) return undefined;
      return loaded;
    },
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
    mutationFn: ({
      projectId,
      ...fields
    }: { projectId: string } & UpdateDeliveryFieldsRequest) =>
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
