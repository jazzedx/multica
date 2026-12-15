// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { activityWindowOptions } from "./queries";

vi.mock("../api", () => ({ api: { request: vi.fn() } }));
const request = vi.mocked(api.request);
const options = () => activityWindowOptions("ws", "repo", { since: "a", until: "b" }, "UTC", { includeOpen: true });

function activities(page: number, numbers: number[], more: boolean) {
  return {
    summary: { merges: 25, commits: 52 },
    page,
    per_page: 20,
    has_more: true,
    has_more_merges: more,
    merges: numbers.map((number) => ({
      number, title: "A", author: "B", attribution: "agent", merged_at: "2026-01-02T00:00:00Z",
    })),
  };
}
const first = activities(1, Array.from({ length: 20 }, (_, i) => i + 1), true);
beforeEach(() => request.mockReset());

it("keeps the summary from page one and assembles a single merge window", async () => {
  request.mockResolvedValueOnce(first).mockResolvedValueOnce(activities(2, [21,22,23,24,25], false));
  const client = new QueryClient();
  const data = await client.fetchQuery(options());
  expect(data.merges).toHaveLength(25);
  expect(data.summary.commits).toBe(52);
  expect(data.partial).toBe(false);
  expect(data.has_more_merges).toBe(false);
  await client.fetchQuery(options());
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0]?.[0]).toContain("include_open=true");
  expect(request.mock.calls[1]?.[0]).toContain("page=2");
  expect(request.mock.calls[1]?.[0]).not.toContain("include_open");
});

it("stops if the provider repeats a page and labels an incomplete sample", async () => {
  request.mockResolvedValueOnce(first).mockResolvedValueOnce({ ...first, page: 2 });
  const data = await new QueryClient().fetchQuery(options());
  expect(data.merges).toHaveLength(20);
  expect(data.partial).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
});
