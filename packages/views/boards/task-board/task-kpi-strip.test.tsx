/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Collaboration } from "@multica/core/collaboration";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string) => selector(en),
    }),
  };
});

import { buildTaskRows, indexCollaboration } from "../boards-model";
import { TaskKpiStrip } from "./task-kpi-strip";
import { rowsCompletedInWindow, taskCompletedAtMs } from "./task-stage-data";

afterEach(cleanup);

const now = "2026-12-15T12:00:00Z";
const HOUR = 3_600_000;

type Issue = Collaboration["issues"][number];
type Run = Collaboration["runs"][number];
type Stage = NonNullable<Collaboration["issue_stages"]>[string][number];

const issue = (id: string, over: Partial<Issue> = {}): Issue => ({
  id,
  identifier: id,
  title: id,
  status: "done",
  status_category: "done",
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
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-12-15T10:00:00Z",
  ...over,
});

// Every task has a run inside the window: that is what puts it on the board.
const run = (issueId: string): Run => ({
  id: `run-${issueId}`,
  agent_id: "bot",
  squad_id: null,
  restricted: false,
  runtime_id: "rt",
  issue_id: issueId,
  status: "completed",
  is_leader_task: false,
  sources: [],
  trigger_author_type: null,
  trigger_author_id: null,
  retry_of_task_id: null,
  rerun_of_task_id: null,
  originator_user_id: null,
  accountable_user_id: null,
  created_at: "2026-12-15T08:00:00Z",
  started_at: "2026-12-15T08:00:00Z",
  completed_at: "2026-12-15T09:00:00Z",
  failure_reason: null,
  tool_calls: 0,
  last_tool: null,
  last_tool_seq: 0,
});

const stage = (key: string, leftAt: string | null, hours: number): Stage => ({
  status_key: key,
  entered_at: "2026-11-01T00:00:00Z",
  left_at: leftAt,
  duration_ms: hours * HOUR,
  agent_ms: 0,
  human_ms: 0,
  runtime_ms: 0,
  queue_ms: 0,
  visits: 1,
  in_progress: leftAt == null,
});

function board(windowHours: number) {
  const issues = [
    issue("late-run"),
    issue("inside"),
    issue("completed-again"),
    issue("reopened", { status: "in_progress", status_category: "started" }),
    issue("no-stages-recent"),
    issue("no-stages-old", { updated_at: "2026-11-20T00:00:00Z" }),
  ];
  const index = indexCollaboration({
    window_hours: windowHours,
    generated_at: now,
    truncated: false,
    unattached: [],
    issue_durations: {},
    issues,
    runs: issues.map((entry) => run(entry.id)),
    issue_stages: {
      "late-run": [stage("in_progress", "2026-11-10T00:00:00Z", 100)],
      inside: [
        stage("todo", "2026-12-01T00:00:00Z", 4),
        stage("in_progress", "2026-12-14T00:00:00Z", 6),
      ],
      "completed-again": [
        stage("in_review", "2026-11-05T00:00:00Z", 10),
        stage("in_progress", "2026-12-13T00:00:00Z", 10),
      ],
      reopened: [
        stage("in_review", "2026-12-12T00:00:00Z", 10),
        stage("in_progress", null, 10),
      ],
    },
  });
  return { index, rows: buildTaskRows(index) };
}

const ids = (windowHours: number) => {
  const { index, rows } = board(windowHours);
  return rowsCompletedInWindow(rows, index)
    .map((row) => row.id)
    .toSorted();
};

describe("rowsCompletedInWindow", () => {
  it("goes by completion time, not by the run that keeps the task on the board", () => {
    expect(ids(168)).toEqual(["completed-again", "inside", "no-stages-recent"]);
  });

  it("keeps every done task for the all-time window", () => {
    expect(ids(0)).toEqual(["completed-again", "inside", "late-run", "no-stages-old", "no-stages-recent"]);
  });

  it("takes the latest stage exit, and has no completion time for an open task", () => {
    const { index, rows } = board(168);
    const at = (id: string) => taskCompletedAtMs(rows.find((row) => row.id === id)!, index);
    expect(at("completed-again")).toBe(Date.parse("2026-12-13T00:00:00Z"));
    expect(at("reopened")).toBeNull();
  });
});

describe("TaskKpiStrip", () => {
  const cell = (label: string) => screen.getByText(label).closest('[role="listitem"]');

  it("counts and averages only the tasks completed in the period", () => {
    const { index, rows } = board(168);
    render(<TaskKpiStrip index={index} rows={rows.filter((row) => !row.id.startsWith("no-"))} nowIso={now} />);
    expect(cell("Completed tasks")).toHaveTextContent("Completed tasks2");
    // 10h and 20h; the 100h task finished before the period.
    expect(cell("Avg delivery cycle")).toHaveTextContent("Avg delivery cycle15h");
  });

  it("covers earlier completions when the period is all time", () => {
    const { index, rows } = board(0);
    render(<TaskKpiStrip index={index} rows={rows} nowIso={now} />);
    expect(cell("Completed tasks")).toHaveTextContent("Completed tasks5");
  });
});
