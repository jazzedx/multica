// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DashboardWorkloadPerson } from "@multica/core/types";
import { summarizeWorkload, toWorkloadRow, workloadRows, reportMonth } from "./workload-model";
import {
  compareMembers,
  comparePresetRanges,
  defaultComparePreset,
  diffTasks,
  metricDiff,
  summaryDiffs,
} from "./workload-compare";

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

function issue(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    identifier: "VTX-" + id,
    title: "Task " + id,
    status: "todo",
    status_category: "unstarted",
    priority: "none",
    priority_weight: 1,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  };
}

describe("reportMonth", () => {
  it("covers the current month through today and the whole previous month", () => {
    expect(reportMonth("2026-03-15")).toEqual({ fromDate: "2026-03-01", toDate: "2026-03-15" });
    expect(reportMonth("2026-03-15", true)).toEqual({ fromDate: "2026-02-01", toDate: "2026-02-28" });
  });

  it("crosses the year and handles leap years", () => {
    expect(reportMonth("2026-01-05", true)).toEqual({ fromDate: "2025-12-01", toDate: "2025-12-31" });
    expect(reportMonth("2024-03-10", true)).toEqual({ fromDate: "2024-02-01", toDate: "2024-02-29" });
    expect(reportMonth("2024-03-10")).toEqual({ fromDate: "2024-03-01", toDate: "2024-03-10" });
  });
});

describe("compare presets", () => {
  it("puts the earlier range on the left and the current one on the right", () => {
    expect(comparePresetRanges("today-yesterday", "2026-03-09")).toEqual({
      left: { fromDate: "2026-03-08", toDate: "2026-03-08" },
      right: { fromDate: "2026-03-09", toDate: "2026-03-09" },
    });
    // Wednesday: Monday through Wednesday of both weeks.
    expect(comparePresetRanges("this-week-last-week", "2026-03-11")).toEqual({
      left: { fromDate: "2026-03-02", toDate: "2026-03-04" },
      right: { fromDate: "2026-03-09", toDate: "2026-03-11" },
    });
    // Monday: one day against one day.
    expect(comparePresetRanges("this-week-last-week", "2026-03-09")).toEqual({
      left: { fromDate: "2026-03-02", toDate: "2026-03-02" },
      right: { fromDate: "2026-03-09", toDate: "2026-03-09" },
    });
    // Sunday: two whole weeks.
    expect(comparePresetRanges("this-week-last-week", "2026-03-15")).toEqual({
      left: { fromDate: "2026-03-02", toDate: "2026-03-08" },
      right: { fromDate: "2026-03-09", toDate: "2026-03-15" },
    });
    expect(comparePresetRanges("this-month-last-month", "2026-03-11")).toEqual({
      left: { fromDate: "2026-02-01", toDate: "2026-02-11" },
      right: { fromDate: "2026-03-01", toDate: "2026-03-11" },
    });
    // The 31st after a 30-day month: the whole previous month, no overflow.
    expect(comparePresetRanges("this-month-last-month", "2026-05-31")).toEqual({
      left: { fromDate: "2026-04-01", toDate: "2026-04-30" },
      right: { fromDate: "2026-05-01", toDate: "2026-05-31" },
    });
    expect(comparePresetRanges("this-month-last-month", "2026-01-15")).toEqual({
      left: { fromDate: "2025-12-01", toDate: "2025-12-15" },
      right: { fromDate: "2026-01-01", toDate: "2026-01-15" },
    });
  });

  it("picks the preset that matches the board's selected range", () => {
    expect(defaultComparePreset("daily")).toBe("today-yesterday");
    expect(defaultComparePreset(7)).toBe("this-week-last-week");
    expect(defaultComparePreset(30)).toBe("this-month-last-month");
    expect(defaultComparePreset(90)).toBe("this-month-last-month");
  });
});

describe("metricDiff", () => {
  it("computes signed delta and percent without inventing missing values", () => {
    expect(metricDiff("tokens", 100, 150)).toEqual({ key: "tokens", left: 100, right: 150, delta: 50, percent: 50 });
    expect(metricDiff("tokens", 200, 150)).toEqual({ key: "tokens", left: 200, right: 150, delta: -50, percent: -25 });
    expect(metricDiff("tokens", 0, 5)).toEqual({ key: "tokens", left: 0, right: 5, delta: 5, percent: null });
    expect(metricDiff("tokens", 5, 5)).toEqual({ key: "tokens", left: 5, right: 5, delta: 0, percent: 0 });
    expect(metricDiff("tokens", undefined, 5).delta).toBeNull();
    expect(metricDiff("tokens", 5, null).delta).toBeNull();
  });
});

