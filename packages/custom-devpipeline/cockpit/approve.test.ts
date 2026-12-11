// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import { placeIssue } from "./stage-model";
import { approvalTarget, approveRequest } from "./approve";

function step(
  statusKey: string,
  handler: IssueWorkflowStep["handler"],
  next?: string,
): IssueWorkflowStep {
  return {
    status_key: statusKey,
    handler,
    instructions: "",
    ...(next ? { next_status_key: next } : {}),
  };
}

const WORKFLOW: IssueWorkflow = {
  id: "wf-dev",
  workspace_id: "ws-1",
  name: "AI 研发流水线",
  description: "",
  is_default: false,
  owner_id: "owner-1",
  steps: [
    step("dev_baseline", { type: "member", id: "owner-1" }),
    step("dev_build", { type: "squad", id: "squad-build" }),
    step("dev_gate_design", { type: "member", id: "owner-1" }),
    step("dev_verify", { type: "squad", id: "squad-qa" }),
    step("dev_gate_evidence", { type: "member", id: "owner-1" }),
    step("dev_candidate", { type: "squad", id: "squad-qa" }),
    step("dev_acceptance", { type: "member", id: "owner-1" }),
    step("dev_release", { type: "agent", id: "agent-release" }),
    step("dev_released", { type: "agent", id: "agent-release" }),
  ],
  project_ids: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const categoryOf = (statusKey: string) =>
  statusKey === "dev_released" ? "done" : "started";

const issue = (id: string, status: string) => ({ id, status });

function target(id: string, status: string, workflow = WORKFLOW) {
  return approvalTarget(
    workflow,
    issue(id, status),
    placeIssue(workflow, status, categoryOf),
    categoryOf,
  );
}

describe("approvalTarget", () => {
  it("hands a gate issue to the next column in board order", () => {
    expect(target("i-1", "dev_gate_design")).toEqual({
      issueId: "i-1",
      fromStatus: "dev_gate_design",
      toStatus: "dev_verify",
    });
    expect(target("i-2", "dev_acceptance")?.toStatus).toBe("dev_release");
  });

  it("follows a column's own next status when an admin set one", () => {
    const pinned: IssueWorkflow = {
      ...WORKFLOW,
      steps: WORKFLOW.steps.map((s) =>
        s.status_key === "dev_gate_design" ? step("dev_gate_design", s.handler, "dev_build") : s,
      ),
    };
    expect(target("i-1", "dev_gate_design", pinned)?.toStatus).toBe("dev_build");
  });

  it("refuses a column that is not a human gate", () => {
    expect(target("i-1", "dev_build")).toBeNull();
    expect(target("i-2", "dev_released")).toBeNull();
  });

  it("refuses an issue outside the pipeline's columns", () => {
    expect(target("i-1", "todo")).toBeNull();
  });

  it("refuses a gate with nowhere to hand the issue to", () => {
    const last: IssueWorkflow = {
      ...WORKFLOW,
      steps: [step("dev_acceptance", { type: "member", id: "owner-1" })],
    };
    expect(target("i-1", "dev_acceptance", last)).toBeNull();
  });
});

describe("approveRequest", () => {
  it("writes the target status", () => {
    expect(approveRequest("i-1", "dev_verify", false)).toEqual({
      id: "i-1",
      status: "dev_verify",
    });
  });

  it("carries the stop control field only when the previous runs must stop", () => {
    expect(approveRequest("i-1", "dev_verify", true)).toEqual({
      id: "i-1",
      status: "dev_verify",
      stop_previous_assignee_runs: true,
    });
  });
});
