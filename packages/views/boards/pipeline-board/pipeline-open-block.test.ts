// @vitest-environment node
import { describe, expect, it } from "vitest";
import { openBlockCopy } from "./pipeline-open-block";
import type { PipelineOpenRow } from "./pipeline-board-model";
import type { Collaboration } from "@multica/core/collaboration";
import { indexCollaboration } from "../boards-model";

const labels = {
  columnLabel: () => "开发",
  unlinkedRepo: "未关联任务 / 仅代码仓库",
  taskNotInWindow: (task: string) => `off-window:${task}`,
  stallFromProduct: (key: string) => `stall:${key}`,
};

const baseRow = (overrides: Partial<PipelineOpenRow>): PipelineOpenRow => ({
  key: "open-1",
  number: 1,
  title: "t",
  author: "a",
  isAgent: false,
  createdAt: "2026-01-01T00:00:00Z",
  waitHours: 1,
  taskId: null,
  stuckLabel: null,
  ...overrides,
});

const snapshot: Collaboration = {
  window_hours: 24,
  issue_durations: {},
  generated_at: "2026-01-02T00:00:00Z",
  issues: [
    {
      id: "issue-1",
      identifier: "VTX-38",
      title: "x",
      status: "development",
      status_category: "started",
      parent_issue_id: null,
      root_issue_id: "issue-1",
      creator_type: "user",
      creator_id: "user-1",
      requester_id: "user-1",
      assignee_type: "agent",
      assignee_id: "agent-1",
      blocked_by: [],
      blocked_count: 0,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ],
  runs: [
    {
      id: "run-1",
      agent_id: "vertex-coder",
      squad_id: null,
      restricted: false,
      runtime_id: "rt",
      issue_id: "issue-1",
      status: "running",
      is_leader_task: false,
      sources: [],
      trigger_author_type: null,
      trigger_author_id: null,
      retry_of_task_id: null,
      rerun_of_task_id: null,
      originator_user_id: null,
      accountable_user_id: null,
      created_at: "2026-01-01T00:00:00Z",
      started_at: "2026-01-01T00:00:00Z",
      completed_at: null,
      failure_reason: null,
      tool_calls: 0,
      last_tool: null,
      last_tool_seq: 0,
    },
  ],
  unattached: [],
  truncated: false,
};

describe("openBlockCopy", () => {
  it("marks repo-only merges", () => {
    const copy = openBlockCopy(baseRow({}), null, labels);
    expect(copy.stageTitle).toBe("未关联任务 / 仅代码仓库");
  });

  it("uses demo stall text when collaboration is missing", () => {
    const copy = openBlockCopy(
      baseRow({ taskId: "VTX-38", stuckLabel: "等评审通过" }),
      null,
      labels,
    );
    expect(copy).toEqual({ stageTitle: "VTX-38", stallReason: "等评审通过" });
  });

  it("prefers running agent and column stall reason", () => {
    const index = indexCollaboration(snapshot);
    const copy = openBlockCopy(baseRow({ taskId: "VTX-38" }), index, labels);
    expect(copy.stageTitle).toBe("vertex-coder");
    expect(copy.stallReason).toBe("开发");
  });
});