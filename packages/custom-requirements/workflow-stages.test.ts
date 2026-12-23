import { describe, expect, it } from "vitest";
import {
  CHANNEL_WORKFLOWS,
  GATE_CHECKLISTS,
  LIFECYCLE_STATUS_KEYS,
  LIGHTWEIGHT_CHANNEL_WORKFLOW,
  STANDARD_CHANNEL_WORKFLOW,
  WORKBENCH_STAGES,
  WORKBENCH_STAGE_BY_STATUS_KEY,
  isLifecycleStatusKey,
  mapChannelWorkflows,
  mapWorkflowToStages,
  parseInstructionChecklist,
  returnTargetStatusKey,
  returnTargetsBefore,
  stageMappingRows,
  stageOfStatusKey,
  type WorkflowLike,
} from "./workflow-stages";

function workflow(steps: WorkflowLike["steps"]): WorkflowLike {
  return { name: "样例流程", steps };
}

describe("fixed seven workbench stages", () => {
  it("uses the MULT-144 order, titles and expected products", () => {
    expect(WORKBENCH_STAGES.map((stage) => [stage.order, stage.id, stage.title])).toEqual([
      [1, "analysis", "需求分析/拆分"],
      [2, "design", "开发方案设计"],
      [3, "develop", "开发"],
      [4, "test", "业务测试"],
      [5, "review", "人工审核"],
      [6, "release", "打回或者合并上线"],
      [7, "retro", "复盘"],
    ]);
    expect(WORKBENCH_STAGES[0]?.fixedHandler).toBe("Mika");
    expect(WORKBENCH_STAGES[0]?.expected).toContain("拆分出的需求任务清单");
    expect(WORKBENCH_STAGES[4]?.expected).toContain("人工通过或打回");
    expect(WORKBENCH_STAGES[5]?.expected).toContain("MR 列表与合并状态");
    expect(WORKBENCH_STAGES[6]?.expected).toContain("复盘纪要");
  });

  it("maps every station/gate spine key explicitly", () => {
    expect(stageOfStatusKey("station_1")).toBe("analysis");
    expect(stageOfStatusKey("gate_1")).toBe("analysis");
    expect(stageOfStatusKey("station_2")).toBe("analysis");
    expect(stageOfStatusKey("gate_2")).toBe("analysis");
    expect(stageOfStatusKey("station_3")).toBe("design");
    expect(stageOfStatusKey("gate_3")).toBe("design");
    expect(stageOfStatusKey("station_4")).toBe("design");
    expect(stageOfStatusKey("gate_4")).toBe("design");
    expect(stageOfStatusKey("station_5")).toBe("design");
    expect(stageOfStatusKey("gate_5")).toBe("design");
    expect(stageOfStatusKey("station_6")).toBe("design");
    expect(stageOfStatusKey("gate_6")).toBe("design");
    expect(stageOfStatusKey("station_7")).toBe("develop");
    expect(stageOfStatusKey("gate_7")).toBe("develop");
    expect(stageOfStatusKey("station_8")).toBe("test");
    expect(stageOfStatusKey("gate_8")).toBe("review");
    expect(stageOfStatusKey("station_9")).toBe("release");
    expect(stageOfStatusKey("gate_9")).toBe("release");
    expect(stageOfStatusKey("released")).toBe("release");
    expect(stageOfStatusKey("archive_summary")).toBe("retro");
    expect(stageOfStatusKey("archive_confirm")).toBe("retro");
    expect(stageOfStatusKey("archived")).toBe("retro");
  });

  it("whitelists lifecycle statuses so they never occupy a stage slot", () => {
    for (const key of ["backlog", "todo", "cancelled", "done"]) {
      expect(isLifecycleStatusKey(key)).toBe(true);
      expect(stageOfStatusKey(key)).toBeNull();
      expect(stageOfStatusKey(` ${key} `)).toBeNull();
    }
    expect(stageOfStatusKey("station_unknown")).toBeNull();
    expect(stageOfStatusKey(null)).toBeNull();

    const mapped = mapWorkflowToStages(
      workflow([
        { status_key: "backlog", handler: { type: "none" } },
        { status_key: "todo", handler: { type: "none" } },
        { status_key: "station_1", handler: { type: "agent", id: "agent-1" } },
        { status_key: "cancelled", handler: { type: "none" } },
        { status_key: "done", handler: { type: "none" } },
        { status_key: "station_7", handler: { type: "agent", id: "agent-7" } },
      ]),
    );
    expect(mapped.stages).toHaveLength(7);
    expect(mapped.stages.map((view) => view.stage.id)).toEqual(
      WORKBENCH_STAGES.map((stage) => stage.id),
    );
    expect(mapped.ignoredLifecycleKeys).toEqual(["backlog", "todo", "cancelled", "done"]);
    expect(mapped.unknownStatusKeys).toEqual([]);
    const mappedKeys = mapped.stages.flatMap((view) => view.stepKeys);
    for (const key of LIFECYCLE_STATUS_KEYS) expect(mappedKeys).not.toContain(key);
    expect(mappedKeys).toEqual(["station_1", "station_7"]);
  });
});

