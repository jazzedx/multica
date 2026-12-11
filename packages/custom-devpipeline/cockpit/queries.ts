import { queryOptions } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { DEV_PIPELINE_COLUMNS } from "./stage-model";

/**
 * The cockpit's own query, keyed under the upstream `["issues", wsId]` prefix
 * so the websocket handlers that invalidate every issue cache refresh it too.
 */
const devPipelineKeys = {
  issues: (wsId: string, projectIds: readonly string[]) =>
    ["issues", wsId, "dev-pipeline", "list", projectIds] as const,
};

/** How many of the most recently active tasks the cockpit loads. */
export const DEV_PIPELINE_WINDOW = 200;

/**
 * The pipeline's tasks: issues of the projects bound to the seeded workflow
 * that sit on one of its nine columns, most recently active first. `total` is
 * the server's count for that same window, so a truncated list can say so.
 */
export function devPipelineIssuesOptions(wsId: string, projectIds: readonly string[]) {
  const ids = [...projectIds].sort();
  return queryOptions({
    queryKey: devPipelineKeys.issues(wsId, ids),
    queryFn: () =>
      api.listIssues({
        workspace_id: wsId,
        project_ids: ids,
        statuses: [...DEV_PIPELINE_COLUMNS],
        sort_by: "last_activity",
        sort_direction: "desc",
        limit: DEV_PIPELINE_WINDOW,
      }),
    enabled: !!wsId && ids.length > 0,
  });
}
