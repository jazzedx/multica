// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { dashboardWorkloadRangeOptions } from "./queries";

vi.mock("@multica/core/api", () => ({ api: { getDashboardWorkload: vi.fn() } }));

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
  const data = { from, to, days: 7, people: [] };
  const request = vi.mocked(api.getDashboardWorkload)
    .mockResolvedValueOnce({ ...data, code_status: "pending" })
    .mockResolvedValueOnce({ ...data, code_status: "ok" });
  const preview = await client.fetchQuery(dashboardWorkloadOptions(scope, 7, "2026-05-17"));
  expect(request).toHaveBeenCalledWith({ days: 7, tz: "UTC", deferCode: true });
  const full = await client.fetchQuery(dashboardWorkloadRangeOptions(scope, preview.from, preview.to));
  expect(request).toHaveBeenLastCalledWith({ from, to, tz: "UTC" });
  expect(full.code_status).toBe("ok");
  client.clear();
});