describe("standard and lightweight channels share one mapping entry", () => {
  it("both output the same fixed seven stages from explicit mapping", () => {
    const { standard, lightweight } = mapChannelWorkflows();
    for (const mapped of [standard, lightweight]) {
      expect(mapped.stages).toHaveLength(7);
      expect(mapped.stages.map((view) => [view.stage.order, view.stage.id, view.stage.title])).toEqual(
        WORKBENCH_STAGES.map((stage) => [stage.order, stage.id, stage.title]),
      );
      expect(mapped.unknownStatusKeys).toEqual([]);
    }
    expect(standard.channel).toBe("standard");
    expect(lightweight.channel).toBe("lightweight");
    expect(standard.workflowName).toBe(STANDARD_CHANNEL_WORKFLOW.workflow.name);
    expect(lightweight.workflowName).toBe(LIGHTWEIGHT_CHANNEL_WORKFLOW.workflow.name);
  });

  it("keeps every step key inside the existing spine vocabulary in both channels", () => {
    const allowed = new Set([...Object.keys(WORKBENCH_STAGE_BY_STATUS_KEY), ...LIFECYCLE_STATUS_KEYS]);
    for (const config of CHANNEL_WORKFLOWS) {
      for (const step of config.workflow.steps) {
        expect(allowed.has(step.status_key)).toBe(true);
      }
    }
    const lightweightKeys = LIGHTWEIGHT_CHANNEL_WORKFLOW.workflow.steps.map((step) => step.status_key);
    expect(lightweightKeys).toEqual([
      "todo",
      "station_1",
      "gate_4",
      "station_7",
      "station_8",
      "gate_8",
      "station_9",
      "archive_confirm",
      "cancelled",
    ]);
    const lightweightMapped = mapWorkflowToStages(LIGHTWEIGHT_CHANNEL_WORKFLOW.workflow, {
      channel: "lightweight",
    });
    expect(lightweightMapped.stages.every((view) => !view.isEmpty)).toBe(true);
    expect(lightweightMapped.ignoredLifecycleKeys).toEqual(["todo", "cancelled"]);
  });

  it("gives the lightweight channel one merged G3/G4 design confirmation", () => {
    const mapped = mapWorkflowToStages(LIGHTWEIGHT_CHANNEL_WORKFLOW.workflow, {
      channel: "lightweight",
      currentStep: "gate_4",
    });
    const design = mapped.stages.find((view) => view.stage.id === "design");
    expect(design?.stepKeys).toEqual(["gate_4"]);
    const gate = design?.gates[0];
    expect(gate).toMatchObject({
      key: "gate_4",
      title: "合并设计确认（PRD + 设计）",
      numberLabel: "G4",
      canDecide: true,
      canApprove: true,
      canReturn: true,
    });
    expect(gate?.checklist).toHaveLength(2);
    expect(gate?.checklist.join(" ")).toContain("PRD");
    expect(gate?.checklist.join(" ")).toContain("UED");

    // Legacy stubs without instruction bullets still expose both G3 and G4 checklists.
    const noInstructions = mapWorkflowToStages(
      workflow([
        {
          status_key: "gate_4",
          title: "G3/G4 合并设计确认",
          handler: { type: "member", id: "member-1" },
        },
      ]),
      { currentStep: "gate_4" },
    );
    const merged = noInstructions.stages.find((view) => view.stage.id === "design")?.gates[0];
    expect(merged?.checklist).toEqual([
      ...GATE_CHECKLISTS[3]!.checklist,
      ...GATE_CHECKLISTS[4]!.checklist,
    ]);
  });

  it("exposes a mapping table for both channels", () => {
    const { standard, lightweight } = mapChannelWorkflows();
    const standardRows = stageMappingRows(standard);
    expect(standardRows.find((row) => row.statusKey === "station_7")).toMatchObject({
      stageId: "develop",
      stageTitle: "开发",
      handlerKind: "agent",
    });
    expect(standardRows.find((row) => row.statusKey === "gate_8")).toMatchObject({
      stageId: "review",
      stageTitle: "人工审核",
      handlerKind: "member",
    });
    const lightweightRows = stageMappingRows(lightweight);
    expect(lightweightRows.map((row) => [row.statusKey, row.stageId])).toEqual([
      ["station_1", "analysis"],
      ["gate_4", "design"],
      ["station_7", "develop"],
      ["station_8", "test"],
      ["gate_8", "review"],
      ["station_9", "release"],
      ["archive_confirm", "retro"],
    ]);
  });
});

