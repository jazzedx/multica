// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { setApiInstance } from "../api";
import type { ApiClient } from "../api/client";
import { invalidateProjectProgress } from "../issues/ws-updaters";
import { flushCoalescedRefresh } from "../realtime/coalesced-refresh";
import {
  deliveryGroupRisksOptions,
  deliveryKeys,
  deliveryIssueKeys,
  deliveryRisksOptions,
  noProjectDeliveryProgressOptions,
  projectDeliveryIssuesOptions,
} from "./queries";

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
    expect.objectContaining({ offset: 0, limit: 50, sort_by: "project_order", sort_direction: "asc" }),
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

it("refreshes task details with progress in one batch, without touching a different workspace", async () => {
  const client = new QueryClient();
  const keys = [
    deliveryKeys.list("one"),
    deliveryIssueKeys.byProject("one", "prj"),
    deliveryIssueKeys.byProject("other", "prj"),
  ];
  keys.forEach((key) => client.setQueryData(key, []));
  invalidateProjectProgress(client, "one");
  const stale = () => keys.map((key) => client.getQueryState(key)?.isInvalidated);
  // Every tab hears a label event: marked for the coalesced refresh, not refetched with it.
  expect(stale()).toEqual([false, false, false]);
  await flushCoalescedRefresh(client, "one");
  expect(stale()).toEqual([true, true, false]);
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

it("counts the no-project group into the same progress shape as a project", async () => {
  const totals: Record<string, number> = { all: 112, done: 28, started: 9, closed: 8 };
  const listIssues = vi.fn(async ({ status_categories }: { status_categories?: string[] }) => {
    const key = status_categories?.[0] ?? "all";
    return { total: totals[key], issues: [] };
  });
  setApiInstance({ listIssues } as unknown as ApiClient);
  const client = new QueryClient();
  const data = await client.fetchQuery(noProjectDeliveryProgressOptions("ws"));
  expect(listIssues).toHaveBeenCalledTimes(4);
  for (const call of listIssues.mock.calls) {
    expect(call[0]).toEqual(expect.objectContaining({ workspace_id: "ws", include_no_project: true, limit: 1 }));
  }
  expect(listIssues.mock.calls.map(([arg]) => arg.status_categories)).toEqual([
    undefined,
    ["done"],
    ["started"],
    ["closed"],
  ]);
  // Cancelled (closed) tasks leave the scope, like a project's progress.
  expect(data.total).toBe(112);
  expect(data.progress).toEqual({
    unit: "issues",
    scope: 104,
    completed: 28,
    started: 9,
    unstarted: 67,
    cancelled: 8,
    percent: 26,
  });
  client.clear();
});

it("keeps the no-project progress at zero when every task is cancelled", async () => {
  const listIssues = vi.fn(async ({ status_categories }: { status_categories?: string[] }) => ({
    total: status_categories && status_categories[0] !== "closed" ? 0 : 7,
    issues: [],
  }));
  setApiInstance({ listIssues } as unknown as ApiClient);
  const client = new QueryClient();
  const data = await client.fetchQuery(noProjectDeliveryProgressOptions("ws"));
  expect(data.total).toBe(7);
  expect(data.progress.scope).toBe(0);
  expect(data.progress.cancelled).toBe(7);
  expect(data.progress.percent).toBe(0);
  client.clear();
});

it("reads one project's risks, or the tasks without a project, under the risk key", async () => {
  const empty = { items: [], total: 0, truncated: false, today: "2026-12-18", due_soon_days: 3 };
  const listDeliveryRisks = vi.fn(async () => empty);
  setApiInstance({ listDeliveryRisks } as unknown as ApiClient);
  const client = new QueryClient();
  await client.fetchQuery(deliveryGroupRisksOptions("ws", "2026-12-18", "p-1", "UTC"));
  await client.fetchQuery(deliveryGroupRisksOptions("ws", "2026-12-18", null, "UTC"));
  expect(listDeliveryRisks).toHaveBeenNthCalledWith(1, "ws", {
    today: "2026-12-18", due_soon_days: 3, tz: "UTC", project_id: "p-1",
  });
  expect(listDeliveryRisks).toHaveBeenNthCalledWith(2, "ws", {
    today: "2026-12-18", due_soon_days: 3, tz: "UTC", no_project: true,
  });
  // The board labels the due-soon badge as a three-day window.
  await client.fetchQuery(deliveryRisksOptions("ws", "2026-12-18", "UTC"));
  expect(listDeliveryRisks).toHaveBeenLastCalledWith("ws", { today: "2026-12-18", due_soon_days: 3, tz: "UTC" });
  // The board's refresh refetches the delivery prefix, so a group list stays
  // in step with the counts it completes.
  const key = deliveryGroupRisksOptions("ws", "2026-12-18", "p-1").queryKey;
  expect(key.slice(0, deliveryKeys.all("ws").length)).toEqual([...deliveryKeys.all("ws")]);
  client.clear();
});
