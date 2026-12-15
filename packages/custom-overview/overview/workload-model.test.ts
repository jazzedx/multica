// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DashboardWorkloadPerson } from "@multica/core/types";
import {
  activeWorkloadRows,
  costUsdOf,
  defaultReportRange,
  metricPeak,
  percentShare,
  reportRange,
  sortWorkloadRows,
  summarizeWorkload,
  toWorkloadRow,
  topContributors,
  workloadRows,
} from "./workload-model";

function person(over: Partial<DashboardWorkloadPerson> = {}): DashboardWorkloadPerson {
  return {
    member_id: "m1",
    user_id: "u1",
    name: "Ada",
    avatar_url: null,
    role: "member",
    issues_created: 0,
    issues_done: 0,
    issues_active: 0,
    issues_assigned: 0,
    comments: 0,
    runs: 0,
    runs_failed: 0,
    agents: 0,
    run_seconds: 0,
    tokens: 0,
    cost_usd_ticks: 0,
    prs_merged: 0,
    additions: 0,
    deletions: 0,
    ...over,
  };
}

describe("toWorkloadRow", () => {
  it("derives rates from counts", () => {
    const row = toWorkloadRow(person({
      issues_created: 4,
      issues_done: 3,
      runs: 4,
      runs_succeeded: 3,
      runs_failed: 1,
      run_seconds: 600,
      additions: 120,
      deletions: 30,
    }));
    expect(row.completion).toBe(75);
    expect(row.success).toBe(75);
    expect(row.avgRunSeconds).toBe(150);
    expect(row.lines).toBe(150);
    expect(row.active).toBe(true);
  });

  it("leaves a rate null when its denominator is zero", () => {
    const row = toWorkloadRow(person());
    // "0%" and "nothing ran" are different statements; the board renders null as "—".
    expect(row.completion).toBeNull();
    expect(row.success).toBeNull();
    expect(row.avgRunSeconds).toBeNull();
    expect(row.active).toBe(false);
  });

  it("excludes pending and cancelled runs and treats old servers as unknown", () => {
    const rows = workloadRows([
      person({ runs: 1, runs_succeeded: 0, runs_cancelled: 1 }),
      person({ runs: 5, runs_succeeded: 2, runs_failed: 1, runs_queued: 1, runs_running: 1 }),
    ]);
    expect(rows.map((row) => row.success)).toEqual([null, 67]);
    expect(summarizeWorkload(rows).success).toBe(67);
    const old = toWorkloadRow(person({ runs: 1 }));
    expect(old.success).toBeNull();
    expect(summarizeWorkload([...rows, old]).success).toBeNull();
    expect(toWorkloadRow(person({ runs: 2, runs_succeeded: 0, runs_failed: 1 })).success).toBe(0);
  });

  it("counts comments and tokens as activity without any task", () => {
    expect(toWorkloadRow(person({ comments: 2 })).active).toBe(true);
    expect(toWorkloadRow(person({ tokens: 10 })).active).toBe(true);
    expect(toWorkloadRow(person({ additions: 3 })).active).toBe(true);
  });
});

describe("sortWorkloadRows", () => {
  it("sorts descending by the requested metric", () => {
    const rows = workloadRows([
      person({ member_id: "a", name: "A", issues_created: 1 }),
      person({ member_id: "b", name: "B", issues_created: 5 }),
      person({ member_id: "c", name: "C", issues_created: 3 }),
    ]);
    expect(sortWorkloadRows(rows, "issues_created").map((row) => row.name)).toEqual(["B", "C", "A"]);
  });

  it("keeps unmeasured rows last in both directions", () => {
    const rows = workloadRows([
      person({ member_id: "a", name: "A", issues_created: 2, issues_done: 1 }),
      person({ member_id: "b", name: "B" }),
    ]);
    expect(sortWorkloadRows(rows, "completion", "desc").map((row) => row.name)).toEqual(["A", "B"]);
    expect(sortWorkloadRows(rows, "completion", "asc").map((row) => row.name)).toEqual(["A", "B"]);
  });

  it("breaks ties by name so the order is stable", () => {
    const rows = workloadRows([
      person({ member_id: "a", name: "Zed", issues_created: 1 }),
      person({ member_id: "b", name: "Ada", issues_created: 1 }),
    ]);
    expect(sortWorkloadRows(rows, "issues_created").map((row) => row.name)).toEqual(["Ada", "Zed"]);
  });
});