describe("folded human gates and action visibility", () => {
  const adjacent = workflow([
    { status_key: "station_1", handler: { type: "agent", id: "agent-1" } },
    { status_key: "gate_4", handler: { type: "member", id: "member-1" } },
    { status_key: "spec_review", handler: { type: "member", id: "member-1" } },
    { status_key: "biz_audit", handler: { type: "member", id: "member-2" } },
    { status_key: "station_9", handler: { type: "agent", id: "agent-9" } },
  ]);

  it("folds adjacent human points into 人工审核 with distinct G numbers and checklists", () => {
    const mapped = mapWorkflowToStages(adjacent, { currentStep: "spec_review" });
    const review = mapped.stages.find((view) => view.stage.id === "review")!;
    expect(review.foldedGates).toBe(true);
    expect(review.gates).toHaveLength(2);
    expect(review.gates.map((gate) => gate.numberLabel)).toEqual(["G5", "G8"]);
    expect(review.gates.map((gate) => gate.key)).toEqual(["spec_review", "biz_audit"]);
    expect(review.gates[0]?.checklist.length).toBeGreaterThan(0);
    expect(review.gates[1]?.checklist.length).toBeGreaterThan(0);
    expect(review.gates[0]?.checklist).not.toEqual(review.gates[1]?.checklist);
    expect(review.gates[0]).toMatchObject({ active: true, canDecide: true });
    expect(review.gates[1]).toMatchObject({ active: false, canDecide: false });
    expect(mapped.activeGate?.key).toBe("spec_review");
    expect(mapped.activeStageId).toBe("review");
  });

  it("keeps workflow gate labels unique and outside G when there is no canonical gate", () => {
    const mapped = mapWorkflowToStages(
      workflow([
        { status_key: "gate_3", handler: { type: "member", id: "member-1" } },
        { status_key: "design_spec", handler: { type: "member", id: "member-1" } },
        { status_key: "gate_5", handler: { type: "member", id: "member-1" } },
        { status_key: "spec_review", handler: { type: "member", id: "member-2" } },
        { status_key: "archive_confirm", handler: { type: "member", id: "member-2" } },
      ]),
    );
    const gates = mapped.stages.flatMap((view) => view.gates);
    const labels = gates.map((gate) => gate.numberLabel);
    expect(labels).toEqual(["G3", "H1", "G5", "H2", "H3"]);
    expect(new Set(labels).size).toBe(labels.length);
    expect(gates.find((gate) => gate.key === "design_spec")).toMatchObject({
      number: null,
      numberLabel: "H1",
    });
    expect(gates.find((gate) => gate.key === "gate_3")).toMatchObject({
      number: 3,
      numberLabel: "G3",
    });
    // A non-canonical step must never borrow an occupied G number.
    expect(gates.find((gate) => gate.key === "archive_confirm")?.numberLabel).not.toMatch(/^G\d+$/);
    for (const config of CHANNEL_WORKFLOWS) {
      const channelGates = mapWorkflowToStages(config.workflow).stages.flatMap(
        (view) => view.gates,
      );
      const channelLabels = channelGates.map((gate) => gate.numberLabel);
      expect(new Set(channelLabels).size).toBe(channelLabels.length);
    }
  });

  it("switches the actionable gate to whichever member step is current", () => {
    const mapped = mapWorkflowToStages(adjacent, { currentStep: "biz_audit" });
    const review = mapped.stages.find((view) => view.stage.id === "review")!;
    expect(review.gates.map((gate) => gate.canDecide)).toEqual([false, true]);
    expect(mapped.activeGate?.key).toBe("biz_audit");
  });

  it("never renders approve/return on an AI step", () => {
    const aiAtReview = workflow([
      { status_key: "station_1", handler: { type: "agent", id: "agent-1" } },
      { status_key: "biz_audit", handler: { type: "agent", id: "agent-ai" } },
    ]);
    const mapped = mapWorkflowToStages(aiAtReview, { currentStep: "biz_audit" });
    const review = mapped.stages.find((view) => view.stage.id === "review")!;
    expect(review.steps).toHaveLength(1);
    expect(review.steps[0]).toMatchObject({
      statusKey: "biz_audit",
      handlerKind: "agent",
      handlerIsMember: false,
      active: true,
    });
    expect(review.gates).toEqual([]);
    expect(mapped.activeGate).toBeNull();
    expect(mapped.activeStageId).toBe("review");

    const mappedAtAiStation = mapWorkflowToStages(
      workflow([
        { status_key: "gate_8", handler: { type: "member", id: "member-1" } },
        { status_key: "station_2", handler: { type: "agent", id: "agent-2" } },
      ]),
      { currentStep: "station_2" },
    );
    expect(
      mappedAtAiStation.stages.flatMap((view) => view.gates).every((gate) => !gate.canDecide),
    ).toBe(true);
    expect(mappedAtAiStation.activeGate).toBeNull();
  });

  it("marks approved and returned gates while keeping decisions on the active member step", () => {
    const mapped = mapWorkflowToStages(
      workflow([
        { status_key: "gate_4", handler: { type: "member", id: "member-1" } },
        { status_key: "gate_8", handler: { type: "member", id: "member-1" } },
      ]),
      {
        currentStep: "gate_8",
        approvedGates: ["gate_4"],
        returnedSteps: ["gate_8"],
      },
    );
    const gates = mapped.stages.flatMap((view) => view.gates);
    expect(gates.find((gate) => gate.key === "gate_4")).toMatchObject({
      approved: true,
      returned: false,
      canDecide: false,
    });
    expect(gates.find((gate) => gate.key === "gate_8")).toMatchObject({
      approved: false,
      returned: true,
      canDecide: true,
    });
  });
});

