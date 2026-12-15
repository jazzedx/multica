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

/**
 * Token usage board. Every query stays under the workspace/issue prefixes
 * above so upstream websocket invalidations refresh them too.
 *
 * Dashboard rollups are workspace-scoped through the ambient
 * `X-Workspace-Slug` header; `wsId` is part of the key so switching workspaces
 * never reuses another workspace's numbers.
 */
const usageKeys = {
  dashboard: (wsId: string, part: string, days: number, projectId: string | null, tz: string) =>
    ["dashboard", wsId, part, days, projectId, tz] as const,
  projects: (wsId: string) => ["workspaces", wsId, "projects", "overview-usage"] as const,
  issueUsage: (issueId: string) => ["issues", issueId, "usage", "overview"] as const,
  issueRuns: (issueId: string) => ["issues", issueId, "task-runs", "overview"] as const,
};

/** The viewer's calendar, used for the dashboard's day-boundary cut. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function dashboardUsageDailyOptions(wsId: string, days: number, projectId: string | null) {
  const tz = viewerTimeZone();
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "usage-daily", days, projectId, tz),
    queryFn: () => api.getDashboardUsageDaily({ days, project_id: projectId ?? undefined, tz }),
    enabled: !!wsId,
  });
}

export function dashboardUsageByAgentOptions(wsId: string, days: number, projectId: string | null) {
  const tz = viewerTimeZone();
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "usage-by-agent", days, projectId, tz),
    queryFn: () => api.getDashboardUsageByAgent({ days, project_id: projectId ?? undefined, tz }),
    enabled: !!wsId,
  });
}

export function dashboardRunTimeOptions(wsId: string, days: number, projectId: string | null) {
  const tz = viewerTimeZone();
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "agent-runtime", days, projectId, tz),
    queryFn: () => api.getDashboardAgentRunTime({ days, project_id: projectId ?? undefined, tz }),
    enabled: !!wsId,
  });
}

export function usageProjectListOptions(wsId: string) {
  return queryOptions({
    queryKey: usageKeys.projects(wsId),
    queryFn: async () => (await api.listProjects()).projects,
    enabled: !!wsId,
  });
}

const workloadKeys = {
  roster: (wsId: string, days: number, tz: string) =>
    ["dashboard", wsId, "workload", "days", days, tz] as const,
  range: (wsId: string, from: string, to: string) =>
    ["dashboard", wsId, "workload", from, to] as const,
};

/** Roster for an exact-N-day window ending today, in the viewer's zone. */
export function dashboardWorkloadOptions(wsId: string, days: number) {
  const tz = viewerTimeZone();
  return queryOptions({
    queryKey: workloadKeys.roster(wsId, days, tz),
    queryFn: () => api.getDashboardWorkload({ days, tz }),
    enabled: !!wsId,
  });
}

/**
 * Roster for a custom range — the weekly report's window. Both bounds are
 * sent as RFC3339 instants; the response echoes what the server applied.
 */
export function dashboardWorkloadRangeOptions(wsId: string, from: string, to: string) {
  return queryOptions({
    queryKey: workloadKeys.range(wsId, from, to),
    queryFn: () => api.getDashboardWorkload({ from, to, tz: viewerTimeZone() }),
    enabled: !!wsId && !!from && !!to,
  });
}export function issueUsageOptions(issueId: string) {
  return queryOptions({
    queryKey: usageKeys.issueUsage(issueId),
    queryFn: () => api.getIssueUsage(issueId),
    enabled: !!issueId,
  });
}

export function issueRunsOptions(issueId: string) {
  return queryOptions({
    queryKey: usageKeys.issueRuns(issueId),
    queryFn: () => api.listTasksByIssue(issueId),
    enabled: !!issueId,
  });
}

/**
 * On-demand run details for the stage drill-down. Both endpoints already
 * carry their own workspace-scoped query keys upstream; reusing them keeps
 * the stage view on the same cache as the transcript and receipt dialogs.
 */
export { taskMessagesOptions as stageMessagesOptions } from "@multica/core/chat/queries";
export { taskContextReceiptOptions as stageReceiptOptions } from "@multica/core/agents/queries";
