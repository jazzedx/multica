// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DashboardWorkloadPerson, DashboardWorkloadUsage } from "@multica/core/types";
import {
  TREND_TOTAL_ID,
  activeWorkloadRows,
  workloadTrendChart,
  trendAxisTicks,
  trendDateLabel,
  trendDateTitle,
  trendXTickIndices,
  costUsdOf,
  reportWeek,
  reportMonth,
  workloadSnapshot,
  workloadCodeNote,
  workloadCodeVisible,
  workloadCompletedHint,
  workloadCreatedHint,
  reportedCost,
  referenceCost,
  workloadCostEstimates,
  metricPeak,
  percentShare,
  reportRange,
  sortWorkloadRows,
  summarizeWorkload,
  toWorkloadRow,
  topContributors,
  workloadRows,
  priorityWeight,
  taskValueRows,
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
    expect(to.getDate()).toBe(9);
    expect(to.getHours()).toBe(0);
    expect(to.getMinutes()).toBe(0);
  });

  it("rejects malformed, impossible and inverted ranges", () => {
    expect(reportRange("", "2026-03-08")).toBeNull();
    expect(reportRange("2026-3-2", "2026-03-08")).toBeNull();
    expect(reportRange("2026-02-31", "2026-03-08")).toBeNull();
    expect(reportRange("2026-03-08", "2026-03-02")).toBeNull();
  });

  it("uses ISO weeks, including the previous year", () => {
    expect(reportWeek("2026-03-08")).toEqual({ fromDate: "2026-03-02", toDate: "2026-03-08" });
    expect(reportWeek("2026-03-09")).toEqual({ fromDate: "2026-03-09", toDate: "2026-03-09" });
    expect(reportWeek("2026-01-02", true)).toEqual({ fromDate: "2025-12-22", toDate: "2025-12-28" });
    expect(reportWeek("2026-01-02")).toEqual({ fromDate: "2025-12-29", toDate: "2026-01-02" });
  });

  it("covers the current month and the whole previous month", () => {
    expect(reportMonth("2026-03-15")).toEqual({ fromDate: "2026-03-01", toDate: "2026-03-15" });
    expect(reportMonth("2026-03-15", true)).toEqual({ fromDate: "2026-02-01", toDate: "2026-02-28" });
    expect(reportMonth("2026-01-05", true)).toEqual({ fromDate: "2025-12-01", toDate: "2025-12-31" });
    expect(reportMonth("2024-03-10", true)).toEqual({ fromDate: "2024-02-01", toDate: "2024-02-29" });
  });

  it("accepts 23- and 25-hour days, refuses future, skipped and oversized dates", () => {
    expect(reportRange("2024-03-10", "2024-03-10", "America/Los_Angeles")).toEqual({
      from: "2024-03-10T08:00:00.000Z", to: "2024-03-11T07:00:00.000Z",
    });
    expect(reportRange("2024-11-03", "2024-11-03", "America/Los_Angeles")).toEqual({
      from: "2024-11-03T07:00:00.000Z", to: "2024-11-04T08:00:00.000Z",
    });
    expect(reportRange("2011-12-30", "2011-12-30", "Pacific/Apia")).toBeNull();
    expect(reportRange("2024-02-28", "2024-02-30", "Asia/Shanghai")).toBeNull();
    expect(reportRange("2024-02-28", "2024-02-29", "Asia/Shanghai", "2024-02-28")).toBeNull();
    expect(reportRange("2024-01-01", "2024-12-31", "UTC")).toBeNull();
    expect(reportRange("2024-01-01", "2024-12-30", "UTC")).not.toBeNull();
  });
});

