// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Collaboration } from "@multica/core/collaboration";
import { buildTaskRows, indexCollaboration } from "../boards-model";
import {
  allocateStageCells,
  buildDeliveryChart,
  buildDeliveryChartRows,
  buildDeliveryChartSummary,
  buildStageCells,
  buildStageTones,
  deliveryStageMs,
  formatAxisTick,
  niceTimeTicks,
  sortDeliveryRowsByStage,
  sortStagesByDuration,
} from "./task-delivery-chart-model";

const now = "2026-12-15T12:00:00Z";
const HOUR = 3_600_000;

type Issue = Collaboration["issues"][number];
type Stage = NonNullable<Collaboration["issue_stages"]>[string][number];

const issue = (id: string, status: string, over: Partial<Issue> = {}): Issue => ({
  id,
  identifier: id.toUpperCase(),
  title: `Task ${id}`,
  status,
  status_category: "started",
  assignee_type: "agent",
  assignee_id: "bot",
  parent_issue_id: null,
  project_id: null,
  root_issue_id: id,
  creator_type: "member",
  creator_id: "u1",
  requester_id: "u1",
  blocked_by: [],
  blocked_count: 0,
  created_at: "2026-12-10T00:00:00Z",
  updated_at: "2026-12-15T10:00:00Z",
  ...over,
});

const stage = (statusKey: string, hours: number, over: Partial<Stage> = {}): Stage => ({
  status_key: statusKey,
  entered_at: "2026-12-10T00:00:00Z",
  left_at: "2026-12-10T02:00:00Z",
  duration_ms: hours * HOUR,
  agent_ms: 0,
  human_ms: 0,
  runtime_ms: 0,
  queue_ms: 0,
  visits: 1,
  in_progress: false,
  ...over,
});

function snapshot(over: Partial<Collaboration> = {}): Collaboration {
  return {
    window_hours: 168,
    generated_at: now,
    truncated: false,
    unattached: [],
    issue_durations: {},
    issues: [],
    runs: [],
    issue_stages: {},
    ...over,
  };
}

const order = ["todo", "dev", "review"] as const;

function chartFor(stages: Collaboration["issue_stages"], issues: Issue[]) {
  const index = indexCollaboration(snapshot({ issues, issue_stages: stages }));
  const rows = buildTaskRows(index);
  return { index, rows, chart: buildDeliveryChart(rows, index, order, now) };
}

describe("buildDeliveryChartRows", () => {
  const issues = [issue("a", "review"), issue("b", "dev"), issue("c", "todo"), issue("d", "todo")];
  const stages: Collaboration["issue_stages"] = {
    a: [stage("review", 10), stage("dev", 2)],
    b: [stage("dev", 20), stage("review", 4)],
    c: [stage("todo", 5)],
    d: [],
  };

  it("orders rows by total duration and slices by workflow order", () => {
    const { chart } = chartFor(stages, issues);
    expect(chart.rows.map((row) => row.identifier)).toEqual(["B", "A", "C", "D"]);
    const a = chart.rows.find((row) => row.id === "a")!;
    expect(a.slices.map((slice) => slice.statusKey)).toEqual(["dev", "review"]);
    expect(a.totalMs).toBe(12 * HOUR);
    expect(a.slices.map((slice) => slice.sharePct)).toEqual([17, 83]);
    expect(a.longest?.statusKey).toBe("review");
    expect(a.slices.filter((slice) => slice.longest)).toHaveLength(1);
    expect(deliveryStageMs(a, "review")).toBe(10 * HOUR);
    expect(deliveryStageMs(a, "todo")).toBe(0);
    expect(chart.rows.find((row) => row.id === "d")?.longest).toBeNull();
  });

  it("gives a tie to the earlier stage in workflow order", () => {
    const { chart } = chartFor({ a: [stage("review", 5), stage("dev", 5)] }, [issue("a", "dev")]);
    expect(chart.rows[0]?.longest?.statusKey).toBe("dev");
  });

  it("keeps every visit's calendar span on the stage slice", () => {
    const { chart } = chartFor(
      {
        a: [
          stage("review", 2, {
            spans: [
              { started_at: "2026-12-10T00:00:00Z", ended_at: "2026-12-10T01:00:00Z", duration_ms: HOUR, in_progress: false },
              { started_at: "2026-12-11T00:00:00Z", ended_at: "2026-12-11T01:00:00Z", duration_ms: HOUR, in_progress: true },
            ],
          }),
        ],
      },
      [issue("a", "review")],
    );
    expect(chart.rows[0]?.slices[0]?.spans).toEqual([
      { startedAt: "2026-12-10T00:00:00Z", endedAt: "2026-12-10T01:00:00Z", durationMs: HOUR, inProgress: false },
      { startedAt: "2026-12-11T00:00:00Z", endedAt: "2026-12-11T01:00:00Z", durationMs: HOUR, inProgress: true },
    ]);
  });

  it("keeps a status the workflow does not list after the listed ones", () => {
    const { chart } = chartFor({ a: [stage("blocked", 3), stage("dev", 4)] }, [issue("a", "blocked")]);
    expect(chart.rows[0]?.slices.map((slice) => slice.statusKey)).toEqual(["dev", "blocked"]);
  });

  it("falls back to the current status when the server sends no stages", () => {
    const index = indexCollaboration(
      snapshot({
        issues: [issue("a", "dev")],
        issue_durations: { a: { agent_ms: 3 * HOUR, human_ms: 0, runtime_ms: HOUR, queue_ms: 0 } },
      }),
    );
    const rows = buildTaskRows(index);
    const chartRows = buildDeliveryChartRows(rows, index, order, now);
    expect(chartRows).toHaveLength(1);
    expect(chartRows[0]?.slices).toEqual([
      expect.objectContaining({ statusKey: "dev", durationMs: 4 * HOUR, longest: true }),
    ]);
  });
});

