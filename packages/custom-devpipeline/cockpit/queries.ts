import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { DEV_PIPELINE_COLUMNS } from "./stage-model";

/**
 * The cockpit's own query, keyed under the upstream `["issues", wsId]` prefix
 * so the websocket handlers that invalidate every issue cache refresh it too.
 *
 * The ordering is part of the key on purpose: upstream's last-activity
 * invalidation refetches only the issue keys whose objects encode
 * `sort_by: "last_activity"` (`packages/core/issues/cache-coordinator.ts`), so
 * a key without it is skipped by every `comment:created` re-sort.
 */
const DEV_PIPELINE_SORT = { sort_by: "last_activity", sort_direction: "desc" } as const;

/** How many of the most recently active tasks the cockpit loads. */
export const DEV_PIPELINE_WINDOW = 200;

/** The cockpit list's key; the project ids are sorted so one set is one entry. */
export function devPipelineIssuesKey(wsId: string, projectIds: readonly string[]) {
  return [
    "issues",
    wsId,
    "dev-pipeline",
    "list",
    [...projectIds].sort(),
    DEV_PIPELINE_SORT,
  ] as const;
}

/**
 * Mark the cockpit's own list stale. A local write (`confirmApproval`) patches
 * the upstream issue caches and leaves this key alone, so the page invalidates
 * it itself rather than waiting for someone else's event.
 */
export function invalidateDevPipelineIssues(
  qc: QueryClient,
  wsId: string,
  projectIds: readonly string[],
) {
  return qc.invalidateQueries({ queryKey: devPipelineIssuesKey(wsId, projectIds) });
}

/**
 * The pipeline's tasks: issues of the projects bound to the seeded workflow
 * that sit on one of its nine columns, most recently active first. `total` is
 * the server's count for that same window, so a truncated list can say so.
 *
 * `staleTime: 0` + `refetchOnWindowFocus: true` cover the one event this key
 * cannot see: a title edited in another tab arrives as an `issue:updated`
 * payload that patches the upstream list / my / flat / table caches only, and
 * the workspace query client never refetches on focus by default.
 */
export function devPipelineIssuesOptions(wsId: string, projectIds: readonly string[]) {
  const ids = [...projectIds].sort();
  return queryOptions({
    queryKey: devPipelineIssuesKey(wsId, ids),
    queryFn: () =>
      api.listIssues({
        workspace_id: wsId,
        project_ids: ids,
        statuses: [...DEV_PIPELINE_COLUMNS],
        sort_by: DEV_PIPELINE_SORT.sort_by,
        sort_direction: DEV_PIPELINE_SORT.sort_direction,
        limit: DEV_PIPELINE_WINDOW,
      }),
    enabled: !!wsId && ids.length > 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}