describe("workloadTrendChart", () => {
  it("plots the total remaining line and the projects with open work", () => {
    const chart = workloadTrendChart(
      {
        total: [
          { date: "2026-12-17", remaining: 5 },
          { date: "2026-12-18", remaining: 3 },
        ],
        projects: [
          {
            project_id: "p1",
            name: "Alpha",
            remaining_trend: [
              { date: "2026-12-17", remaining: 3 },
              { date: "2026-12-18", remaining: 2 },
            ],
          },
          {
            project_id: "p2",
            name: "Beta",
            remaining_trend: [
              { date: "2026-12-17", remaining: 2 },
              { date: "2026-12-18", remaining: 1 },
            ],
          },
          {
            project_id: "p3",
            name: "Done",
            remaining_trend: [
              { date: "2026-12-17", remaining: 0 },
              { date: "2026-12-18", remaining: 0 },
            ],
          },
        ],
      },
      { total: "Total", noProject: "No project" },
    );
    expect(chart.series.map((series) => series.id)).toEqual([TREND_TOTAL_ID, "p1", "p2"]);
    expect(chart.series[0]?.name).toBe("Total");
    expect(chart.data).toEqual([
      { date: "2026-12-17", [TREND_TOTAL_ID]: 5, p1: 3, p2: 2 },
      { date: "2026-12-18", [TREND_TOTAL_ID]: 3, p1: 2, p2: 1 },
    ]);
    expect(chart.candidates).toBe(2);
    expect(chart.peak).toBe(5);
  });

  it("labels the no-project bucket and returns an empty chart with no open work", () => {
    const chart = workloadTrendChart(
      {
        total: [{ date: "2026-12-18", remaining: 2 }],
        projects: [{
          project_id: null,
          name: "",
          remaining_trend: [{ date: "2026-12-18", remaining: 2 }],
        }],
      },
      { total: "Total", noProject: "No project" },
    );
    expect(chart.series.at(-1)?.name).toBe("No project");

    const empty = workloadTrendChart(
      { total: [{ date: "2026-12-18", remaining: 0 }], projects: [] },
      { total: "Total", noProject: "No project" },
    );
    expect(empty.series).toEqual([]);
    expect(empty.data).toEqual([]);
  });
});

describe("workloadSnapshot", () => {
  it("keeps unknown work separate and drops every team figure from a personal report", () => {
    const data = {
      from: "", to: "", days: 1, projects: [{ project_id: null, name: "", tokens: 15, cost_usd_ticks: 200 }],
      people: [person({ user_id: "one", issues_completed: 1, issues_carried: 1, priced_records: 0, unpriced_records: 1, tokens: 10 }),
        person({ user_id: "two", issues_completed: 0, issues_carried: 0, priced_records: 1, tokens: 2, cost_usd_ticks: 200 })],
      unattributed: person({ issues_completed: 1, issues_carried: 1, tokens: 3 }),
    };
    const team = workloadSnapshot(data, "", "Unknown");
    expect(team.rows[2]).toMatchObject({ isUnattributed: true, name: "Unknown" });
    expect(team.summary).toMatchObject({ members: 2, activeMembers: 2, issues_completed: 2, tokens: 15 });
    const own = workloadSnapshot(data, "one", "Unknown");
    expect(own.rows).toHaveLength(1);
    expect(own.summary).toMatchObject({ members: 1, tokens: 10, cost_usd_ticks: 0, priced_records: 0, unpriced_records: 1, issues_carried: 1 });
    expect(own.projects).toBeUndefined();
    expect(workloadSnapshot(data, "missing", "Unknown").rows).toEqual([]);
  });

  it("distinguishes reported zero from missing prices and fractions of a cent", () => {
    expect(reportedCost(person())).toBe("—");
    expect(reportedCost(person({ priced_records: 1 }))).toBe("$0.00");
    expect(reportedCost(person({ priced_records: 1, cost_usd_ticks: 5 }))).toBe("<$0.01");
    expect(reportedCost(person({ priced_records: 3, cost_usd_ticks: 10_000_000_000 }))).toBe("$1.00");
    expect(reportedCost(person({ priced_records: 1, failed_cost_usd_ticks: 0, failed_priced_records: 0 }), true)).toBe("—");
  });

  it("uses measured durations and counts a carried delivery as activity", () => {
    expect(toWorkloadRow(person({ runs: 5, runs_timed: 2, run_seconds: 90 })).avgRunSeconds).toBe(45);
    expect(toWorkloadRow(person({ runs: 3, runs_timed: 0 })).avgRunSeconds).toBeNull();
    expect(toWorkloadRow(person({ issues_completed: 1 })).active).toBe(true);
  });
});