describe("summaryDiffs", () => {
  it("lists every summary metric with left, right and delta", () => {
    const left = summarizeWorkload(workloadRows([person({ issues_created: 2, issues_done: 1, tokens: 100 })]));
    const right = summarizeWorkload(workloadRows([person({ issues_created: 5, issues_done: 4, tokens: 250 })]));
    const diffs = summaryDiffs(left, right);
    const byKey = new Map(diffs.map((diff) => [diff.key, diff]));
    expect(byKey.get("issues_created")).toMatchObject({ left: 2, right: 5, delta: 3 });
    expect(byKey.get("issues_done")).toMatchObject({ left: 1, right: 4, delta: 3 });
    expect(byKey.get("tokens")).toMatchObject({ left: 100, right: 250, delta: 150 });
    expect(byKey.get("activeMembers")).toMatchObject({ left: 1, right: 1, delta: 0 });
  });
});

describe("compareMembers", () => {
  it("matches members and classifies one-sided rows", () => {
    const left = workloadRows([
      person({ member_id: "a", name: "Ada", issues_created: 2, issues_done: 2 }),
      person({ member_id: "b", name: "Bo", issues_created: 4 }),
    ]);
    const right = workloadRows([
      person({ member_id: "a", name: "Ada", issues_created: 5, issues_done: 3, tokens: 300 }),
      person({ member_id: "c", name: "Cy", issues_created: 1 }),
    ]);
    const rows = compareMembers(left, right);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get("a")?.state).toBe("both");
    expect(byId.get("a")?.metrics.issues_created).toMatchObject({ left: 2, right: 5, delta: 3 });
    expect(byId.get("a")?.metrics.tokens).toMatchObject({ left: 0, right: 300, delta: 300 });
    expect(byId.get("b")?.state).toBe("left-only");
    expect(byId.get("c")?.state).toBe("right-only");
    // Biggest movers lead.
    expect(rows[0]?.id).toBe("a");
  });

  it("ignores rows that drove nothing on either side", () => {
    const quiet = workloadRows([person({ member_id: "q", name: "Quiet" })]);
    expect(compareMembers(quiet, quiet)).toEqual([]);
  });
});

describe("diffTasks", () => {
  it("reports added, removed and changed tasks", () => {
    const left = workloadRows([
      person({
        member_id: "a",
        name: "Ada",
        issues_created: 2,
        recent_issues: [
          issue("1", { status: "todo", status_category: "unstarted", priority: "low" }),
          issue("2", { status: "todo", status_category: "unstarted" }),
          issue("3", { status: "todo", status_category: "unstarted", priority: "low" }),
        ] as never,
      }),
    ]);
    const right = workloadRows([
      person({
        member_id: "a",
        name: "Ada",
        issues_created: 2,
        recent_issues: [
          issue("1", { status: "done", status_category: "done", priority: "high" }),
          issue("2", { status: "todo", status_category: "unstarted" }),
          issue("4", { status: "in_progress", status_category: "started" }),
        ] as never,
      }),
    ]);
    const changes = diffTasks(left, right);
    const byId = new Map(changes.map((change) => [change.id, change]));
    expect(byId.get("4")?.kind).toBe("added");
    expect(byId.get("3")?.kind).toBe("removed");
    expect(byId.get("1")?.kind).toBe("changed");
    expect(byId.get("1")?.fields).toEqual(["status", "priority"]);
    expect(byId.has("2")).toBe(false);
  });

  it("flags a driver change and tolerates missing recent tasks", () => {
    const left = workloadRows([person({ member_id: "a", name: "Ada", issues_created: 1, recent_issues: [issue("9")] as never })]);
    const right = workloadRows([person({ member_id: "b", name: "Bo", issues_created: 1, recent_issues: [issue("9")] as never })]);
    expect(diffTasks(left, right)[0]).toMatchObject({ id: "9", kind: "changed", fields: ["owner"] });
    expect(diffTasks(workloadRows([person({ member_id: "a", issues_created: 1 })]), [])).toEqual([]);
  });

  it("keeps toWorkloadRow rows usable from one snapshot", () => {
    const row = toWorkloadRow(person({ issues_created: 1, recent_issues: [issue("x")] as never }));
    expect(diffTasks([row], [row])).toEqual([]);
  });
});