describe("buildDeliveryChartSummary", () => {
  const issues = [issue("a", "review"), issue("b", "dev"), issue("c", "todo"), issue("d", "todo")];
  const stages: Collaboration["issue_stages"] = {
    a: [stage("review", 10), stage("dev", 2)],
    b: [stage("dev", 20), stage("review", 4)],
    c: [stage("todo", 5)],
    d: [],
  };

  it("adds stage time, shares, averages and longest-stage counts", () => {
    const { chart } = chartFor(stages, issues);
    const summary = chart.summary;
    expect(summary.taskCount).toBe(4);
    expect(summary.timedTaskCount).toBe(3);
    expect(summary.totalMs).toBe(41 * HOUR);
    expect(summary.medianMs).toBe(12 * HOUR);
    expect(summary.avgMs).toBeCloseTo((41 * HOUR) / 3);
    const byKey = Object.fromEntries(summary.stages.map((entry) => [entry.statusKey, entry]));
    expect(byKey.todo).toMatchObject({ durationMs: 5 * HOUR, sharePct: 12, avgMs: 5 * HOUR, taskCount: 1, longestCount: 1 });
    expect(byKey.dev).toMatchObject({ durationMs: 22 * HOUR, sharePct: 54, avgMs: 11 * HOUR, taskCount: 2, longestCount: 1 });
    expect(byKey.review).toMatchObject({ durationMs: 14 * HOUR, sharePct: 34, avgMs: 7 * HOUR, taskCount: 2, longestCount: 1 });
    expect(byKey.dev?.bottleneck).toBe(true);
    expect(summary.bottleneck?.statusKey).toBe("dev");
  });

  it("counts a stage as longest for every task that spends the most there", () => {
    const index = indexCollaboration(
      snapshot({
        issues: [issue("a", "review"), issue("b", "review")],
        issue_stages: { a: [stage("review", 9)], b: [stage("review", 3)] },
      }),
    );
    const rows = buildDeliveryChartRows(buildTaskRows(index), index, order, now);
    const summary = buildDeliveryChartSummary(rows, order);
    expect(summary.stages.find((entry) => entry.statusKey === "review")?.longestCount).toBe(2);
  });

  it("returns no bottleneck when nothing has duration", () => {
    const index = indexCollaboration(snapshot({ issues: [issue("a", "todo")], issue_stages: { a: [] } }));
    const rows = buildDeliveryChartRows(buildTaskRows(index), index, order, now);
    const summary = buildDeliveryChartSummary(rows, order);
    expect(summary.totalMs).toBe(0);
    expect(summary.bottleneck).toBeNull();
    expect(summary.medianMs).toBeNull();
  });
});

