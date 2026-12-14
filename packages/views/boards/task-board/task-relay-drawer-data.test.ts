// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { IssueWorkflow } from "@multica/core/types";
import { buildWorkflowStepMarks, stepProgressSummary, workPercent } from "./task-relay-drawer-data";

const wf: IssueWorkflow = {
  id: "wf",
  workspace_id: "ws",
  name: "Harness",
  description: "",
  is_default: false,
  owner_id: null,
  project_ids: [],
  created_at: "",
  updated_at: "",
  steps: [
    { status_key: "todo", handler: { type: "none" }, instructions: "" },
    { status_key: "design", handler: { type: "agent", id: "a1" }, instructions: "" },
    { status_key: "in_progress", handler: { type: "agent", id: "a2" }, instructions: "" },
    { status_key: "in_review", handler: { type: "member", id: "m1" }, instructions: "" },
    { status_key: "done", handler: { type: "none" }, instructions: "" },
    { status_key: "cancelled", handler: { type: "none" }, instructions: "" },
  ],
};

describe("buildWorkflowStepMarks", () => {
  it("marks steps before the current status as done and the active step as cur", () => {
    const marks = buildWorkflowStepMarks(wf, "in_progress", "started", "running");
    expect(marks.find((m) => m.statusKey === "design")?.mark).toBe("done");
    expect(marks.find((m) => m.statusKey === "in_progress")?.mark).toBe("cur");
    expect(marks.find((m) => m.statusKey === "in_review")?.mark).toBe("todo");
  });

  it("marks in_review as wait when standing is review", () => {
    const marks = buildWorkflowStepMarks(wf, "in_review", "in_review", "review");
    expect(marks.find((m) => m.statusKey === "in_review")?.mark).toBe("wait");
  });

  it("marks the current step as fail when standing is attention", () => {
    const marks = buildWorkflowStepMarks(wf, "in_progress", "started", "attention");
    expect(marks.find((m) => m.statusKey === "in_progress")?.mark).toBe("fail");
  });
});

describe("stepProgressSummary", () => {
  it("uses step list index for failure position", () => {
    const marks = [
      { statusKey: "a", mark: "skip" as const },
      { statusKey: "b", mark: "skip" as const },
      { statusKey: "c", mark: "fail" as const },
    ];
    const s = stepProgressSummary(marks, true);
    expect(s.total).toBe(3);
    expect(s.failedIndex).toBe(3);
  });
});

describe("workPercent", () => {
  it("rounds agent share of total duration", () => {
    expect(
      workPercent({ agentMs: 3_600_000, humanMs: 3_600_000, runtimeMs: 0, queueMs: 0 }),
    ).toBe(50);
  });
});