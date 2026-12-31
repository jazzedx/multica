// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Collaboration } from "@multica/core/collaboration";
import type { IssueStatusCategory, IssueWorkflow } from "@multica/core/types";
import { buildTaskRows, indexCollaboration } from "../boards-model";
import { workflowScopeFromParam } from "./task-board-scope";
import {
  buildSingleTaskStages,
  buildStageAggregates,
  columnAverage,
  median,
  stageOrder,
  stageReasonShares,
  stageTone,
  valueTone,
} from "./task-stage-data";
import { buildTaskTrendBuckets } from "./task-stats-data";
import { trendLinePoints } from "./task-stats-trend-chart";

const now = "2026-12-15T16:30:00Z";
const HOUR = 3_600_000;

const workflows: IssueWorkflow[] = [
  {
    id: "wf",
    name: "Harness",
    is_default: true,
    owner_id: null,
    project_ids: [],
    workspace_id: "ws",
    description: "",
    created_at: "",
    updated_at: "",
    steps: ["backlog", "todo", "started_2", "started_3", "done"].map((status_key) => ({
      status_key,
      instructions: "",
      handler: { type: "none" },
    })),
  },
];
const categories: Record<string, IssueStatusCategory> = {
  backlog: "unstarted",
  todo: "unstarted",
  started_2: "started",
  started_3: "started",
  done: "done",
};
const categoryOf = (key: string) => categories[key] ?? "started";

function snapshot(over: Partial<Collaboration> = {}): Collaboration {
  return {
    window_hours: 720,
    generated_at: now,
    truncated: false,
    unattached: [],
    issue_durations: {},
    issues: [
      {
        id: "a",
        identifier: "VTX-1",
        title: "Done task",
        status: "done",
        status_category: "done",
        assignee_type: "agent",
        assignee_id: "bot",
        parent_issue_id: null,
        project_id: null,
        root_issue_id: "a",
        creator_type: "member",
        creator_id: "u1",
        requester_id: "u1",
        blocked_by: [],
        blocked_count: 0,
        created_at: "2026-12-10T00:00:00Z",
        updated_at: "2026-12-10T10:00:00Z",
      },
      {
        id: "b",
        identifier: "VTX-2",
        title: "Open task",
        status: "started_3",
        status_category: "started",
        assignee_type: "agent",
        assignee_id: "bot",
        parent_issue_id: null,
        project_id: null,
        root_issue_id: "b",
        creator_type: "member",
        creator_id: "u1",
        requester_id: "u1",
        blocked_by: [],
        blocked_count: 0,
        created_at: "2026-12-14T00:00:00Z",
        updated_at: "2026-12-15T00:00:00Z",
      },
    ],
    runs: [
      {
        id: "r-a",
        agent_id: "bot",
        squad_id: null,
        restricted: false,
        runtime_id: "rt",
        issue_id: "a",
        status: "completed",
        is_leader_task: false,
        sources: [],
        trigger_author_type: null,
        trigger_author_id: null,
        retry_of_task_id: null,
        rerun_of_task_id: null,
        originator_user_id: null,
        accountable_user_id: null,
        created_at: "2026-12-10T02:00:00Z",
        started_at: "2026-12-10T03:00:00Z",
        completed_at: "2026-12-10T07:00:00Z",
        failure_reason: null,
        tool_calls: 0,
        last_tool: null,
        last_tool_seq: 0,
      },
    ],
    issue_stages: {
      a: [
        {
          status_key: "todo",
          entered_at: "2026-12-10T00:00:00Z",
          left_at: "2026-12-10T02:00:00Z",
          duration_ms: 2 * HOUR,
          agent_ms: 0,
          human_ms: 0,
          runtime_ms: 0,
          queue_ms: 0,
          visits: 1,
          in_progress: false,
        },
        {
          status_key: "started_2",
          entered_at: "2026-12-10T02:00:00Z",
          left_at: "2026-12-10T08:00:00Z",
          duration_ms: 6 * HOUR,
          agent_ms: 4 * HOUR,
          human_ms: 0,
          runtime_ms: HOUR,
          queue_ms: HOUR,
          visits: 1,
          in_progress: false,
        },
        {
          status_key: "started_3",
          entered_at: "2026-12-10T08:00:00Z",
          left_at: "2026-12-10T10:00:00Z",
          duration_ms: 2 * HOUR,
          agent_ms: 2 * HOUR,
          human_ms: 0,
          runtime_ms: 0,
          queue_ms: 0,
          visits: 1,
          in_progress: false,
        },
      ],
      b: [
        {
          status_key: "todo",
          entered_at: "2026-12-14T00:00:00Z",
          left_at: "2026-12-14T04:00:00Z",
          duration_ms: 4 * HOUR,
          agent_ms: 0,
          human_ms: 0,
          runtime_ms: 0,
          queue_ms: 0,
          visits: 1,
          in_progress: false,
        },
        {
          status_key: "started_3",
          entered_at: "2026-12-14T04:00:00Z",
          left_at: null,
          duration_ms: 8 * HOUR,
          agent_ms: 6 * HOUR,
          human_ms: 2 * HOUR,
          runtime_ms: 0,
          queue_ms: 0,
          visits: 1,
          in_progress: true,
        },
      ],
    },
    ...over,
  };
}

