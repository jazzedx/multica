// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setApiInstance } from "../api";
import { ApiClient } from "../api/client";
import { workbenchOptions, type WorkbenchFilter } from "./index";

afterEach(() => vi.unstubAllGlobals());
const filter: WorkbenchFilter = {
  scope: "waiting",
  owner: "member",
  projectId: "p",
  search: "  %&报表 ",
  limit: 25,
  offset: 25,
};
const stamp = "2026-12-14T10:00:00Z";
const payload = {
  generated_at: stamp,
  counts: { all: 32, mine: 1, review: 0, stale: 1, waiting: 26, unassigned: 0 },
  total: 26,
  items: [
    { id: "issue", identifier: "BOAR-2", last_active: stamp, assignee_type: "future", reason: "other" },
  ],
};
function load(body: unknown) {
  const fetch = vi.fn().mockResolvedValue(Response.json(body));
  vi.stubGlobal("fetch", fetch);
  setApiInstance(new ApiClient("https://api.example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return { request: client.fetchQuery(workbenchOptions("ws", "alice", filter)), fetch };
}

describe("personal workbench", () => {
  it("partitions by workspace, viewer, scope, and page and encodes literal search", async () => {
    const key = workbenchOptions("ws", "alice", filter).queryKey;
    expect(key).not.toEqual(workbenchOptions("ws", "bob", filter).queryKey);
    expect(key).not.toEqual(workbenchOptions("other", "alice", filter).queryKey);
    expect(key).not.toEqual(workbenchOptions("ws", "alice", { ...filter, offset: 0 }).queryKey);
    expect(workbenchOptions("ws", "", filter).enabled).toBe(false);
    const { request, fetch } = load(payload);
    expect((await request).items[0]).toMatchObject({
      reason: "none",
      assignee_type: null,
      project_id: null,
      review: false,
      mentioned: false,
    });
    const url = new URL(fetch.mock.calls[0]![0]);
    expect(url.pathname).toBe("/api/workspaces/ws/workbench");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      scope: "waiting",
      owner: "member",
      limit: "25",
      offset: "25",
      project_id: "p",
      q: "%&报表",
    });
  });
  it("keeps the previous rows across a filter change, but never across viewer or workspace", () => {
    const placeholder = workbenchOptions("ws", "alice", filter).placeholderData as (
      previous: unknown,
      previousQuery: { queryKey: readonly unknown[] } | undefined,
    ) => unknown;
    const previous = { cached: true };
    const other: WorkbenchFilter = { ...filter, scope: "all", owner: "all", offset: 0 };

    expect(placeholder(previous, { queryKey: workbenchOptions("ws", "alice", other).queryKey })).toBe(previous);
    expect(placeholder(previous, { queryKey: workbenchOptions("ws", "bob", other).queryKey })).toBeUndefined();
    expect(placeholder(previous, { queryKey: workbenchOptions("other", "alice", other).queryKey })).toBeUndefined();
    expect(placeholder(undefined, undefined)).toBeUndefined();
  });
  it("keys dates separately and leaves unknown alerts unknown", async () => {
    const day = (today: string) =>
      workbenchOptions("ws", "alice", { ...filter, scope: "risk", today }).queryKey;
    expect(day("2026-12-14")).not.toEqual(day("2026-12-15"));
    expect((await load(payload).request).counts.risk).toBeUndefined();
    const counts = { ...payload.counts, risk: 1, overdue: 1, due_soon: 0, trouble: 1 };
    const data = await load({
      ...payload,
      counts,
      items: [{ ...payload.items[0], overdue: true, trouble: true }],
    }).request;
    expect(data.counts).toEqual(counts);
    expect(data.items[0]).toMatchObject({ overdue: true, due_soon: false, trouble: true });
  });
  it.each([
    { ...payload, counts: { ...payload.counts, risk: -1 } },
    null,
    {},
    { ...payload, counts: {} },
    { ...payload, total: -1 },
    { ...payload, items: [null] },
    { ...payload, generated_at: "not a time" },
  ])("fails closed on malformed data %#", async (body) => {
    await expect(load(body).request).rejects.toThrow("Invalid workbench response");
  });
});
