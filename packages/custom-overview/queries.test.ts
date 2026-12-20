// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { issueKeys } from "@multica/core/issues/queries";
import type { DashboardUsageDaily, Issue } from "@multica/core/types";
import {
  USAGE_PAGE_SIZE,
  dashboardUsageByProjectOptions,
  dashboardUsageDailyOptions,
  fetchWorkspaceOverviewIssues,
  graphOptions,
  issueRunsOptions,
  issueUsageOptions,
  workspaceOverviewIssuesOptions,
  usageProjectIssuesOptions,
} from "./queries";

vi.mock("@multica/core/api", () => ({
  api: { getDashboardUsageDaily: vi.fn(), getDashboardUsageByProject: vi.fn(), listIssues: vi.fn() },
}));

const issue = (id: number) => ({ id: String(id) }) as Issue;
afterEach(() => {
  vi.resetAllMocks();
});

describe("overview data boundaries", () => {
  it("deduplicates moving page boundaries, stops on no progress and signals incomplete results", async () => {
    vi.mocked(api.listIssues)
      .mockResolvedValueOnce({ issues: [issue(1), issue(2)], total: 6 })
      .mockResolvedValueOnce({ issues: [issue(2), issue(3)], total: 6 })
      .mockResolvedValueOnce({ issues: [issue(3)], total: 6 });
    const result = await fetchWorkspaceOverviewIssues("ws", new AbortController().signal);
    expect(result).toMatchObject({ issues: [issue(1), issue(2), issue(3)], total: 6, partial: true });
    expect(vi.mocked(api.listIssues).mock.calls.map(([params]) => params?.offset)).toEqual([0, 2, 4]);
  });

  it("makes the 10000 issue cap explicit and accepts an exact last page", async () => {
    const request = vi.mocked(api.listIssues).mockImplementation(async (params) => ({
      issues: Array.from({ length: 100 }, (_, index) => issue((params?.offset ?? 0) + index)),
      total: 10001,
    }));
    const result = await fetchWorkspaceOverviewIssues("large", new AbortController().signal);
    expect(result.issues).toHaveLength(10000);
    expect(request).toHaveBeenCalledTimes(100);
    expect(result.partial).toBe(true);
    request.mockResolvedValueOnce({ total: 1, issues: [issue(4)] });
    expect(await fetchWorkspaceOverviewIssues("small", new AbortController().signal)).toMatchObject({
      partial: false,
    });
  });

  it("stops requesting pages after navigation", async () => {
    const controller = new AbortController();
    vi.mocked(api.listIssues).mockImplementation(async () => {
      controller.abort();
      return { issues: [issue(1)], total: 5000 };
    });
    await expect(fetchWorkspaceOverviewIssues("ws", controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(api.listIssues).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["2026-03-10", "2026-03-04", "2026-03-03", "2026-03-11"],
    ["2026-11-03", "2026-10-28", "2026-10-27", "2026-11-04"],
    ["2024-03-02", "2024-02-25", "2024-02-24", "2024-03-03"],
  ])("matches the seven-day rollups through %s without an extra day", async (today, start, before, after) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rows = [before, start, today, after].map((date) => ({ date }) as DashboardUsageDaily);
    vi.mocked(api.getDashboardUsageDaily).mockResolvedValueOnce(rows);
    const calendar = { timeZone: "America/Los_Angeles" };
    const result = await client.fetchQuery(
      dashboardUsageDailyOptions("ws", 7, "project", { calendar, today }),
    );
    expect(result.map((row) => row.date)).toEqual([start, today]);
    expect(api.getDashboardUsageDaily).toHaveBeenCalledWith({
      days: 7,
      project_id: "project",
      tz: calendar.timeZone,
    });
    client.clear();
  });

  it("requests only the visible project page and switches dates in the configured zone", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(api.listIssues).mockResolvedValueOnce({ issues: [issue(101)], total: 101 });
    await client.fetchQuery(usageProjectIssuesOptions("ws", "project", 5));
    expect(api.listIssues).toHaveBeenCalledWith({
      workspace_id: "ws",
      project_id: "project",
      limit: USAGE_PAGE_SIZE,
      offset: 5 * USAGE_PAGE_SIZE,
    });
    expect(usageProjectIssuesOptions("ws", null, 0).enabled).toBe(false);
    const key = (today: string) =>
      dashboardUsageDailyOptions("ws", 30, null, { calendar: { timeZone: "Asia/Shanghai" }, today }).queryKey;
    expect(key("2026-02-15")).not.toEqual(key("2026-02-16"));
    client.clear();
  });
});

describe("overview cache freshness", () => {
  const startsWith = (key: readonly unknown[], prefix: readonly unknown[]) =>
    prefix.every((part, index) => key[index] === part);

  it("keeps a task's runs and usage under the keys task events invalidate", () => {
    expect(startsWith(issueRunsOptions("i1").queryKey, issueKeys.tasks("i1"))).toBe(true);
    expect(startsWith(issueUsageOptions("i1").queryKey, issueKeys.usage("i1"))).toBe(true);
  });

  it("refreshes the overview issues on focus once they are a little old", () => {
    const options = workspaceOverviewIssuesOptions("ws");
    expect(startsWith(options.queryKey, issueKeys.all("ws"))).toBe(true);
    expect(options.staleTime).toBe(30_000);
    expect(options.refetchOnWindowFocus).toBe(true);
  });
});

describe("collaboration graph cache", () => {
  it("shares one cached graph per scope across the three boards", () => {
    const keys = ["agent-relations", "squad-roundtable", "task-river"].map(
      (board) => graphOptions("ws", "viewer", `/boards/${board}?ws=ws`).queryKey,
    );
    expect(new Set(keys.map((key) => JSON.stringify(key))).size).toBe(1);
    expect(graphOptions("ws", "viewer", "/boards/task-river?scope=global").queryKey)
      .not.toEqual(keys[0]);
    const options = graphOptions("ws", "viewer", "/boards/task-river?ws=ws");
    expect(options.staleTime).toBe(60_000);
    expect(options.gcTime).toBeGreaterThan(0);
  });
});

describe("usage by project", () => {
  it("asks for every project in one request for the chosen window", async () => {
    vi.mocked(api.getDashboardUsageByProject).mockResolvedValue([]);
    const day = { calendar: { timeZone: "Asia/Shanghai" }, today: "2026-12-20" };
    const client = new QueryClient();
    await client.fetchQuery(dashboardUsageByProjectOptions("ws", 7, day));
    expect(api.getDashboardUsageByProject).toHaveBeenCalledTimes(1);
    expect(api.getDashboardUsageByProject).toHaveBeenCalledWith({ days: 7, tz: "Asia/Shanghai" });
  });
});