describe("workloadSnapshot code coverage", () => {
  it("carries how many connected repositories answered, defaulting to none", () => {
    const base = { from: "", to: "", days: 1, people: [person()] };
    expect(workloadSnapshot(base, "", "Unknown").codeCoverage).toEqual({ connected: 0, read: 0 });
    expect(workloadSnapshot({ ...base, code_repos_connected: 3, code_repos_read: 1 }, "", "Unknown").codeCoverage)
      .toEqual({ connected: 3, read: 1 });
  });
});

describe("workloadCodeVisible / workloadCodeNote", () => {
  const withCode = toWorkloadRow(person({ commits: 1 }));
  const withoutCode = toWorkloadRow(person());

  it("only shows figures when a readable repository reported activity", () => {
    expect(workloadCodeVisible([withCode], "ok")).toBe(true);
    expect(workloadCodeVisible([withCode], "partial")).toBe(true);
    expect(workloadCodeVisible([withCode], "unavailable")).toBe(false);
    expect(workloadCodeVisible([withCode], "none")).toBe(false);
    expect(workloadCodeVisible([withCode], undefined)).toBe(false);
    expect(workloadCodeVisible([withoutCode], "ok")).toBe(false);
  });

  it("names why an empty code block is empty and stays quiet when it is partial", () => {
    expect(workloadCodeNote([withCode], "none")).toBe("none");
    expect(workloadCodeNote([withCode], undefined)).toBe("none");
    expect(workloadCodeNote([withCode], "none", undefined, true)).toBe("project");
    expect(workloadCodeNote([withCode], "unavailable")).toBe("unavailable");
    expect(workloadCodeNote([withCode], "partial")).toBe("partial");
    expect(workloadCodeNote([withCode], "partial", { connected: 3, read: 2 })).toBe("partial");
    expect(workloadCodeNote([withCode], "partial", { connected: 2, read: 2 })).toBe("truncated");
    expect(workloadCodeNote([withCode], "ok")).toBeNull();
    expect(workloadCodeNote([withoutCode], "ok")).toBe("empty");
    expect(workloadCodeNote([], "ok")).toBe("empty");
  });
});

