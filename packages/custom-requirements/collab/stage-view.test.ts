import { describe, expect, it } from "vitest";
import type { FlowConfig, FlowStep, RunFacts, RunTaskFact } from "./contract";
import { projectCollabGraph } from "./projection";
import {
  STAGE_VIEW_DEFS,
  returnTargetStages,
  returnTargetStepId,
  stageHandlerOf,
  stageViewStates,
  viewOfStep,
  viewStepIds,
  type StageViewInput,
} from "./stage-view";
import type { WorkbenchDirectory } from "./workbench-types";

const NAMES = {
  stage_1: "需求澄清/拆分(UED按需)",
  stage_2: "开发方案设计",
  stage_3: "开发/单元测试",
  stage_4: "业务测试",
  stage_5: "产物汇总（测试截图/修改文件清单/遗留问题）",
  stage_6: "人工审核",
  stage_7: "合并/上线",
  stage_8: "复盘(知识沉淀)",
};

const AGENT_IDS = [
  "agent-clarifier",
  "agent-architect",
  "agent-developer",
  "agent-tester",
  "agent-archivist",
  "member-1",
  "agent-releaser",
  "agent-archivist",
];

function stage(index: number, handler: FlowStep["handler"]): FlowStep {
  return {
    id: `stage_${index}`,
    order: index,
    title: NAMES[`stage_${index}` as keyof typeof NAMES]!,
    summary: "",
    handler,
    role: null,
    expectedOutputs: [],
    assistants: [],
  };
}

function unifiedConfig(overrides: Partial<Record<number, FlowStep["handler"]>> = {}): FlowConfig {
  return {
    steps: AGENT_IDS.map((id, index) =>
      stage(
        index + 1,
        overrides[index + 1] !== undefined
          ? overrides[index + 1]!
          : index === 5
            ? { kind: "member", id: "member-1" }
            : { kind: "agent", id },
      ),
    ),
    gates: [
      {
        id: "stage_6_review",
        title: "人工审核",
        summary: "",
        afterStep: "stage_6",
        unlocks: ["stage_7", "stage_8"],
      },
    ],
  };
}

const DIRECTORY: WorkbenchDirectory = {
  agents: [
    { id: "agent-clarifier", name: "Clarifier" },
    { id: "agent-architect", name: "Architect" },
    { id: "agent-developer", name: "Engineer" },
    { id: "agent-tester", name: "Tester" },
    { id: "agent-archivist", name: "Archivist" },
    { id: "agent-releaser", name: "Releaser" },
    { id: "agent-lead", name: "TechLead" },
  ],
  members: [{ id: "member-1", name: "张三", userId: "user-1" }],
  squads: [{ id: "squad-1", name: "需求小队", leaderId: "agent-lead", members: [] }],
};

function world(config: FlowConfig, factsPatch: Partial<RunFacts> = {}) {
  const facts: RunFacts = {
    currentStep: null,
    approvedGates: [],
    acceptedSteps: [],
    tasks: [],
    returns: [],
    artifacts: [],
    ...factsPatch,
  };
  const snapshot = {
    config,
    squad: null,
    facts,
    handoffs: [],
    taskLinks: {},
    docHref: () => null,
  };
  const graph = projectCollabGraph(snapshot);
  const input: StageViewInput = {
    config,
    graph,
    facts,
    directory: DIRECTORY,
    mikaName: "Mika",
    hasAnalysis: false,
    handedOff: false,
  };
  return { facts, snapshot, graph, input };
}

function runningTask(stepId: string, targetId: string): RunTaskFact {
  return {
    record: {
      dispatch_key: `${stepId}.${targetId}`,
      parent_issue_id: "root",
      child_issue_id: "child-1",
      source_step: stepId,
      target: { kind: "agent", id: targetId },
      stage: 1,
      start_mode: "now",
      status: "created",
    },
    title: "任务",
    issueStatus: "in_progress",
    issueCategory: "started",
    run: { task_id: "t1", status: "running" },
    dispatchedBy: null,
  };
}

