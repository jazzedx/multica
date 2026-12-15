// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type { Issue } from "../types";
import { DELIVERY_DRILLDOWN_PAGE_SIZE, projectDeliveryIssuesOptions } from "./queries";

vi.mock("../api", () => ({ api: { listIssues: vi.fn() } }));

const clients: QueryClient[] = [];
function client() {
  const result = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(result);
  return result;
}
function issue(n: number): Issue {
  return {
    id: `issue-${n}`,
    identifier: `MUL-${n}`,
    updated_at: "2026-12-01T00:00:00Z",
  } as Issue;
}
function page(count: number, total: number, from = 0) {
  return {
    issues: Array.from({ length: count }, (_, i) => issue(from + i)),
    total,
  };
}

afterEach(() => {
  clients.splice(0).forEach((queryClient) => queryClient.clear());
  vi.resetAllMocks();
});

describe("delivery drill-down paging", () => {
  it("asks for one page of the project's tasks, newest activity first", async () => {
    const fetchPage = vi.mocked(api.listIssues);
    fetchPage.mockResolvedValue(page(2, 2) as never);

    await client().fetchInfiniteQuery(projectDeliveryIssuesOptions("ws-1", "project-1"));

    expect(fetchPage).toHaveBeenCalledWith({
      project_id: "project-1",
      limit: DELIVERY_DRILLDOWN_PAGE_SIZE,
      offset: 0,
      sort_by: "updated_at",
      sort_direction: "desc",
    });
  });

  it("keeps the server's total so the drill-down can show it", async () => {
    vi.mocked(api.listIssues).mockResolvedValue(page(DELIVERY_DRILLDOWN_PAGE_SIZE, 137) as never);

    const data = await client().fetchInfiniteQuery(
      projectDeliveryIssuesOptions("ws-1", "project-1"),
    );

    expect(data.pages[0]?.total).toBe(137);
    expect(data.pages[0]?.issues).toHaveLength(DELIVERY_DRILLDOWN_PAGE_SIZE);
  });

  it("walks by rows loaded rather than by page index, and stops at the total", async () => {
    const options = projectDeliveryIssuesOptions("ws-1", "project-1");
    const nextPageParam = options.getNextPageParam;

    // 137 tasks: three pages of 50, then a final page of 37.
    expect(nextPageParam(page(50, 137), [page(50, 137)], 0, [])).toBe(50);
    expect(nextPageParam(page(50, 137, 50), [page(50, 137), page(50, 137, 50)], 0, [])).toBe(100);
    expect(
      nextPageParam(
        page(37, 137, 100),
        [page(50, 137), page(50, 137, 50), page(37, 137, 100)],
        0,
        [],
      ),
    ).toBeUndefined();
  });

  it("stops on a short page the server trimmed, instead of skipping rows", async () => {
    const options = projectDeliveryIssuesOptions("ws-1", "project-1");

    // The count dropped between requests: one page is all there is.
    expect(options.getNextPageParam(page(3, 53), [page(3, 53)], 0, [])).toBe(3);
  });

  it("ends the walk on an empty page rather than looping", async () => {
    const options = projectDeliveryIssuesOptions("ws-1", "project-1");

    expect(options.getNextPageParam(page(0, 137), [page(50, 137), page(0, 137)], 0, [])).toBeUndefined();
  });

  it("starts at the first row", () => {
    expect(projectDeliveryIssuesOptions("ws-1", "project-1").initialPageParam).toBe(0);
  });
});
