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
