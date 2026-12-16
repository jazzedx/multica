import { boardGraphSchema } from "./graph-data";
import { queryOptions } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { shiftCalendarDay } from "@multica/core/calendar";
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

// Retain the upper bound for the legacy graph, but never label a partial
// result as complete. Stop paging if the user navigates away mid-request.
export async function fetchWorkspaceOverviewIssues(wsId: string, signal: AbortSignal) {
  const issues = new Map<string, Issue>();
  let total = 0;
  for (let offset = 0; offset < WORKSPACE_OVERVIEW_MAX_ISSUES;) {
    signal.throwIfAborted();
    const limit = Math.min(WORKSPACE_OVERVIEW_PAGE_SIZE, WORKSPACE_OVERVIEW_MAX_ISSUES - offset);
    const page = await api.listIssues({ workspace_id: wsId, limit, offset });
    signal.throwIfAborted();
    total = Math.max(total, page.total);
    const before = issues.size;
    for (const issue of page.issues.slice(0, limit)) issues.set(issue.id, issue);
    offset += page.issues.length;
    if (offset >= total || issues.size === before) break;
  }
  return { issues: Array.from(issues.values()), total, partial: issues.size < total };
}

export function workspaceOverviewIssuesOptions(wsId: string) {
  return queryOptions({
    queryKey: overviewKeys.issues(wsId),
    queryFn: ({ signal }) => fetchWorkspaceOverviewIssues(wsId, signal),
    enabled: !!wsId,
  });
}

export const USAGE_PAGE_SIZE = 20;

export function usageProjectIssuesOptions(wsId: string, projectId: string | null, pageIndex: number) {
  return queryOptions({
    queryKey: [...overviewKeys.issues(wsId), "project", projectId, pageIndex],
    queryFn: () => api.listIssues({
      workspace_id: wsId, project_id: projectId ?? undefined,
      limit: USAGE_PAGE_SIZE, offset: pageIndex * USAGE_PAGE_SIZE,
    }),
    enabled: !!wsId && !!projectId,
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
  dashboard: (wsId: string, part: string, days: number, projectId: string | null, tz: string, today: string) =>
    ["dashboard", wsId, part, days, projectId, tz, today] as const,
  projects: (wsId: string) => ["workspaces", wsId, "projects", "overview-usage"] as const,
  issueUsage: (issueId: string) => ["issues", issueId, "usage", "overview"] as const,
  issueRuns: (issueId: string) => ["issues", issueId, "task-runs", "overview"] as const,
};

type UsageDay = { calendar: { timeZone: string }; today: string };

export function dashboardUsageDailyOptions(wsId: string, days: number, projectId: string | null, day: UsageDay) {
  const tz = day.calendar.timeZone;
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "usage-daily", days, projectId, tz, day.today),
    queryFn: async () => {
      // The daily series intentionally has one extra day of headroom. Use
      // the same N calendar days as the agent and run-time breakdowns.
      const start = shiftCalendarDay(day.today, 1 - days);
      const rows = await api.getDashboardUsageDaily({ days, project_id: projectId ?? undefined, tz });
      return rows.filter((row) => row.date >= start && row.date <= day.today);
    },
    enabled: !!wsId,
  });
}

export function dashboardUsageByAgentOptions(wsId: string, days: number, projectId: string | null, day: UsageDay) {
  const tz = day.calendar.timeZone;
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "usage-by-agent", days, projectId, tz, day.today),
    queryFn: () => api.getDashboardUsageByAgent({ days, project_id: projectId ?? undefined, tz }),
    enabled: !!wsId,
  });
}

export function usageRunTimeDailyOptions(wsId: string, days: number, projectId: string | null, day: UsageDay) {
  const tz = day.calendar.timeZone;
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "runtime-daily", days, projectId, tz, day.today),
    queryFn: () => api.getDashboardRunTimeDaily({ days, project_id: projectId ?? undefined, tz }),
    enabled: !!wsId,
  });
}

export function dashboardRunTimeOptions(wsId: string, days: number, projectId: string | null, day: UsageDay) {
  const tz = day.calendar.timeZone;
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "agent-runtime", days, projectId, tz, day.today),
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

// Both representations are private to the current viewer. Keep credentials out of
// frame URLs, query keys and rendered documents.
export function graphOptions(wsId: string, viewer: string, src: string) {
  return queryOptions({
    queryKey: ["workspaces", wsId, "overview-graph", viewer, src],
    enabled: !!wsId && !!viewer,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const response = await fetchView(src + "&format=graph", signal);
      const partial = Number(response.headers.get("x-board-warnings")) > 0;
      if (response.status === 204) return { graph: null, partial };
      if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
        throw new Error("Board graph unavailable");
      }
      return { graph: boardGraphSchema.parse(await response.json()), partial };
    },
  });
}

async function fetchView(src: string, signal: AbortSignal) {
  const token = api.getToken();
  return fetch(src, {
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: token ? { Authorization: "Bearer " + token } : {},
    signal,
  });
}

export function artifactOptions(wsId: string, viewer: string, src: string) {
  return queryOptions({
    queryKey: ["workspaces", wsId, "overview-artifact", viewer, src],
    enabled: !!wsId && !!viewer,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const response = await fetchView(src, signal);
      const partial = Number(response.headers.get("x-board-warnings")) > 0;
      if (response.status === 204) return { html: "", partial };
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) {
        throw new Error("Board document unavailable");
      }
      const html = await response.text();
      if (!html.includes('<script id="snapshot" type="application/json">')) {
        throw new Error("Missing board data");
      }
      return { html, partial };
    },
  });
}
