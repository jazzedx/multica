// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import {
  DEV_PIPELINE_COLUMNS,
  DEV_PIPELINE_STAGES,
  DEV_PIPELINE_WORKFLOW_NAME,
  buildStageCounts,
  findDevPipelineWorkflow,
  placeIssue,
  stageOfStatus,
  stageStateOf,
} from "./stage-model";

function step(
  statusKey: string,
  handler: IssueWorkflowStep["handler"],
): IssueWorkflowStep {
  return { status_key: statusKey, handler, instructions: "" };
}

const WORKFLOW: IssueWorkflow = {
  id: "wf-dev",
  workspace_id: "ws-1",
  name: DEV_PIPELINE_WORKFLOW_NAME,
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
  project_ids: ["project-1"],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

/** The seeded columns: every one is `started` except the terminal column. */
const categoryOf = (statusKey: string) =>
  statusKey === "dev_released" ? "done" : "started";

describe("findDevPipelineWorkflow", () => {
  it("picks the seeded pipeline by name", () => {
    const other: IssueWorkflow = { ...WORKFLOW, id: "wf-other", name: "默认" };
    expect(findDevPipelineWorkflow([other, WORKFLOW])?.id).toBe("wf-dev");
  });

  it("answers null while workflows are unknown or the pipeline is absent", () => {
    expect(findDevPipelineWorkflow(undefined)).toBeNull();
    expect(findDevPipelineWorkflow([{ ...WORKFLOW, name: "默认" }])).toBeNull();
  });
});

describe("stageOfStatus", () => {
  it("groups the nine seeded columns into five stages", () => {
    expect(DEV_PIPELINE_STAGES.map((stage) => stage.columns.length)).toEqual([
      1, 2, 3, 1, 2,
    ]);
    expect(stageOfStatus("dev_baseline")).toBe("baseline");
    expect(stageOfStatus("dev_build")).toBe("build");
    expect(stageOfStatus("dev_gate_design")).toBe("build");
    expect(stageOfStatus("dev_verify")).toBe("verify");
    expect(stageOfStatus("dev_gate_evidence")).toBe("verify");
    expect(stageOfStatus("dev_candidate")).toBe("verify");
    expect(stageOfStatus("dev_acceptance")).toBe("acceptance");
    expect(stageOfStatus("dev_release")).toBe("release");
    expect(stageOfStatus("dev_released")).toBe("release");
  });

  it("has no stage for a status outside the pipeline", () => {
    expect(stageOfStatus("todo")).toBeNull();
    expect(stageOfStatus("")).toBeNull();
  });

  it("lists every column once for the issue window", () => {
    expect([...DEV_PIPELINE_COLUMNS].sort()).toEqual(
      [...WORKFLOW.steps.map((s) => s.status_key)].sort(),
    );
  });
});

describe("stageStateOf", () => {
  it("reads a member column as waiting for a human", () => {
    expect(stageStateOf(WORKFLOW.steps[0], categoryOf)).toBe("waiting");
  });

  it("reads agent and squad columns as running", () => {
    expect(stageStateOf(WORKFLOW.steps[1], categoryOf)).toBe("running");
    expect(stageStateOf(WORKFLOW.steps[7], categoryOf)).toBe("running");
  });

  it("lets the done category win over the terminal column's agent handler", () => {
    expect(stageStateOf(WORKFLOW.steps[8], categoryOf)).toBe("done");
  });

  it("keeps a column nobody handles out of both running and waiting", () => {
    expect(stageStateOf(step("dev_build", { type: "none" }), categoryOf)).toBe("idle");
    expect(stageStateOf(undefined, categoryOf)).toBe("idle");
  });
});

describe("placeIssue", () => {
  it("places an issue in exactly one stage and one state", () => {
    expect(placeIssue(WORKFLOW, "dev_gate_evidence", categoryOf)).toEqual({
      stageKey: "verify",
      statusKey: "dev_gate_evidence",
      state: "waiting",
    });
  });

  it("returns null for a status outside the pipeline's columns", () => {
    expect(placeIssue(WORKFLOW, "todo", categoryOf)).toBeNull();
  });

  it("keeps an issue whose column the workflow no longer lists in its stage", () => {
    const trimmed: IssueWorkflow = {
      ...WORKFLOW,
      steps: WORKFLOW.steps.filter((s) => s.status_key !== "dev_build"),
    };
    expect(placeIssue(trimmed, "dev_build", categoryOf)).toEqual({
      stageKey: "build",
      statusKey: "dev_build",
      state: "idle",
    });
  });
});

describe("buildStageCounts", () => {
  it("counts every issue once, and never as both running and waiting", () => {
    const placements = [
      "dev_baseline",
      "dev_build",
      "dev_gate_design",
      "dev_verify",
      "dev_gate_evidence",
      "dev_candidate",
      "dev_acceptance",
      "dev_release",
      "dev_released",
    ].map((status) => placeIssue(WORKFLOW, status, categoryOf)!);

    const counts = buildStageCounts(placements);
    const byKey = Object.fromEntries(counts.map((c) => [c.key, c]));

    expect(counts.map((c) => c.key)).toEqual([
      "baseline",
      "build",
      "verify",
      "acceptance",
      "release",
    ]);
    expect(byKey.baseline).toMatchObject({ total: 1, waiting: 1, running: 0, done: 0 });
    expect(byKey.build).toMatchObject({ total: 2, running: 1, waiting: 1 });
    expect(byKey.verify).toMatchObject({ total: 3, running: 2, waiting: 1 });
    expect(byKey.acceptance).toMatchObject({ total: 1, waiting: 1 });
    expect(byKey.release).toMatchObject({ total: 2, running: 1, done: 1 });

    const counted = counts.reduce((sum, c) => sum + c.total, 0);
    expect(counted).toBe(placements.length);
    for (const stage of counts) {
      expect(stage.running + stage.waiting + stage.done + stage.idle).toBe(stage.total);
    }
  });

  it("reports every stage with zero counts when nothing is placed", () => {
    expect(buildStageCounts([])).toEqual(
      DEV_PIPELINE_STAGES.map((stage) => ({
        key: stage.key,
        total: 0,
        running: 0,
        waiting: 0,
        done: 0,
        idle: 0,
      })),
    );
  });
});
