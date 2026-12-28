// @vitest-environment node
import { expect, it, vi } from "vitest";
import { setApiInstance } from "../api";
import type { ApiClient } from "../api/client";
import type { DashboardWorkload } from "../types";
import { getDashboardWorkloadCode, mergeWorkloadCode, parseWorkloadCode } from "./workload-code";

const window = { from: "2026-05-11T00:00:00Z", to: "2026-05-17T11:12:13Z" };
const ada = { user_id: "ada", commits: 4, code_merges: 1, code_additions: 30, code_deletions: 2, code_repos: 2 };

function person(user_id: string, over: Record<string, unknown> = {}) {
  return { user_id, member_id: "m-" + user_id, name: user_id, issues_created: 0, ...over };
}

it("asks for the code figures alone", async () => {
  const request = vi.fn().mockResolvedValue({ ...window, code_status: "ok", code: [ada] });
  setApiInstance({ request } as unknown as ApiClient);
  expect((await getDashboardWorkloadCode({ ...window, tz: "UTC" }))?.rows).toEqual([ada]);
  const search = new URL(request.mock.calls[0]![0], "https://example.test").searchParams;
  expect(Object.fromEntries(search)).toEqual({ ...window, tz: "UTC", code: "only" });
});

it("reads the same figures from the full report of a server without code=only", () => {
  const coverage = { code_status: "partial", code_repos_connected: 3, code_repos_read: 1 };
  const only = parseWorkloadCode({ ...window, ...coverage, code: [ada] });
  const full = parseWorkloadCode({ ...window, ...coverage, days: 7, totals: {}, people: [person("ada", ada)] });
  expect(only).toEqual({ ...window, ...coverage, code_refreshed_at: null, rows: [ada] });
  expect(full).toEqual(only);
});

it("does not turn a malformed answer into zero code", () => {
  expect(parseWorkloadCode(null)).toBeNull();
  expect(parseWorkloadCode({ ...window, code_status: "ok" })).toBeNull();
  expect(parseWorkloadCode({ ...window, code_status: "ok", code: "nope" })).toBeNull();
  expect(parseWorkloadCode({ ...window, code_status: "later", code: [] })?.code_status).toBe("unavailable");
  expect(parseWorkloadCode({ ...window, code_status: "ok", code: [{ user_id: "ada", commits: -1 }] })?.rows[0])
    .toMatchObject({ user_id: "ada", commits: 0 });
});

it("merges by user id, counts people without tasks and recomputes the totals", () => {
  const report = {
    ...window,
    days: 7,
    code_status: "pending",
    people: [person("bob", { issues_created: 3 }), person("ada")],
    totals: { members: 2, issues_created: 3, commits: 0, code_additions: 0, additions: 11 },
  } as unknown as DashboardWorkload;
  const later = { from: window.from, to: "2026-05-17T11:11:13Z" };
  const merged = mergeWorkloadCode(report, {
    ...later,
    code_status: "ok",
    code_repos_connected: 2,
    code_repos_read: 2,
    code_refreshed_at: "2026-05-17T11:00:00Z",
    // The last one left the workspace between the two reads.
    rows: [ada, { ...ada, user_id: "gone", commits: 90 }],
  });
  expect(merged).toMatchObject({
    ...window,
    code_status: "ok",
    code_repos_connected: 2,
    code_repos_read: 2,
    code_refreshed_at: "2026-05-17T11:00:00Z",
  });
  expect(merged.people.map((row) => [row.user_id, row.issues_created, row.commits, row.code_repos])).toEqual([
    ["bob", 3, 0, 0],
    ["ada", 0, 4, 2],
  ]);
  expect(merged.totals).toMatchObject({
    issues_created: 3, additions: 11, commits: 4, code_merges: 1, code_additions: 30, code_deletions: 2,
  });
  expect(mergeWorkloadCode({ ...report, totals: undefined }, { ...later, code_status: "none", code_repos_connected: 0, code_repos_read: 0, code_refreshed_at: null, rows: [] }).totals)
    .toBeUndefined();
});