describe("summarizeWorkload", () => {
  it("folds the roster and derives workspace rates", () => {
    const rows = workloadRows([
      person({ member_id: "a", name: "A", issues_created: 4, issues_done: 2, runs: 2, runs_succeeded: 1, runs_failed: 1, additions: 10, deletions: 5 }),
      person({ member_id: "b", name: "B", issues_created: 2, issues_done: 2, comments: 3 }),
    ]);
    const summary = summarizeWorkload(rows);
    expect(summary.members).toBe(2);
    expect(summary.activeMembers).toBe(2);
    expect(summary.issues_created).toBe(6);
    expect(summary.issues_done).toBe(4);
    expect(summary.completion).toBe(67);
    expect(summary.success).toBe(50);
    expect(summary.lines).toBe(15);
  });

  it("prefers server totals when supplied", () => {
    const rows = workloadRows([person({ issues_created: 1 })]);
    const summary = summarizeWorkload(rows, {
      members: 9,
      issues_created: 90,
      issues_done: 45,
      issues_active: 10,
      issues_assigned: 0,
      comments: 0,
      runs: 0,
      runs_failed: 0,
      run_seconds: 0,
      tokens: 0,
      cost_usd_ticks: 0,
      prs_merged: 0,
      additions: 0,
      deletions: 0,
    });
    expect(summary.members).toBe(9);
    expect(summary.issues_created).toBe(90);
    expect(summary.completion).toBe(50);
  });
});

describe("metric helpers", () => {
  it("finds the peak and guards empty input", () => {
    const rows = workloadRows([
      person({ member_id: "a", name: "A", tokens: 5 }),
      person({ member_id: "b", name: "B", tokens: 9 }),
    ]);
    expect(metricPeak(rows, "tokens")).toBe(9);
    expect(metricPeak([], "tokens")).toBe(0);
  });

  it("computes a share without dividing by zero", () => {
    expect(percentShare(2, 4)).toBe(50);
    expect(percentShare(2, 0)).toBe(0);
  });

  it("converts cost ticks to USD", () => {
    expect(costUsdOf(10_000_000_000)).toBe(1);
    expect(costUsdOf(0)).toBe(0);
  });
});

describe("activeWorkloadRows / topContributors", () => {
  const rows = workloadRows([
    person({ member_id: "a", name: "A", issues_created: 3, issues_done: 3 }),
    person({ member_id: "b", name: "B", issues_created: 5, issues_done: 1 }),
    person({ member_id: "c", name: "C" }),
  ]);

  it("drops members who drove nothing", () => {
    expect(activeWorkloadRows(rows).map((row) => row.name)).toEqual(["A", "B"]);
  });

  it("ranks highlights by completed tasks, not by volume", () => {
    expect(topContributors(rows, 2).map((row) => row.name)).toEqual(["A", "B"]);
  });
});

describe("report ranges", () => {
  it("treats the end date as inclusive", () => {
    const range = reportRange("2026-03-02", "2026-03-08");
    expect(range).not.toBeNull();
    if (!range) return;
    const from = new Date(range.from);
    const to = new Date(range.to);
    expect(from.getDate()).toBe(2);
    expect(from.getHours()).toBe(0);
    expect(to.getDate()).toBe(8);
    expect(to.getHours()).toBe(23);
    expect(to.getMinutes()).toBe(59);
  });

  it("rejects malformed, impossible and inverted ranges", () => {
    expect(reportRange("", "2026-03-08")).toBeNull();
    expect(reportRange("2026-3-2", "2026-03-08")).toBeNull();
    expect(reportRange("2026-02-31", "2026-03-08")).toBeNull();
    expect(reportRange("2026-03-08", "2026-03-02")).toBeNull();
  });

  it("defaults to the seven days ending today", () => {
    const now = new Date(2026, 2, 8, 15, 0, 0);
    expect(defaultReportRange(now)).toEqual({ fromDate: "2026-03-02", toDate: "2026-03-08" });
  });
});