describe("stageOrder", () => {
  it("follows the workflow, drops terminal statuses and appends statuses the data carries", () => {
    const index = indexCollaboration(snapshot());
    const rows = buildTaskRows(index);
    const order = stageOrder(workflowScopeFromParam(null, workflows), workflows, rows, index, categoryOf);
    expect(order).toEqual(["backlog", "todo", "started_2", "started_3"]);
  });
});

describe("buildStageAggregates", () => {
  it("adds done and in-progress tasks together and marks the bottleneck", () => {
    const index = indexCollaboration(snapshot());
    const rows = buildTaskRows(index);
    const order = ["todo", "started_2", "started_3"];
    const aggregates = buildStageAggregates(rows, index, order, now);
    const byKey = Object.fromEntries(aggregates.map((a) => [a.statusKey, a]));
    expect(byKey.todo?.durationMs).toBe(6 * HOUR);
    expect(byKey.todo?.taskCount).toBe(2);
    expect(byKey.todo?.avgMs).toBe(3 * HOUR);
    expect(byKey.started_3?.durationMs).toBe(10 * HOUR);
    expect(byKey.started_3?.taskCount).toBe(2);
    expect(byKey.started_3?.bottleneck).toBe(true);
    expect(byKey.todo?.bottleneck).toBe(false);
    // 6 + 6 + 10 = 22h
    expect(byKey.started_3?.sharePct).toBe(Math.round((10 / 22) * 100));
    expect(byKey.started_3?.reasons).toEqual({
      agentMs: 8 * HOUR,
      humanMs: 2 * HOUR,
      runtimeMs: 0,
      queueMs: 0,
    });
  });
});

describe("stageReasonShares", () => {
  const total = (shares: ReturnType<typeof stageReasonShares>) =>
    Object.values(shares ?? {}).reduce((sum, value) => sum + value, 0);

  it("divides by the stage's duration and shows unexplained time as idle", () => {
    expect(
      stageReasonShares({
        durationMs: 10 * HOUR,
        reasons: { agentMs: 2 * HOUR, humanMs: HOUR, runtimeMs: 0, queueMs: 0 },
      }),
    ).toEqual({ agent: 20, human: 10, runtime: 0, queue: 0, idle: 70 });
    expect(
      stageReasonShares({ durationMs: HOUR, reasons: { agentMs: 0, humanMs: 0, runtimeMs: 0, queueMs: 0 } }),
    ).toEqual({ agent: 0, human: 0, runtime: 0, queue: 0, idle: 100 });
  });

  it("adds up to exactly 100 after rounding", () => {
    for (const [agentMs, humanMs, runtimeMs, queueMs, durationMs] of [
      [335, 665, 0, 0, 1000],
      [1, 1, 1, 0, 3],
      [125, 125, 125, 125, 1000],
      [1, 0, 0, 0, 100_000],
    ] as const) {
      expect(total(stageReasonShares({ durationMs, reasons: { agentMs, humanMs, runtimeMs, queueMs } }))).toBe(100);
    }
  });

  it("stays at 100 when an older server sends overlapping reasons", () => {
    expect(
      stageReasonShares({
        durationMs: 4 * HOUR,
        reasons: { agentMs: 4 * HOUR, humanMs: 4 * HOUR, runtimeMs: 0, queueMs: 0 },
      }),
    ).toEqual({ agent: 50, human: 50, runtime: 0, queue: 0, idle: 0 });
  });

  it("has nothing to share for a stage without time", () => {
    expect(
      stageReasonShares({ durationMs: 0, reasons: { agentMs: 0, humanMs: 0, runtimeMs: 0, queueMs: 0 } }),
    ).toBeNull();
  });
});

