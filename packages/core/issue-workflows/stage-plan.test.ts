import { describe, expect, it } from "vitest";
import type { IssueWorkflowStep } from "../types";
import { planWorkflowStage } from "./stage-plan";

const STEPS: IssueWorkflowStep[] = [
  { status_key: "todo", handler: { type: "none" }, instructions: "", next_status_key: "flow_design" },
  {
    status_key: "flow_design",
    handler: { type: "agent", id: "agent-design" },
    instructions: "输出方案",
    confirm_before_advance: true,
    skippable: true,
    next_status_key: "flow_dev",
  },
  {
    status_key: "flow_dev",
    handler: { type: "agent", id: "agent-dev" },
    instructions: "实现",
    confirm_before_advance: true,
    next_status_key: "stage_4",
    back_status_key: "flow_design",
  },
  {
    status_key: "stage_4",
    handler: { type: "agent", id: "agent-test" },
    instructions: "测试",
    confirm_before_advance: true,
    skippable: true,
    next_status_key: "flow_review",
    back_status_key: "flow_dev",
  },
  {
    status_key: "flow_review",
    handler: { type: "member", id: "user-1" },
    instructions: "",
    skippable: true,
    next_status_key: "flow_merge",
    back_status_key: "stage_4",
  },
  {
    status_key: "flow_merge",
    handler: { type: "agent", id: "agent-merge" },
    instructions: "合并",
    confirm_before_advance: true,
    next_status_key: "done",
    back_status_key: "flow_review",
  },
  { status_key: "done", handler: { type: "none" }, instructions: "" },
  { status_key: "cancelled", handler: { type: "none" }, instructions: "" },
];

const categoryOf = (key: string) => (key === "done" ? "done" : key === "cancelled" ? "closed" : "started");

describe("planWorkflowStage", () => {
  it("offers starting the first stage and skipping the skippable one", () => {
    const plan = planWorkflowStage({ steps: STEPS }, "todo", categoryOf);
    expect(plan?.advance).toEqual({ kind: "start", to: "flow_design" });
    expect(plan?.skip).toEqual({ to: "flow_dev", skippedKey: "flow_design" });
    expect(plan?.waiting).toBe(false);
  });

  it("waits for confirmation on an agent stage", () => {
    const plan = planWorkflowStage({ steps: STEPS }, "flow_design", categoryOf);
    expect(plan?.waiting).toBe(true);
    expect(plan?.advance).toEqual({ kind: "confirm", to: "flow_dev" });
    expect(plan?.skip).toBeNull();
  });

  it("offers skipping the next skippable stage", () => {
    const dev = planWorkflowStage({ steps: STEPS }, "flow_dev", categoryOf);
    expect(dev?.advance?.to).toBe("stage_4");
    expect(dev?.skip).toEqual({ to: "flow_review", skippedKey: "stage_4" });

    const test = planWorkflowStage({ steps: STEPS }, "stage_4", categoryOf);
    expect(test?.advance?.to).toBe("flow_review");
    expect(test?.skip).toEqual({ to: "flow_merge", skippedKey: "flow_review" });
  });

  it("offers skipping the next skippable stage from a stage that advances on its own", () => {
    const steps: IssueWorkflowStep[] = [
      { status_key: "todo", handler: { type: "none" }, instructions: "", next_status_key: "dev" },
      {
        status_key: "dev",
        handler: { type: "agent", id: "agent-dev" },
        instructions: "",
        next_status_key: "self_review",
      },
      {
        status_key: "self_review",
        handler: { type: "agent", id: "agent-review" },
        instructions: "",
        skippable: true,
        next_status_key: "test",
      },
      { status_key: "test", handler: { type: "agent", id: "agent-test" }, instructions: "", next_status_key: "done" },
      { status_key: "done", handler: { type: "none" }, instructions: "" },
    ];
    const plan = planWorkflowStage({ steps }, "dev", categoryOf);
    expect(plan?.advance).toBeNull();
    expect(plan?.skip).toEqual({ to: "test", skippedKey: "self_review" });
  });

  it("treats a person-handled stage as an approval", () => {
    const plan = planWorkflowStage({ steps: STEPS }, "flow_review", categoryOf);
    expect(plan?.waiting).toBe(false);
    expect(plan?.advance).toEqual({ kind: "approve", to: "flow_merge" });
    expect(plan?.skip).toBeNull();
  });

  it("confirms the last stage into done and offers nothing at terminal or off-path statuses", () => {
    const merge = planWorkflowStage({ steps: STEPS }, "flow_merge", categoryOf);
    expect(merge?.advance?.to).toBe("done");
    expect(merge?.skip).toBeNull();
    expect(planWorkflowStage({ steps: STEPS }, "done", categoryOf)).toBeNull();
    expect(planWorkflowStage({ steps: STEPS }, "blocked", categoryOf)).toBeNull();
  });

  it("offers nothing on a workflow whose steps advance on their own", () => {
    const steps: IssueWorkflowStep[] = [
      { status_key: "todo", handler: { type: "agent", id: "agent-1" }, instructions: "" },
      { status_key: "in_progress", handler: { type: "agent", id: "agent-2" }, instructions: "" },
      { status_key: "done", handler: { type: "none" }, instructions: "" },
    ];
    expect(planWorkflowStage({ steps }, "todo", categoryOf)).toBeNull();
    expect(planWorkflowStage({ steps }, "in_progress", categoryOf)).toBeNull();
  });
});
