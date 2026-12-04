import { queryOptions } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import type { Issue } from "@multica/core/types";

/**
 * Query keys for the custom workspace overview boards. They mirror the
 * upstream `issueKeys` / `workspaceKeys` shapes (same leading segments) so
 * upstream websocket handlers that invalidate `[...wsId]` prefixes also
 * refresh these caches, without the overview module editing upstream key
 * registries.
 */
const overviewKeys = {
  issues: (wsId: string) => ["issues", wsId, "overview"] as const,
  squadMembers: (wsId: string, squadId: string) =>
    ["workspaces", wsId, "squads", squadId, "members"] as const,
};

const WORKSPACE_OVERVIEW_PAGE_SIZE = 100;
const WORKSPACE_OVERVIEW_MAX_ISSUES = 10_000;

async function fetchWorkspaceOverviewIssues(wsId: string) {
  const issues: Issue[] = [];
  for (let offset = 0; offset < WORKSPACE_OVERVIEW_MAX_ISSUES;) {
    const page = await api.listIssues({
      workspace_id: wsId,
      limit: WORKSPACE_OVERVIEW_PAGE_SIZE,
      offset,
    });
    issues.push(...page.issues);
    if (page.issues.length < WORKSPACE_OVERVIEW_PAGE_SIZE || issues.length >= page.total) break;
    offset += page.issues.length;
  }
  return issues;
}

export function workspaceOverviewIssuesOptions(wsId: string) {
  return queryOptions({
    queryKey: overviewKeys.issues(wsId),
    queryFn: () => fetchWorkspaceOverviewIssues(wsId),
    enabled: !!wsId,
  });
}

export function squadMembersOptions(wsId: string, squadId: string) {
  return queryOptions({
    queryKey: overviewKeys.squadMembers(wsId, squadId),
    queryFn: () => api.listSquadMembers(squadId),
    enabled: !!wsId && !!squadId,
  });
}