describe("buildSingleTaskStages", () => {
  it("shows a skipped stage as not visited and the current stage as in progress", () => {
    const index = indexCollaboration(snapshot());
    const rows = buildTaskRows(index);
    const order = ["backlog", "todo", "started_2", "started_3"];
    const aggregates = buildStageAggregates(rows, index, order, now);
    const openRow = rows.find((r) => r.id === "b")!;
    const stages = buildSingleTaskStages(openRow, index, order, aggregates, now);
    const byKey = Object.fromEntries(stages.map((s) => [s.statusKey, s]));
    expect(byKey.backlog?.visited).toBe(false);
    expect(byKey.started_2?.visited).toBe(false);
    expect(byKey.todo?.visited).toBe(true);
    expect(byKey.todo?.leftAt).toBe("2026-12-14T04:00:00Z");
    expect(byKey.started_3?.inProgress).toBe(true);
    expect(byKey.started_3?.leftAt).toBeNull();
    expect(byKey.started_3?.sharePct).toBe(67);
  });
});

describe("median", () => {
  it("averages the two middle values for an even count", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("buildTaskTrendBuckets all time", () => {
  it("draws the requested days even when window_hours is 0", () => {
    const index = indexCollaboration(
      snapshot({
        window_hours: 0,
        runs: [
          {
            id: "r1",
            agent_id: "bot",
            squad_id: null,
            restricted: false,
            runtime_id: "rt",
            issue_id: "a",
            status: "completed",
            is_leader_task: false,
            sources: [],
            trigger_author_type: null,
            trigger_author_id: null,
            retry_of_task_id: null,
            rerun_of_task_id: null,
            originator_user_id: null,
            accountable_user_id: null,
            created_at: "2026-12-01T08:00:00Z",
            started_at: "2026-12-01T08:01:00Z",
            completed_at: "2026-12-01T09:00:00Z",
            failure_reason: null,
            tool_calls: 0,
            last_tool: null,
            last_tool_seq: 0,
          },
        ],
      }),
    );
    const buckets = buildTaskTrendBuckets(index, 30, undefined, (instant) =>
      new Date(instant).toISOString().slice(0, 10),
    );
    expect(buckets).toHaveLength(30);
  });
});

describe("trendLinePoints", () => {
  it("puts a point on the top of each bar at the same scale", () => {
    const buckets = [
      { date: "2026-12-14", created: 2, completed: 1 },
      { date: "2026-12-15", created: 4, completed: 0 },
    ];
    const points = trendLinePoints(buckets, 4);
    expect(points[0]?.value).toBe(2);
    expect(points[1]?.value).toBe(4);
    expect(points[1]?.y).toBeLessThan(points[0]!.y);
    expect(points[0]?.x).toBe(25);
    expect(points[1]?.x).toBe(75);
  });
});

describe("stageTone", () => {
  it("assigns soft categorical slots in fixed order and four neutral steps past 8", () => {
    expect(stageTone(0)).toBe("bg-chart-cat-1/55");
    expect(stageTone(7)).toBe("bg-chart-cat-8/50");
    const overflow = [stageTone(8), stageTone(9), stageTone(10), stageTone(11)];
    expect(overflow).toEqual([
      "bg-muted-foreground/35",
      "bg-muted-foreground/25",
      "bg-muted-foreground/18",
      "bg-muted-foreground/12",
    ]);
    expect(overflow.some((tone) => tone.startsWith("bg-chart-"))).toBe(false);
  });
});

describe("valueTone", () => {
  it("averages finite values and ignores missing ones", () => {
    expect(columnAverage([2, 4, null, undefined, Number.NaN])).toBe(3);
    expect(columnAverage([null, undefined])).toBeNull();
  });

  it("classifies above, below and exact-average values", () => {
    expect(valueTone(10, 8)).toBe("above");
    expect(valueTone(6, 8)).toBe("below");
    expect(valueTone(8, 8)).toBe("near");
    expect(valueTone(10, null)).toBeNull();
    expect(valueTone(10, 0)).toBeNull();
  });
});
