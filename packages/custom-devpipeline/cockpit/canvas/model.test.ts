// @vitest-environment node

import { describe, expect, it } from "vitest";
import type {
  AgentTask,
  IssueWorkflow,
  IssueWorkflowStep,
  SquadMemberStatus,
  TimelineEntry,
} from "@multica/core/types";
import type { AgentPresenceDetail } from "@multica/core/agents";
import type { TaskMessagePayload } from "@multica/core/types/events";
import { buildCanvasGraph, latestCanvasAction, type CanvasNode } from "./model";

/** The seeded nine columns, with the three gates that can send work back. */
const WORKFLOW: IssueWorkflow = {
  id: "wf-dev",
  workspace_id: "ws-1",
  name: "AI 研发流水线",
  description: "",
  is_default: false,
  owner_id: "owner-1",
  steps: [
    column("dev_baseline", { type: "member", id: "owner-1" }),
    column("dev_build", { type: "squad", id: "squad-build" }),
    column("dev_gate_design", { type: "member", id: "owner-1" }, "dev_build"),
    column("dev_verify", { type: "squad", id: "squad-qa" }),
    column("dev_gate_evidence", { type: "member", id: "owner-1" }, "dev_verify"),
    column("dev_candidate", { type: "squad", id: "squad-qa" }),
    column("dev_acceptance", { type: "member", id: "owner-1" }, "dev_build"),
    column("dev_release", { type: "agent", id: "agent-release" }),
    column("dev_released", { type: "agent", id: "agent-release" }),
  ],
  project_ids: ["project-1"],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function column(
  statusKey: string,
  handler: IssueWorkflowStep["handler"],
  backStatusKey?: string,
): IssueWorkflowStep {
  return { status_key: statusKey, handler, instructions: "", back_status_key: backStatusKey };
}

function run(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "task-1",
    agent_id: "agent-arch",
    runtime_id: "runtime-1",
    issue_id: "issue-1",
    status: "completed",
    priority: 0,
    dispatched_at: "2026-01-01T00:01:00Z",
    started_at: "2026-01-01T00:02:00Z",
    completed_at: "2026-01-01T00:10:00Z",
    result: null,
    error: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** The activity the server writes when an issue changes column. */
function statusChange(from: string, to: string, createdAt: string): TimelineEntry {
  return {
    type: "activity",
    id: `act-${from}-${to}-${createdAt}`,
    actor_type: "member",
    actor_id: "owner-1",
    created_at: createdAt,
    action: "status_changed",
    details: { from, to },
  };
}

describe("buildCanvasGraph", () => {
  it("draws only the executors that ran on the issue, plus the handler of the column it sits on", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_gate_design",
      runs: [run({ id: "task-1", agent_id: "agent-arch", squad_id: "squad-build" })],
      timeline: [],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.lanes.map((lane) => lane.statusKey)).toEqual(["dev_build", "dev_gate_design"]);
    expect(graph.lanes[0]?.nodes.map((node) => node.refId)).toEqual(["agent-arch"]);
    expect(graph.lanes[1]?.nodes.map((node) => node.refId)).toEqual(["owner-1"]);
    expect(graph.lanes[1]?.nodes[0]?.kind).toBe("member");
  });

  it("reads each node's state from its own runs on this issue", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_build",
      runs: [
        run({
          id: "task-2",
          agent_id: "agent-arch",
          squad_id: "squad-build",
          status: "running",
          created_at: "2026-01-01T00:20:00Z",
        }),
        run({ id: "task-1", agent_id: "agent-dev", squad_id: "squad-build", status: "failed" }),
      ],
      timeline: [],
      squadStatus: new Map(),
      presence: new Map(),
    });

    const states = new Map(
      graph.lanes.flatMap((lane) => lane.nodes).map((node) => [node.refId, node.runState]),
    );
    expect(states.get("agent-arch")).toBe("running");
    expect(states.get("agent-dev")).toBe("failed");
  });

  it("says a handoff that has not started yet is idle, and a human gate is waiting", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_gate_evidence",
      runs: [],
      timeline: [],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.lanes.map((lane) => lane.statusKey)).toEqual(["dev_gate_evidence"]);
    expect(graph.lanes[0]?.nodes[0]?.runState).toBe("waiting");
  });

  it("prefers the squad's own judgement of a member over workspace presence", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_build",
      runs: [run({ id: "task-1", agent_id: "agent-arch", squad_id: "squad-build" })],
      timeline: [],
      squadStatus: new Map<string, readonly SquadMemberStatus[]>([
        [
          "squad-build",
          [
            {
              member_type: "agent",
              member_id: "agent-arch",
              status: "working",
              active_issues: [],
              last_active_at: null,
            },
          ],
        ],
      ]),
      presence: new Map<string, AgentPresenceDetail>([
        [
          "agent-arch",
          {
            availability: "offline",
            workload: "idle",
            runningCount: 0,
            queuedCount: 0,
            capacity: 1,
          },
        ],
      ]),
    });

    expect(graph.lanes[0]?.nodes[0]?.liveState).toBe("working");
  });

  it("falls back to workspace presence for an agent outside any squad", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_release",
      runs: [run({ id: "task-1", agent_id: "agent-release" })],
      timeline: [],
      squadStatus: new Map(),
      presence: new Map<string, AgentPresenceDetail>([
        [
          "agent-release",
          {
            availability: "online",
            workload: "queued",
            runningCount: 0,
            queuedCount: 1,
            capacity: 1,
          },
        ],
      ]),
    });

    expect(graph.lanes[0]?.nodes[0]?.liveState).toBe("queued");
  });

  it("joins neighbouring participants in column order", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_gate_design",
      runs: [run({ id: "task-1", agent_id: "agent-arch", squad_id: "squad-build" })],
      timeline: [],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.edges).toEqual([
      {
        id: "handoff:dev_build>dev_gate_design",
        kind: "handoff",
        fromStatusKey: "dev_build",
        toStatusKey: "dev_gate_design",
        count: 0,
        lastAt: null,
      },
    ]);
  });

  it("draws a rework edge only for a status change that really went back", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_build",
      runs: [run({ id: "task-1", agent_id: "agent-arch", squad_id: "squad-build" })],
      timeline: [
        statusChange("dev_build", "dev_gate_design", "2026-01-01T00:10:00Z"),
        statusChange("dev_gate_design", "dev_build", "2026-01-01T00:20:00Z"),
        statusChange("dev_gate_design", "dev_build", "2026-01-01T00:40:00Z"),
      ],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.edges.filter((edge) => edge.kind === "rework")).toEqual([
      {
        id: "rework:dev_gate_design>dev_build",
        kind: "rework",
        fromStatusKey: "dev_gate_design",
        toStatusKey: "dev_build",
        count: 2,
        lastAt: "2026-01-01T00:40:00Z",
      },
    ]);
  });

  it("takes the newest return of a rework edge by time, not by the text of its timestamp", () => {
    // The later one of the two spells its fraction out and sorts first as text.
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_build",
      runs: [run({ id: "task-1", agent_id: "agent-arch", squad_id: "squad-build" })],
      timeline: [
        statusChange("dev_build", "dev_gate_design", "2026-01-01T00:10:00Z"),
        statusChange("dev_gate_design", "dev_build", "2026-01-01T00:20:00.500Z"),
        statusChange("dev_gate_design", "dev_build", "2026-01-01T00:20:00Z"),
      ],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.edges.filter((edge) => edge.kind === "rework")).toEqual([
      {
        id: "rework:dev_gate_design>dev_build",
        kind: "rework",
        fromStatusKey: "dev_gate_design",
        toStatusKey: "dev_build",
        count: 2,
        lastAt: "2026-01-01T00:20:00.500Z",
      },
    ]);
  });

  it("draws no rework edge when the issue only ever moved forward", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_gate_design",
      runs: [run({ id: "task-1", agent_id: "agent-arch", squad_id: "squad-build" })],
      timeline: [statusChange("dev_build", "dev_gate_design", "2026-01-01T00:10:00Z")],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.edges.some((edge) => edge.kind === "rework")).toBe(false);
  });

  it("drops a return whose receiving column has nobody on the canvas", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_release",
      runs: [run({ id: "task-1", agent_id: "agent-release" })],
      timeline: [statusChange("dev_gate_design", "dev_build", "2026-01-01T00:20:00Z")],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.edges.some((edge) => edge.kind === "rework")).toBe(false);
  });

  it("keeps a return from a gate nobody on the canvas ran", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_build",
      runs: [run({ id: "task-1", agent_id: "agent-arch", squad_id: "squad-build" })],
      timeline: [statusChange("dev_gate_design", "dev_build", "2026-01-01T00:20:00Z")],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.edges.filter((edge) => edge.kind === "rework")).toEqual([
      {
        id: "rework:dev_gate_design>dev_build",
        kind: "rework",
        fromStatusKey: "dev_gate_design",
        toStatusKey: "dev_build",
        count: 1,
        lastAt: "2026-01-01T00:20:00Z",
      },
    ]);
  });

  it("places a run in the column the issue was on when it was created", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_candidate",
      runs: [
        run({
          id: "task-1",
          agent_id: "agent-qa",
          squad_id: "squad-qa",
          created_at: "2026-01-01T01:00:00Z",
        }),
      ],
      timeline: [statusChange("dev_verify", "dev_candidate", "2026-01-01T00:30:00Z")],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.lanes.map((lane) => lane.statusKey)).toEqual(["dev_candidate"]);
    expect(graph.lanes[0]?.nodes.map((node) => node.id)).toEqual(["agent:agent-qa"]);
  });

  it("keeps a run in the first column its executor serves when the timeline cannot place it", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_candidate",
      runs: [
        run({
          id: "task-1",
          agent_id: "agent-qa",
          squad_id: "squad-qa",
          created_at: "2026-01-01T01:00:00Z",
        }),
      ],
      timeline: [],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.lanes.map((lane) => lane.statusKey)).toEqual(["dev_verify", "dev_candidate"]);
  });

  it("draws a participant where its newest run happened, not where it first ran", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_candidate",
      runs: [
        run({
          id: "task-old",
          agent_id: "agent-qa",
          squad_id: "squad-qa",
          created_at: "2026-01-01T00:00:00Z",
        }),
        run({
          id: "task-new",
          agent_id: "agent-qa",
          squad_id: "squad-qa",
          created_at: "2026-01-01T02:00:00Z",
        }),
      ],
      timeline: [statusChange("dev_verify", "dev_candidate", "2026-01-01T01:00:00Z")],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.lanes.map((lane) => lane.statusKey)).toEqual(["dev_candidate"]);
    expect(graph.lanes[0]?.nodes[0]?.latestTaskId).toBe("task-new");
  });

  it("places a run created later in the same second as a column change in the new column", () => {
    // Go omits an all-zero fraction, so "…:00Z" and "…:00.500Z" are the same
    // second in two spellings — and the one that is later in time sorts first
    // as text.
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_candidate",
      runs: [
        run({
          id: "task-1",
          agent_id: "agent-qa",
          squad_id: "squad-qa",
          created_at: "2026-01-01T00:30:00.500Z",
        }),
      ],
      timeline: [statusChange("dev_verify", "dev_candidate", "2026-01-01T00:30:00Z")],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.lanes.map((lane) => lane.statusKey)).toEqual(["dev_candidate"]);
  });

  it("takes the newest run by time when one timestamp carries a fraction and the other does not", () => {
    const graph = buildCanvasGraph({
      workflow: WORKFLOW,
      statusKey: "dev_build",
      runs: [
        run({
          id: "task-whole",
          agent_id: "agent-arch",
          squad_id: "squad-build",
          created_at: "2026-01-01T02:00:00Z",
        }),
        run({
          id: "task-fraction",
          agent_id: "agent-arch",
          squad_id: "squad-build",
          created_at: "2026-01-01T02:00:00.500Z",
        }),
      ],
      timeline: [],
      squadStatus: new Map(),
      presence: new Map(),
    });

    expect(graph.lanes[0]?.nodes[0]?.latestTaskId).toBe("task-fraction");
  });
});