describe("fixed seven-stage view", () => {
  it("严格呈现固定 7 阶段标题与顺序", () => {
    expect(STAGE_VIEW_DEFS.map((def) => `${def.order}. ${def.title}`)).toEqual([
      "1. 需求分析/拆分",
      "2. 开发方案设计",
      "3. 开发",
      "4. 业务测试",
      "5. 人工审核",
      "6. 打回或者合并上线",
      "7. 复盘",
    ]);
  });

  it("把真实统一研发流水线 8 阶段显式映射为 7 个可见阶段", () => {
    const mapping = viewStepIds(unifiedConfig());
    expect(mapping).toEqual({
      analysis: ["stage_1"],
      design: ["stage_2"],
      develop: ["stage_3"],
      test: ["stage_4"],
      review: ["stage_5", "stage_6"],
      release: ["stage_7"],
      retro: ["stage_8"],
    });
    expect(viewOfStep(mapping, "stage_6")).toBe("review");
    expect(viewOfStep(mapping, "stage_8")).toBe("retro");
    expect(viewOfStep(mapping, "unknown")).toBeNull();
    expect(viewOfStep(mapping, null)).toBeNull();
  });

  it("其他工作流按真实阶段顺序回退映射，仍为 7 个阶段", () => {
    const steps = ["a", "b", "c", "d", "e", "f", "g"].map((id, index) => ({
      ...stage(index + 1, { kind: "agent", id: `agent-${id}` }),
      id,
    }));
    expect(viewStepIds({ steps, gates: [] })).toEqual({
      analysis: ["a"],
      design: ["b"],
      develop: ["c"],
      test: ["d"],
      review: ["e"],
      release: ["f"],
      retro: ["g"],
    });
    const nine = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"].map((id, index) => ({
      ...stage(index + 1, { kind: "agent", id: `agent-${id}` }),
      id,
    }));
    expect(viewStepIds({ steps: nine, gates: [] })).toMatchObject({
      analysis: ["s1"],
      design: ["s2"],
      develop: ["s3"],
      test: ["s4"],
      review: ["s5", "s6", "s7"],
      release: ["s8"],
      retro: ["s9"],
    });
    expect(viewStepIds({ steps: [], gates: [] })).toEqual({
      analysis: [],
      design: [],
      develop: [],
      test: [],
      review: [],
      release: [],
      retro: [],
    });
  });

  it("阶段处理者：阶段 1 固定为 Mika，阶段 2-7 来自同一份真实工作流配置", () => {
    const config = unifiedConfig();
    expect(stageHandlerOf("analysis", config, DIRECTORY, "Mika")).toMatchObject({ kind: "mika", label: "Mika" });
    expect(stageHandlerOf("analysis", config, DIRECTORY, null).label).toBe("Mika");
    expect(stageHandlerOf("design", config, DIRECTORY, "Mika")).toMatchObject({ kind: "agent", label: "Architect（智能体）" });
    expect(stageHandlerOf("develop", config, DIRECTORY, null).label).toBe("Engineer（智能体）");
    expect(stageHandlerOf("test", config, DIRECTORY, null).label).toBe("Tester（智能体）");
    // 人工审核优先使用人工处理者，而不是产物汇总阶段的智能体。
    expect(stageHandlerOf("review", config, DIRECTORY, null)).toMatchObject({ kind: "member", label: "张三（人员）" });
    expect(stageHandlerOf("release", config, DIRECTORY, null).label).toBe("Releaser（智能体）");
    expect(stageHandlerOf("retro", config, DIRECTORY, null).label).toBe("Archivist（智能体）");
    expect(stageHandlerOf("design", unifiedConfig({ 2: null }), DIRECTORY, null)).toMatchObject({
      kind: "none",
      label: "未配置处理者",
    });
  });

  it("阶段 2 为小队时展示 Squad 与 Leader", () => {
    const config = unifiedConfig({ 2: { kind: "squad", id: "squad-1" } });
    expect(stageHandlerOf("design", config, DIRECTORY, null).label).toBe("需求小队（Squad · Leader：TechLead）");
  });

  it("状态小角标来自真实工作流、门禁、运行与退回事实：未开始", () => {
    const { input } = world(unifiedConfig());
    const states = stageViewStates(input);
    expect(states.map((state) => state.status)).toEqual([
      "not_started",
      "not_started",
      "not_started",
      "not_started",
      "not_started",
      "not_started",
      "not_started",
    ]);
    expect(states[0]?.statusLabel).toBe("未开始");
  });

  it("分析包存在或已交接时阶段 1 状态真实变化；阶段 3 运行中为进行中", () => {
    const config = unifiedConfig();
    const analyzing = world(config, { currentStep: null });
    expect(stageViewStates({ ...analyzing.input, hasAnalysis: true })[0]).toMatchObject({
      status: "in_progress",
      statusLabel: "进行中",
    });
    expect(stageViewStates({ ...analyzing.input, hasAnalysis: true, handedOff: true })[0]).toMatchObject({
      status: "done",
      statusLabel: "完成",
    });

    const running = world(config, {
      currentStep: "stage_3",
      tasks: [runningTask("stage_3", "agent-developer")],
    });
    const states = stageViewStates(running.input);
    expect(states[0]?.status).toBe("done");
    expect(states[2]).toMatchObject({ id: "develop", status: "in_progress", statusLabel: "进行中" });
    expect(states[1]?.status).toBe("not_started");
  });

  it("到达人工审核阶段时状态为待审核，门禁通过后为完成", () => {
    const config = unifiedConfig();
    const waiting = world(config, { currentStep: "stage_6" });
    const waitingStates = stageViewStates(waiting.input);
    expect(waitingStates[4]).toMatchObject({
      id: "review",
      status: "pending_review",
      statusLabel: "待审核",
    });
    expect(waitingStates[4]?.gateIds).toEqual(["stage_6_review"]);

    const approved = world(config, {
      currentStep: "stage_6",
      approvedGates: ["stage_6_review"],
    });
    expect(stageViewStates(approved.input)[4]?.status).toBe("done");
  });

  it("打回后目标阶段显示已打回，阶段 6 打回/合并上线与阶段 7 复盘可映射", () => {
    const config = unifiedConfig();
    const returned = world(config, {
      currentStep: "stage_3",
      returns: [{ fromStep: "stage_6", toStep: "stage_3", open: true }],
    });
    const states = stageViewStates(returned.input);
    expect(states[2]).toMatchObject({ id: "develop", status: "returned", statusLabel: "已打回" });

    const releasing = world(config, {
      currentStep: "stage_7",
      tasks: [{ ...runningTask("stage_7", "agent-releaser"), run: { task_id: "t7", status: "running" } }],
    });
    expect(stageViewStates(releasing.input)[5]).toMatchObject({ id: "release", status: "in_progress" });

    const retro = world(config, {
      currentStep: "stage_8",
      tasks: [{ ...runningTask("stage_8", "agent-archivist"), run: { task_id: "t8", status: "running" } }],
    });
    expect(stageViewStates(retro.input)[6]).toMatchObject({ id: "retro", status: "in_progress" });
  });

  it("打回目标与回退阶段：审核可退回前四个阶段；阶段 6 还可退回人工审核", () => {
    expect(returnTargetStages("review").map((def) => def.id)).toEqual(["analysis", "design", "develop", "test"]);
    expect(returnTargetStages("release").map((def) => def.id)).toEqual(["analysis", "design", "develop", "test", "review"]);
    const config = unifiedConfig();
    expect(returnTargetStepId(config, "analysis")).toBe("stage_1");
    expect(returnTargetStepId(config, "design")).toBe("stage_2");
    expect(returnTargetStepId(config, "develop")).toBe("stage_3");
    expect(returnTargetStepId(config, "test")).toBe("stage_4");
    expect(returnTargetStepId(config, "review")).toBe("stage_5");
  });
});
