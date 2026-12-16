// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { setApiInstance } from "../api";
import type { ApiClient } from "../api/client";
import { invalidateProjectProgress } from "../issues/ws-updaters";
import { deliveryKeys, deliveryIssueKeys, projectDeliveryIssuesOptions } from "./queries";

it("fetches the last five of 55 project tasks, scoped to the same workspace", async () => {
  const listIssues = vi.fn(async ({ offset = 0, limit }) => ({
    total: 55,
    issues: Array.from({ length: Math.min(limit, 55 - offset) }, (_, i) => ({ id: String(offset + i) })),
  }));
  setApiInstance({ listIssues } as unknown as ApiClient);
  const client = new QueryClient();
  const data = await client.fetchInfiniteQuery({
    ...projectDeliveryIssuesOptions("ws", "project"),
    pages: 3,
  });
  expect(listIssues).toHaveBeenCalledTimes(2);
  expect(data.pages[0]?.total).toBe(55);
  expect(listIssues).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ offset: 0, limit: 50, sort_by: "updated_at", sort_direction: "desc" }),
  );
  expect(listIssues).toHaveBeenLastCalledWith(
    expect.objectContaining({
      offset: 50,
      limit: 50,
      workspace_id: "ws",
      project_id: "project",
    }),
  );
  expect(data.pages.flatMap((page) => page.issues).at(-1)?.id).toBe("54");
  client.clear();
});

it("invalidates task details with progress without touching a different workspace", () => {
  const client = new QueryClient();
  const keys = [
    deliveryKeys.list("one"),
    deliveryIssueKeys.byProject("one", "prj"),
    deliveryIssueKeys.byProject("other", "prj"),
  ];
  keys.forEach((key) => client.setQueryData(key, []));
  invalidateProjectProgress(client, "one");
  expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, false]);
  client.clear();
});

it("continues after a short page and stops on an empty one with a stale total", async () => {
  const listIssues = vi.fn()
    .mockResolvedValueOnce({ issues: [{ id: "a" }, { id: "b" }], total: 137 })
    .mockResolvedValueOnce({ issues: [], total: 137 });
  setApiInstance({ listIssues } as unknown as ApiClient);
  const client = new QueryClient();
  const data = await client.fetchInfiniteQuery({
    ...projectDeliveryIssuesOptions("ws", "project", "  milestone  "),
    pages: 4,
  });
  expect(data.pageParams).toEqual([0, 2]);
  expect(listIssues).toHaveBeenLastCalledWith(
    expect.objectContaining({ offset: 2, q: "milestone", project_id: "project", workspace_id: "ws" }),
  );
  client.clear();
});