function node(overrides: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id: "agent:agent-arch",
    kind: "agent",
    refId: "agent-arch",
    columnKey: "dev_build",
    latestTaskId: "task-2",
    squadId: "squad-build",
    isLeader: false,
    runState: "running",
    liveState: "working",
    current: true,
    ...overrides,
  };
}

function message(overrides: Partial<TaskMessagePayload> = {}): TaskMessagePayload {
  return {
    task_id: "task-2",
    issue_id: "issue-1",
    seq: 1,
    type: "text",
    content: "开始实现表单组件",
    created_at: "2026-01-01T00:05:00Z",
    ...overrides,
  };
}

function comment(
  actorType: string,
  actorId: string,
  content: string,
  createdAt: string,
): TimelineEntry {
  return {
    type: "comment",
    id: `comment-${actorId}-${createdAt}`,
    actor_type: actorType,
    actor_id: actorId,
    created_at: createdAt,
    content,
  };
}

describe("latestCanvasAction", () => {
  it("reads the newest readable message of the participant's latest run", () => {
    const action = latestCanvasAction({
      node: node(),
      messages: [
        message({ seq: 1, content: "读取设计文档" }),
        message({ seq: 2, content: "开始实现表单组件", created_at: "2026-01-01T00:06:00Z" }),
        message({ seq: 3, type: "tool_use", tool: "Read", content: "" }),
      ],
      timeline: [],
    });

    expect(action).toEqual({
      text: "开始实现表单组件",
      at: "2026-01-01T00:06:00Z",
      source: "run",
    });
  });

  it("ignores a message whose details this reader may not see", () => {
    const action = latestCanvasAction({
      node: node(),
      messages: [
        message({ seq: 1, content: "开始实现表单组件" }),
        message({ seq: 2, type: "tool_use", tool: "Bash", details_hidden: true }),
      ],
      timeline: [],
    });

    expect(action?.text).toBe("开始实现表单组件");
  });

  it("falls back to the participant's newest comment on the issue", () => {
    const action = latestCanvasAction({
      node: node(),
      messages: [],
      timeline: [
        comment("agent", "agent-arch", "第一版已经提交", "2026-01-01T00:08:00Z"),
        comment("member", "owner-1", "请补充边界用例", "2026-01-01T00:09:00Z"),
        comment("agent", "agent-arch", "边界用例已补齐", "2026-01-01T00:10:00Z"),
      ],
    });

    expect(action).toEqual({
      text: "边界用例已补齐",
      at: "2026-01-01T00:10:00Z",
      source: "comment",
    });
  });

  it("answers null when the participant left no text of its own", () => {
    const action = latestCanvasAction({
      node: node({ latestTaskId: null }),
      messages: [],
      timeline: [comment("member", "owner-1", "请补充边界用例", "2026-01-01T00:09:00Z")],
    });

    expect(action).toBeNull();
  });

  it("takes the newest comment by time when one timestamp carries a fraction and the other does not", () => {
    const action = latestCanvasAction({
      node: node(),
      messages: [],
      timeline: [
        comment("agent", "agent-arch", "第一版已经提交", "2026-01-01T00:10:00Z"),
        comment("agent", "agent-arch", "边界用例已补齐", "2026-01-01T00:10:00.500Z"),
      ],
    });

    expect(action?.text).toBe("边界用例已补齐");
  });
});
