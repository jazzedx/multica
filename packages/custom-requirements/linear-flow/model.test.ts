// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import { findLinearWorkflow, planLinearStage } from "./model";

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

const WORKFLOW: IssueWorkflow = {
  id: "wf-linear",
  workspace_id: "ws-1",
  name: "线性研发流水线",
  description: "",
  is_default: false,
  owner_id: "user-1",
  steps: STEPS,
  project_ids: ["project-1"],
  created_at: "",
  updated_at: "",
};

const CATEGORY_NAMES: Record<string, string> = {
  todo: "待办",
  flow_design: "方案设计",
  flow_dev: "开发",
  stage_4: "业务测试",
  flow_review: "审核",
  flow_merge: "代码合并",
  done: "Done",
  cancelled: "Cancelled",
};

const categoryOf = (key: string) => (key === "done" ? "done" : key === "cancelled" ? "closed" : "started");
const titleOf = (key: string) => CATEGORY_NAMES[key] ?? key;

describe("findLinearWorkflow", () => {
  it("returns the non-default workflow bound to the issue's project, whatever it is named", () => {
    const other: IssueWorkflow = { ...WORKFLOW, id: "wf-default", name: "Default", is_default: true, project_ids: ["project-1"] };
    expect(findLinearWorkflow([other, WORKFLOW], "project-1")?.id).toBe("wf-linear");
    expect(findLinearWorkflow([other, { ...WORKFLOW, name: "别的流程" }], "project-1")?.id).toBe("wf-linear");
    expect(findLinearWorkflow([other, WORKFLOW], "project-2")).toBeNull();
    expect(findLinearWorkflow([other, { ...WORKFLOW, project_ids: ["project-1"] }], null)).toBeNull();
  });
});

describe("planLinearStage", () => {
  it("offers starting the first stage and skipping the skippable one", () => {
    const plan = planLinearStage(WORKFLOW, "todo", categoryOf, titleOf);
    expect(plan?.advance).toMatchObject({ kind: "start", to: "flow_design", title: "开始「方案设计」" });
    expect(plan?.skip).toMatchObject({ to: "flow_dev", skippedKey: "flow_design" });
    expect(plan?.waiting).toBe(false);
  });

  it("waits for confirmation on an agent stage", () => {
    const plan = planLinearStage(WORKFLOW, "flow_design", categoryOf, titleOf);
    expect(plan?.waiting).toBe(true);
    expect(plan?.advance).toMatchObject({ kind: "confirm", to: "flow_dev", title: "确认，进入「开发」" });
    // 开发 is not skippable, so no skip action is offered.
    expect(plan?.skip).toBeNull();
  });

  it("offers skipping the next skippable stage", () => {
    const dev = planLinearStage(WORKFLOW, "flow_dev", categoryOf, titleOf);
    expect(dev?.advance?.to).toBe("stage_4");
    expect(dev?.skip).toMatchObject({ to: "flow_review", skippedKey: "stage_4", title: "跳过「业务测试」，进入「审核」" });

    const test = planLinearStage(WORKFLOW, "stage_4", categoryOf, titleOf);
    expect(test?.advance?.to).toBe("flow_review");
    expect(test?.skip).toMatchObject({ to: "flow_merge", skippedKey: "flow_review" });
  });

  it("treats a person-handled stage as an approval", () => {
    const plan = planLinearStage(WORKFLOW, "flow_review", categoryOf, titleOf);
    expect(plan?.waiting).toBe(false);
    expect(plan?.advance).toMatchObject({ kind: "approve", to: "flow_merge" });
    expect(plan?.skip).toBeNull();
  });

  it("confirms the last stage into done and hides the bar at terminal statuses", () => {
    const merge = planLinearStage(WORKFLOW, "flow_merge", categoryOf, titleOf);
    expect(merge?.advance?.to).toBe("done");
    expect(merge?.skip).toBeNull();
    expect(planLinearStage(WORKFLOW, "done", categoryOf, titleOf)).toBeNull();
    expect(planLinearStage(WORKFLOW, "blocked", categoryOf, titleOf)).toBeNull();
  });
});
