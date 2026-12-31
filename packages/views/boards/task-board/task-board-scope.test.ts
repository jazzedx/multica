// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Collaboration } from "@multica/core/collaboration";
import type { IssueWorkflow } from "@multica/core/types";
import { buildTaskRows, indexCollaboration } from "../boards-model";
import { boardCalendar } from "../board-calendar";
import {
  filterTaskRowsBySearch,
  filterWorkflowRows,
  workflowScopeFromParam,
  workflowScopeToParam,
} from "./task-board-scope";
import { buildFlowMetrics, isOpenTask, isStaleTask } from "./task-flow-stats";
import { buildTaskTrendBuckets } from "./task-stats-data";

const now = "2026-12-15T16:30:00Z";
const workflows: IssueWorkflow[] = ["first", "second"].map((id, i) => ({
  id,
  name: id,
  is_default: !i,
  owner_id: null,
  project_ids: [],
  workspace_id: "ws",
  description: "",
  created_at: "",
  updated_at: "",
  steps: ["todo", "in_progress", "done"].map((status_key) => ({
    status_key,
    instructions: "",
    handler: { type: "none" },
  })),
}));
const projects = [
  { id: "p", workflow_id: "second" },
  { id: "d", workflow_id: null },
];
function board() {
  const list = [
    ["a", "in_progress", "started", "p"],
    ["b", "todo", "unstarted", null],
    ["c", "done", "done", "p"],
    ["d", "blocked", "blocked", "d"],
    ["e", "backlog", "unstarted", "d"],
  ];
  const snapshot = {
    window_hours: 24,
    generated_at: now,
    truncated: false,
    unattached: [],
    issue_durations: {},
    issues: list.map(([id, status, status_category, project_id]) => ({
      id,
      title: id,
      identifier: id,
      description: id === "b" ? "交付正文 marker" : "",
      status,
      status_category,
      project_id,
      created_at: "2026-12-15T13:00:00Z",
      completed_at: id === "c" ? "2026-12-15T16:10:00Z" : null,
      updated_at: "2026-12-10T12:00:00Z",
    })),
    runs: ["completed", "failed", "cancelled", "unknown", "completed"].map((status, i) => ({
      id: "r" + i,
      agent_id: "bot",
      sources: [],
      issue_id: i === 0 ? "c" : i === 4 ? "d" : "a",
      status,
      created_at: "2026-12-15T13:00:00Z",
      started_at: "2026-12-15T14:00:00Z",
      completed_at: i === 1 ? "2026-12-15T15:59:00Z" : "2026-12-15T16:01:00Z",
    })),
  } as unknown as Collaboration;
  const index = indexCollaboration(snapshot);
  return { index, rows: buildTaskRows(index) };
}
describe("workflow activity scope", () => {
  it("defaults to every task, including tasks without a workflow, and can narrow to one workflow", () => {
    const { rows } = board();
    const all = workflowScopeFromParam("all", workflows);
    expect(workflowScopeToParam(all, workflows)).toBe("all");
    expect(filterWorkflowRows(rows, all, workflows, projects)).toBe(rows);
    const base = filterWorkflowRows(rows, workflowScopeFromParam(null, workflows), workflows, projects);
    expect(base).toBe(rows);
    expect(base.map((r) => r.id).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(
      base
        .filter(isOpenTask)
        .map((r) => r.id)
        .sort(),
    ).toEqual(["a", "b", "d"]);
    expect(base.filter((r) => isStaleTask(r, now)).map((r) => r.id)).toEqual(["b"]);
    const next = filterWorkflowRows(rows, workflowScopeFromParam("second", workflows), workflows, projects);
    expect(next.map((r) => r.id).sort()).toEqual(["a", "c"]);
  });
  it("filters tasks by title, identifier and content, ignoring case and surrounding space", () => {
    const { rows } = board();
    expect(filterTaskRowsBySearch(rows, "   ").map((r) => r.id)).toEqual(rows.map((r) => r.id));
    expect(filterTaskRowsBySearch(rows, "marker").map((r) => r.id)).toEqual(["b"]);
    expect(filterTaskRowsBySearch(rows, " 交付正文 ").map((r) => r.id)).toEqual(["b"]);
    expect(filterTaskRowsBySearch(rows, "C").map((r) => r.id)).toEqual(["c"]);
    expect(filterTaskRowsBySearch(rows, "missing")).toEqual([]);
  });
  it("uses one filtered set for the table and trend, skips cancelled runs, and follows local midnight", () => {
    const { rows, index } = board();
    const scope = workflowScopeFromParam("second", workflows);
    const filtered = filterWorkflowRows(rows, scope, workflows, projects);
    const metrics = buildFlowMetrics(index, scope, workflows, now, filtered);
    expect(metrics.map((row) => row.wip)).toEqual([0, 1, 0]);
    expect(metrics[2]?.doneCount).toBe(1);
    const days = buildTaskTrendBuckets(index, 7, filtered, boardCalendar("Asia/Shanghai").date);
    expect(days).toEqual([
      { date: "2026-12-15", created: 2, completed: 0 },
      { date: "2026-12-16", created: 0, completed: 1 },
    ]);
  });
});
