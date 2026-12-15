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

export interface WorkloadScope {
  wsId: string;
  viewerId: string;
  timeZone: string;
  projectId: string | null;
}

async function getWorkload(scope: WorkloadScope, window: { days: number } | { from: string; to: string }) {
  const data = await api.getDashboardWorkload({
    ...window, project_id: scope.projectId ?? undefined, tz: scope.timeZone,
  });
  // Reject a malformed fallback or an older server ignoring the project
  // filter. A workspace-wide figure must never be labelled as project usage.
  if (!(Date.parse(data.to) > Date.parse(data.from)) ||
      (scope.projectId && (!data.projects || data.projects.some((p) => p.project_id !== scope.projectId)))) {
    throw new Error("Invalid workload response");
  }
  return data;
}

function workloadKey({ wsId, viewerId, projectId, timeZone }: WorkloadScope) {
  return ["dashboard", wsId, "workload", viewerId, projectId, timeZone] as const;
}

export function dashboardWorkloadOptions(scope: WorkloadScope, days: number, today: string) {
  return queryOptions({
    queryKey: [...workloadKey(scope), "days", days, today],
    queryFn: () => getWorkload(scope, { days }),
    enabled: !!scope.wsId && !!scope.viewerId,
  });
}

export function dashboardWorkloadRangeOptions(scope: WorkloadScope, from: string, to: string) {
  return queryOptions({
    queryKey: [...workloadKey(scope), "range", from, to],
    queryFn: () => getWorkload(scope, { from, to }),
    enabled: !!scope.wsId && !!scope.viewerId && !!from && !!to,
    retry: false,
    refetchOnMount: "always",
  });
}

export function issueUsageOptions(issueId: string) {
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
