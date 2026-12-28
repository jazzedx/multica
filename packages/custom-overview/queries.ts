import { boardGraphSchema } from "./graph-data";
import { queryOptions } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { shiftCalendarDay } from "@multica/core/calendar";
import type { Issue } from "@multica/core/types";
import { issueKeys, issueTasksOptions } from "@multica/core/issues/queries";

/**
 * Query keys for the custom workspace overview boards. They sit under the
 * upstream `issueKeys.all(wsId)` / `workspaceKeys` prefixes, so the realtime
 * events that refresh those whole prefixes refresh these caches too: issue
 * status, parent, stage and blocker changes, deletes, label and squad events,
 * and a websocket reconnect. Other issue edits (assignee, title, priority,
 * project) and most new issues only patch upstream list keys; the overview
 * picks them up through a short stale time and window-focus refetch.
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
    staleTime: 30_000,
    refetchOnWindowFocus: true,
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
  // Under issueKeys.usage so task usage events refresh it.
  issueUsage: (issueId: string) => [...issueKeys.usage(issueId), "overview"] as const,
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

/** Every project's usage and run time in one request, plus an unnamed rest. */
export function dashboardUsageByProjectOptions(wsId: string, days: number, day: UsageDay) {
  const tz = day.calendar.timeZone;
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "usage-by-project", days, null, tz, day.today),
    queryFn: () => api.getDashboardUsageByProject({ days, tz }),
    enabled: !!wsId,
  });
}

export function dashboardUsageByPersonOptions(wsId: string, days: number, projectId: string | null, day: UsageDay) {
  const tz = day.calendar.timeZone;
  return queryOptions({
    queryKey: usageKeys.dashboard(wsId, "usage-by-person", days, projectId, tz, day.today),
    queryFn: () => api.getDashboardUsageByPerson({ days, project_id: projectId ?? undefined, tz }),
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

export function issueUsageOptions(issueId: string) {
  return queryOptions({
    queryKey: usageKeys.issueUsage(issueId),
    queryFn: () => api.getIssueUsage(issueId),
    enabled: !!issueId,
  });
}

/**
 * A task's run history. This is the issue page's own history query, so task
 * events refresh a live run here and both views share one cache.
 */
export function issueRunsOptions(issueId: string) {
  return issueTasksOptions(issueId, false, "history");
}

/**
 * On-demand run details for the stage drill-down. Both endpoints already
 * carry their own workspace-scoped query keys upstream; reusing them keeps
 * the stage view on the same cache as the transcript and receipt dialogs.
 * The messages hook also subscribes to a live run, since the server sends a
 * run's frames only to clients subscribed to it.
 */
export { useTaskMessages as useStageMessages } from "@multica/core/chat/queries";
export { taskContextReceiptOptions as stageReceiptOptions } from "@multica/core/agents/queries";

/**
 * The part of a board URL that selects the graph: its scope parameters. The
 * board slug only chose emptiness rules, which the client now applies, so
 * the three collaboration boards share one cached graph per scope.
 */
export function graphScopeKey(src: string): string {
  const query = src.indexOf("?");
  const params = new URLSearchParams(query < 0 ? "" : src.slice(query + 1));
  params.delete("format");
  params.sort();
  return params.toString();
}

// The graph is private to the current viewer. Keep credentials out of
// request URLs and query keys. Collecting it is expensive, so switching
// between boards or back to the page reuses it for a minute; the board's
// refresh button still refetches on demand.
export function graphOptions(wsId: string, viewer: string, src: string) {
  return queryOptions({
    queryKey: ["workspaces", wsId, "overview-graph", viewer, graphScopeKey(src)],
    enabled: !!wsId && !!viewer,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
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