describe("returns to an earlier workflow column", () => {
  it("returns a real earlier status key in both channels", () => {
    const { standard, lightweight } = mapChannelWorkflows();
    expect(returnTargetStatusKey(standard, "review", "develop")).toBe("station_7");
    expect(returnTargetStatusKey(standard, "review", "test")).toBe("station_8");
    expect(returnTargetStatusKey(standard, "review", "design")).toBe("station_3");
    expect(returnTargetStatusKey(lightweight, "review", "design")).toBe("gate_4");
    expect(returnTargetStatusKey(lightweight, "review", "develop")).toBe("station_7");
    expect(returnTargetStatusKey(lightweight, "release", "review")).toBe("gate_8");
    expect(returnTargetStatusKey(lightweight, "design", "review")).toBeNull();
    expect(returnTargetStatusKey(lightweight, "review", "review")).toBeNull();

    const targets = returnTargetsBefore(lightweight, "review");
    expect(targets.map((target) => target.stageId)).toEqual(["analysis", "design", "develop", "test"]);
    expect(targets.every((target) => target.statusKey.length > 0)).toBe(true);
  });
});

describe("instruction checklist parsing", () => {
  it("extracts bullet and numbered checklist lines", () => {
    expect(
      parseInstructionChecklist("说明：\n- 检查一\n* 检查二\n1. 检查三\n普通文字"),
    ).toEqual(["检查一", "检查二", "检查三"]);
    expect(parseInstructionChecklist("")).toEqual([]);
  });
});

describe("MULT-237 linear pipeline stage mapping", () => {
  it("maps every linear status key onto a fixed stage", () => {
    expect(stageOfStatusKey("flow_design")).toBe("design");
    expect(stageOfStatusKey("flow_design_review")).toBe("design");
    expect(stageOfStatusKey("station_7")).toBe("develop");
    expect(stageOfStatusKey("stage_4")).toBe("test");
    expect(stageOfStatusKey("flow_review")).toBe("review");
    expect(stageOfStatusKey("flow_merge")).toBe("release");
    // Lifecycle keys stay outside the stage mapping.
    expect(stageOfStatusKey("todo")).toBeNull();
    expect(stageOfStatusKey("done")).toBeNull();
    expect(stageOfStatusKey("cancelled")).toBeNull();
  });
});