describe("priority-weighted contribution", () => {
  it("weights tasks by priority with none still scoring 1", () => {
    expect(priorityWeight("urgent")).toBe(5);
    expect(priorityWeight("high")).toBe(4);
    expect(priorityWeight("medium")).toBe(3);
    expect(priorityWeight("low")).toBe(2);
    expect(priorityWeight("none")).toBe(1);
    expect(priorityWeight(undefined)).toBe(1);
  });

  it("folds the server priority scores into rows and the summary", () => {
    const rows = workloadRows([
      person({ user_id: "a", priority_score: 9, priority_score_done: 5, priority_score_completed: 7 }),
      person({ user_id: "b", priority_score: 3, priority_score_done: 1, priority_score_completed: 2 }),
    ]);
    expect(rows.map((row) => row.priorityScoreCompleted)).toEqual([7, 2]);
    const summary = summarizeWorkload(rows);
    expect(summary.priorityScore).toBe(12);
    expect(summary.priorityScoreDone).toBe(6);
    expect(summary.priorityScoreCompleted).toBe(9);
  });

  it("sorts by contribution score and lists the most valuable tasks", () => {
    const rows = workloadRows([
      person({
        user_id: "a",
        name: "Ada",
        priority_score: 4,
        priority_score_completed: 4,
        recent_issues: [
          { id: "i1", identifier: "P-1", title: "low", status: "todo", status_category: "unstarted", priority: "low", priority_weight: 2, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" },
          { id: "i2", identifier: "P-2", title: "urgent", status: "done", status_category: "done", priority: "urgent", priority_weight: 5, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" },
        ],
      }),
      person({ user_id: "b", name: "Bob", priority_score: 9, priority_score_completed: 9 }),
    ]);
    expect(sortWorkloadRows(rows, "priorityScoreCompleted", "desc").map((row) => row.name)).toEqual(["Bob", "Ada"]);
    const tasks = taskValueRows(rows);
    expect(tasks.map((task) => task.identifier)).toEqual(["P-2", "P-1"]);
    expect(tasks[0]).toMatchObject({ weight: 5, priority: "urgent", owner: "Ada" });
  });
});

describe("workload reference cost", () => {
  const usage = (over: Partial<DashboardWorkloadUsage> = {}): DashboardWorkloadUsage => ({
    user_id: "one",
    project_id: "p1",
    provider: "anthropic",
    model: "claude-opus-5",
    failed: false,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_usd_ticks: 0,
    uncosted_input_tokens: 0,
    uncosted_output_tokens: 0,
    uncosted_cache_read_tokens: 0,
    uncosted_cache_write_tokens: 0,
    ...over,
  });

  it("prices uncosted tokens with the usage board's rate table per model", () => {
    // claude-opus-5: $5 input, $25 output per million.
    const rows = [usage({ input_tokens: 1_000_000, output_tokens: 100_000, uncosted_input_tokens: 1_000_000, uncosted_output_tokens: 100_000 })];
    const snapshot = workloadSnapshot({
      from: "", to: "", days: 1,
      people: [person({ user_id: "one", tokens: 1_100_000, unpriced_records: 1 })],
      usage_by_model: rows,
    }, "", "Unknown");
    expect(snapshot.rows[0]!.estimatedCostUsd).toBeCloseTo(7.5, 6);
    expect(snapshot.rows[0]!.costCoverage).toBe("estimated");
    expect(snapshot.summary.estimatedCostUsd).toBeCloseTo(7.5, 6);
    expect(snapshot.summary.costCoverage).toBe("estimated");
    expect(referenceCost(snapshot.rows[0]!)).toBe("$7.50");
  });

  it("adds provider-reported cost and leaves unpriced models out", () => {
    const rows = [
      // Provider billed this row themselves.
      usage({ provider: "openai", model: "gpt-5.6-sol", input_tokens: 100, cost_usd_ticks: 12_500_000_000 }),
      // No rate for this model: tokens stay unpriced and mark the group partial.
      usage({ provider: "custom", model: "my-custom-model", input_tokens: 500, uncosted_input_tokens: 500 }),
    ];
    const estimates = workloadCostEstimates(rows);
    const own = estimates.byUser.get("one")!;
    expect(own.estimatedCostUsd).toBeCloseTo(1.25, 6);
    expect(own.costCoverage).toBe("partial");
    expect(referenceCost(own)).toBe("$1.25");
    expect(estimates.byProject.get("p1")).toEqual(own);
    expect(estimates.total).toEqual(own);
  });

  it("reports reported / unknown coverage and distinguishes zero from missing", () => {
    expect(referenceCost({ estimatedCostUsd: 0, costCoverage: "unknown" })).toBe("—");
    expect(referenceCost({ estimatedCostUsd: 0.001, costCoverage: "reported" })).toBe("<$0.01");
    expect(referenceCost({ estimatedCostUsd: 1549, costCoverage: "estimated" })).toBe("$1549");
    const priced = workloadCostEstimates([
      usage({ provider: "openai", model: "gpt-5.6-sol", output_tokens: 10, cost_usd_ticks: 3 }),
    ]);
    expect(priced.total.costCoverage).toBe("reported");
    expect(workloadCostEstimates([]).total.costCoverage).toBe("unknown");
  });

  it("keeps projects and the unattributed bucket priced separately", () => {
    const snapshot = workloadSnapshot({
      from: "", to: "", days: 1,
      people: [person({ user_id: "one", tokens: 1_000_000 })],
      unattributed: person({ user_id: "", tokens: 1_000_000 }),
      projects: [{ project_id: null, name: "", tokens: 1_000_000, cost_usd_ticks: 0 }],
      usage_by_model: [
        usage({ project_id: "p1", input_tokens: 1_000_000, uncosted_input_tokens: 1_000_000 }),
        usage({ user_id: "", project_id: null, input_tokens: 1_000_000, uncosted_input_tokens: 1_000_000 }),
      ],
    }, "", "Unknown");
    const own = snapshot.rows.find((row) => row.user_id === "one")!;
    const unknown = snapshot.rows.find((row) => row.isUnattributed)!;
    expect(own.estimatedCostUsd).toBeCloseTo(5, 6);
    expect(unknown.estimatedCostUsd).toBeCloseTo(5, 6);
    expect(snapshot.projects?.[0]?.estimatedCostUsd).toBeCloseTo(5, 6);
    expect(snapshot.summary.estimatedCostUsd).toBeCloseTo(10, 6);
  });

  it("keeps the reported cost when an older server omits usage_by_model", () => {
    const snapshot = workloadSnapshot({
      from: "", to: "", days: 1,
      people: [person({ user_id: "one", tokens: 10, priced_records: 1, cost_usd_ticks: 12_500_000_000 })],
      projects: [{ project_id: "p1", name: "P", tokens: 10, cost_usd_ticks: 12_500_000_000, priced_records: 1 }],
      totals: { members: 1, issues_created: 0, issues_done: 0, issues_active: 0, issues_assigned: 0, comments: 0, runs: 0, runs_failed: 0, run_seconds: 0, tokens: 10, cost_usd_ticks: 12_500_000_000, priced_records: 1, prs_merged: 0, additions: 0, deletions: 0 },
    }, "", "Unknown");
    expect(snapshot.rows[0]?.estimatedCostUsd).toBeCloseTo(1.25, 6);
    expect(snapshot.rows[0]?.costCoverage).toBe("reported");
    expect(snapshot.projects?.[0]?.estimatedCostUsd).toBeCloseTo(1.25, 6);
    expect(snapshot.summary.estimatedCostUsd).toBeCloseTo(1.25, 6);
    expect(referenceCost(snapshot.summary)).toBe("$1.25");
  });

  it("counts rate-table and provider-priced records as priced coverage", () => {
    // Anthropic reports no cost; the rate table prices claude-opus-5, so its
    // records are covered even though the provider-reported count is zero.
    const rows = [
      usage({ model: "claude-opus-5", input_tokens: 1_000_000, uncosted_input_tokens: 1_000_000, records: 4, uncosted_records: 4 }),
      usage({ provider: "openai", model: "gpt-5.6-sol", input_tokens: 100, cost_usd_ticks: 1, records: 2, uncosted_records: 0 }),
      usage({ provider: "custom", model: "my-custom-model", input_tokens: 500, uncosted_input_tokens: 500, records: 3, uncosted_records: 3 }),
    ];
    const estimates = workloadCostEstimates(rows);
    expect(estimates.total).toMatchObject({ pricedRecords: 6, unpricedRecords: 3, unpricedTokens: 500 });
    const snapshot = workloadSnapshot({
      from: "", to: "", days: 1,
      people: [person({ user_id: "one", tokens: 2_000_600, priced_records: 0, unpriced_records: 9 })],
      usage_by_model: rows,
    }, "", "Unknown");
    expect(snapshot.rows[0]).toMatchObject({ pricedRecords: 6, unpricedRecords: 3 });
    expect(snapshot.summary).toMatchObject({ pricedRecords: 6, unpricedRecords: 3, unpricedTokens: 500 });
  });

  it("sorts members by reference cost and sinks unmeasured rows", () => {
    const rows = workloadRows([
      person({ member_id: "a", name: "A", user_id: "a" }),
      person({ member_id: "b", name: "B", user_id: "b" }),
    ], workloadCostEstimates([usage({ user_id: "a", provider: "openai", model: "gpt-5.6-sol", input_tokens: 100, cost_usd_ticks: 1_000_000_000 })]).byUser);
    expect(sortWorkloadRows(rows, "estimatedCostUsd", "desc").map((row) => row.name)).toEqual(["A", "B"]);
  });
});

describe("trend chart axes", () => {
  it("fits the y axis to the data peak with round ticks", () => {
    // 60 used to round up to 100, leaving the lines squashed in the lower half.
    expect(trendAxisTicks(60)).toEqual({ ceiling: 60, ticks: [0, 20, 40, 60] });
    expect(trendAxisTicks(27)).toEqual({ ceiling: 30, ticks: [0, 10, 20, 30] });
    expect(trendAxisTicks(100)).toEqual({ ceiling: 100, ticks: [0, 20, 40, 60, 80, 100] });
    // Whole-number counts never get fractional ticks.
    expect(trendAxisTicks(3)).toEqual({ ceiling: 3, ticks: [0, 1, 2, 3] });
    expect(trendAxisTicks(1)).toEqual({ ceiling: 1, ticks: [0, 1] });
    expect(trendAxisTicks(0)).toEqual({ ceiling: 1, ticks: [0, 1] });
  });

  it("labels every bucket when they fit and keeps both ends when they do not", () => {
    expect(trendXTickIndices(7, 20)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(trendXTickIndices(24, 18)).toHaveLength(18);
    const dense = trendXTickIndices(30, 8);
    expect(dense).toHaveLength(8);
    expect(dense[0]).toBe(0);
    expect(dense.at(-1)).toBe(29);
    expect(trendXTickIndices(1, 10)).toEqual([0]);
    expect(trendXTickIndices(0, 10)).toEqual([]);
  });

  it("formats day and hour bucket dates for the axis and tooltip", () => {
    expect(trendDateLabel("2026-12-15", "day")).toBe("12-15");
    expect(trendDateTitle("2026-12-15", "day")).toBe("12-15");
    expect(trendDateLabel("2026-12-21T14:00", "hour")).toBe("14:00");
    expect(trendDateTitle("2026-12-21T14:00", "hour")).toBe("12-21 14:00");
  });

  it("keeps hourly points in order on the chart", () => {
    const chart = workloadTrendChart(
      {
        total: [
          { date: "2026-12-21T00:00", remaining: 2 },
          { date: "2026-12-21T01:00", remaining: 3 },
        ],
        projects: [{
          project_id: "p1",
          name: "Alpha",
          remaining_trend: [
            { date: "2026-12-21T00:00", remaining: 1 },
            { date: "2026-12-21T01:00", remaining: 2 },
          ],
        }],
      },
      { total: "Total", noProject: "No project" },
    );
    expect(chart.data.map((row) => row.date)).toEqual(["2026-12-21T00:00", "2026-12-21T01:00"]);
    expect(chart.peak).toBe(3);
  });
});

describe("workload period hints", () => {
  it("says created tasks are counted by creation time alongside how many are done", () => {
    expect(workloadCreatedHint("Counted by creation time", "New and done", { issues_done: 4 })).toBe(
      "Counted by creation time · New and done 4",
    );
  });

  it("says completed tasks are counted by completion time and names carried tasks only when there are any", () => {
    const carried = (total: number) => `${total} created earlier`;
    expect(workloadCompletedHint("Counted by completion time", {}, carried)).toBe(
      "Counted by completion time",
    );
    expect(
      workloadCompletedHint("Counted by completion time", { issues_carried: 0 }, carried),
    ).toBe("Counted by completion time");
    expect(
      workloadCompletedHint("Counted by completion time", { issues_carried: 3 }, carried),
    ).toBe("Counted by completion time · 3 created earlier");
  });
});
