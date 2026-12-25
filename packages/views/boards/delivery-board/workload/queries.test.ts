// @vitest-environment node
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { dashboardWorkloadCodeOptions, dashboardWorkloadRangeOptions } from "./queries";

vi.mock("@multica/core/api", () => ({ api: { getDashboardWorkload: vi.fn(), request: vi.fn() } }));

afterEach(() => {
  vi.resetAllMocks();
});

it("does not export fallback responses or team data from a server ignoring a project filter", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const from = "2026-01-01T00:00:00Z",
    to = "2026-01-04T00:00:00Z";
  const scope = { wsId: "ws", viewerId: "member", timeZone: "UTC", projectId: "x" };
  const option = dashboardWorkloadRangeOptions(scope, from, to);
  const request = vi
    .mocked(api.getDashboardWorkload)
    .mockResolvedValueOnce({ from: "", to: "", days: 0, people: [] })
    .mockResolvedValueOnce({ from, to, days: 3, people: [] })
    .mockResolvedValueOnce({
      from,
      to,
      days: 3,
      people: [],
      projects: [{ name: "Another", project_id: "y", tokens: 12, cost_usd_ticks: 500 }],
    })
    .mockResolvedValueOnce({ from, to, days: 3, people: [], projects: [] });
  for (let i = 0; i < 3; i++) await expect(client.fetchQuery(option)).rejects.toThrow("Invalid workload");
  expect(await client.fetchQuery(option)).toMatchObject({ from, to, projects: [] });
  expect(request).toHaveBeenCalledWith({ from, to, project_id: "x", tz: "UTC" });
  expect(option.queryKey).not.toEqual(
    dashboardWorkloadRangeOptions({ ...scope, viewerId: "other" }, from, to).queryKey,
  );
  client.clear();
});

it("defers repository reads only for the initial board, then pins the server's exact cutoff", async () => {
  const { dashboardWorkloadOptions } = await import("./queries");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scope = { wsId: "ws", viewerId: "member", projectId: null, timeZone: "UTC" };
  const from = "2026-05-11T00:00:00Z";
  const to = "2026-05-17T11:12:13.456Z";
  const roster = vi.mocked(api.getDashboardWorkload)
    .mockResolvedValueOnce({ from, to, days: 7, people: [], code_status: "pending" });
  const code = vi.mocked(api.request).mockResolvedValueOnce({ from, to, code_status: "ok", code: [] });
  const preview = await client.fetchQuery(dashboardWorkloadOptions(scope, 7, "2026-05-17"));
  expect(roster).toHaveBeenCalledWith({ days: 7, tz: "UTC", deferCode: true });
  const figures = await client.fetchQuery(dashboardWorkloadCodeOptions(scope, preview.from, preview.to));
  // The roster is read once: the second request asks for the code figures only.
  expect(roster).toHaveBeenCalledTimes(1);
  const search = new URL(code.mock.calls[0]![0], "https://example.test").searchParams;
  expect(Object.fromEntries(search)).toEqual({ from, to, tz: "UTC", code: "only" });
  expect(figures.code_status).toBe("ok");
  client.clear();
});

it("fails instead of showing zero code when the answer is not for this window", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scope = { wsId: "ws", viewerId: "member", projectId: null, timeZone: "UTC" };
  const option = dashboardWorkloadCodeOptions(scope, "2026-05-11T00:00:00Z", "2026-05-17T00:00:00Z");
  vi.mocked(api.request)
    .mockResolvedValueOnce({ error: "odd" })
    .mockResolvedValueOnce({ from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z", code_status: "ok", code: [] });
  for (let i = 0; i < 2; i++) await expect(client.fetchQuery(option)).rejects.toThrow("Invalid workload code");
  client.clear();
});

it("asks the server for hourly buckets only when the daily range requests them", async () => {
  const { dashboardWorkloadOptions } = await import("./queries");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scope = { wsId: "ws", viewerId: "member", projectId: null, timeZone: "UTC" };
  const request = vi.mocked(api.getDashboardWorkload).mockResolvedValue({
    from: "2026-12-21T00:00:00Z", to: "2026-12-21T06:00:00Z", days: 1, people: [], granularity: "hour",
  });
  const daily = await client.fetchQuery(dashboardWorkloadOptions(scope, 1, "2026-12-21", "hour"));
  expect(request).toHaveBeenLastCalledWith({ days: 1, tz: "UTC", granularity: "hour", deferCode: true });
  expect(daily.granularity).toBe("hour");
  const full = await client.fetchQuery(dashboardWorkloadRangeOptions(scope, "2026-12-21T00:00:00Z", "2026-12-21T06:00:00Z", "hour"));
  expect(request).toHaveBeenLastCalledWith({
    from: "2026-12-21T00:00:00Z", to: "2026-12-21T06:00:00Z", tz: "UTC", granularity: "hour",
  });
  expect(full.granularity).toBe("hour");
  expect(dashboardWorkloadOptions(scope, 1, "2026-12-21", "hour").queryKey)
    .not.toEqual(dashboardWorkloadOptions(scope, 1, "2026-12-21").queryKey);
  client.clear();
});

it("keeps the last code figures only while the cutoff is all that moved", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scope = { wsId: "ws", viewerId: "member", projectId: null, timeZone: "UTC" };
  const from = "2026-05-11T00:00:00Z";
  const to = "2026-05-17T11:12:13Z";
  const later = "2026-05-17T11:13:13Z";
  vi.mocked(api.request)
    .mockResolvedValueOnce({ from, to, code_status: "ok", code: [] })
    .mockReturnValue(new Promise(() => {}));
  const observer = new QueryObserver(client, dashboardWorkloadCodeOptions(scope, from, to));
  const stop = observer.subscribe(() => {});
  await vi.waitFor(() => expect(observer.getCurrentResult().data?.to).toBe(to));

  observer.setOptions(dashboardWorkloadCodeOptions(scope, from, later));
  expect(observer.getCurrentResult()).toMatchObject({ isPlaceholderData: true, data: { to, code_status: "ok" } });

  for (const options of [
    dashboardWorkloadCodeOptions({ ...scope, wsId: "other" }, from, later),
    dashboardWorkloadCodeOptions({ ...scope, viewerId: "other" }, from, later),
    dashboardWorkloadCodeOptions({ ...scope, projectId: "p" }, from, later),
    dashboardWorkloadCodeOptions({ ...scope, timeZone: "Asia/Shanghai" }, from, later),
    dashboardWorkloadCodeOptions(scope, "2026-04-18T00:00:00Z", later),
    dashboardWorkloadCodeOptions(scope, from, later, "hour"),
  ]) {
    observer.setOptions(options);
    expect(observer.getCurrentResult().data).toBeUndefined();
  }
  stop();
  client.clear();
});