describe("sortDeliveryRowsByStage", () => {
  it("puts the tasks with the most time in the focused stage first", () => {
    const issues = [issue("a", "review"), issue("b", "dev"), issue("c", "todo")];
    const { chart } = chartFor(
      { a: [stage("review", 10), stage("dev", 2)], b: [stage("dev", 20), stage("review", 4)], c: [stage("todo", 5)] },
      issues,
    );
    expect(sortDeliveryRowsByStage(chart.rows, "review").map((row) => row.id)).toEqual(["a", "b", "c"]);
  });
});

describe("niceTimeTicks", () => {
  it("covers the longest task with a small round tick set", () => {
    const ticks = niceTimeTicks(26 * 24 * HOUR);
    expect(ticks).toEqual([0, 7, 14, 21, 28].map((days) => days * 24 * HOUR));
    expect(ticks.length).toBeLessThanOrEqual(6);
    expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(26 * 24 * HOUR);
    expect(niceTimeTicks(0)).toEqual([0]);
  });

  it("formats ticks in days, hours or minutes", () => {
    expect(formatAxisTick(0)).toBe("0");
    expect(formatAxisTick(30 * 60_000)).toBe("30m");
    expect(formatAxisTick(6 * HOUR)).toBe("6h");
    expect(formatAxisTick(7 * 24 * HOUR)).toBe("7d");
  });
});

describe("buildStageTones", () => {
  it("gives the categorical hues to the longest stages and neutral ink to the tail", () => {
    const tones = buildStageTones(
      ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"],
      [
        { statusKey: "a", durationMs: 1 },
        { statusKey: "b", durationMs: 100 },
        { statusKey: "c", durationMs: 50 },
        { statusKey: "d", durationMs: 25 },
        { statusKey: "e", durationMs: 12 },
        { statusKey: "f", durationMs: 6 },
        { statusKey: "g", durationMs: 3 },
        { statusKey: "h", durationMs: 2 },
        { statusKey: "i", durationMs: 1 },
        { statusKey: "j", durationMs: 0 },
      ],
    );
    expect(tones.get("b")).toBe("bg-chart-cat-1/75");
    expect(tones.get("c")).toBe("bg-chart-cat-3/75");
    expect(tones.get("h")).toBe("bg-chart-cat-2/70");
    expect(tones.get("a")).toBe("bg-chart-cat-8/70");
    expect(tones.get("i")).toBe("bg-muted-foreground/45");
    expect(tones.get("j")).toBe("bg-muted-foreground/30");
    expect(new Set(tones.values()).size).toBe(10);
  });

  it("orders the aggregate stages from the biggest share to the smallest", () => {
    const stages = [
      { statusKey: "todo", durationMs: 5, sharePct: 12, avgMs: 5, taskCount: 1, longestCount: 1, bottleneck: false },
      { statusKey: "dev", durationMs: 22, sharePct: 54, avgMs: 11, taskCount: 2, longestCount: 1, bottleneck: true },
      { statusKey: "review", durationMs: 14, sharePct: 34, avgMs: 7, taskCount: 2, longestCount: 1, bottleneck: false },
    ];
    expect(sortStagesByDuration(stages, ["todo", "dev", "review"]).map((stage) => stage.statusKey)).toEqual([
      "dev",
      "review",
      "todo",
    ]);
  });
});

describe("stage dot-matrix cells", () => {
  const stages = [
    { statusKey: "review", durationMs: 75 },
    { statusKey: "todo", durationMs: 16 },
    { statusKey: "blocked", durationMs: 9 },
  ];

  it("splits 200 cells by largest remainder so they add up exactly", () => {
    expect(allocateStageCells(stages, 200)).toEqual([
      { statusKey: "review", cells: 150 },
      { statusKey: "todo", cells: 32 },
      { statusKey: "blocked", cells: 18 },
    ]);
    expect(allocateStageCells(stages, 10)).toEqual([
      { statusKey: "review", cells: 7 },
      { statusKey: "todo", cells: 2 },
      { statusKey: "blocked", cells: 1 },
    ]);
  });

  it("lays cells out in stage order and pads an empty matrix", () => {
    const cells = buildStageCells(
      [
        { statusKey: "a", durationMs: 50 },
        { statusKey: "b", durationMs: 50 },
      ],
      4,
    );
    expect(cells).toEqual(["a", "a", "b", "b"]);
    expect(buildStageCells([], 4)).toEqual([null, null, null, null]);
  });
});
