import { describe, expect, it } from "vitest";
import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import type { WorkbenchDirectory } from "./workbench-types";
import {
  collabSetupFromWorkflow,
  findCollabWorkflow,
  flowFromWorkflow,
  handlerRefOf,
  isPermissionDenied,
  squadRoleOf,
  workflowHandlerPatch,
  workflowPosition,
} from "./workflow";

const STATUS_NAMES = {
  backlog: "待办池",
  todo: "待开始",
  research: "客户调研",
  materials: "材料确认",
  prd: "PRD 草案",
  ui_draft: "交互草案",
  done: "已完成",
  cancelled: "已取消",
} as const;

const SQUAD_ID = "squad-real";
const LEADER_ID = "agent-leader";
const PM_ID = "agent-pm";
const DESIGNER_ID = "agent-designer";
const REQUESTER_USER = "user-requester";
const REQUESTER_ROW = "member-requester";

function step(
  status_key: string,
  handler: IssueWorkflowStep["handler"],
  instructions = "",
): IssueWorkflowStep {
  return { status_key, handler, instructions };
}

function workflow(over: Partial<IssueWorkflow> = {}): IssueWorkflow {
  return {
    id: "wf-1",
    workspace_id: "ws-1",
    name: "需求流程",
    description: "",
    is_default: false,
    owner_id: "user-1",
    steps: [
      step("backlog", { type: "none" }),
      step("todo", { type: "none" }),
      step("research", { type: "member", id: REQUESTER_USER }, "人员完成客户访谈并整理纪要"),
      step("materials", { type: "member", id: REQUESTER_USER }, "人工确认材料可信"),
      step("prd", { type: "squad", id: SQUAD_ID }, "PRD 角色写 PRD 草案"),
      step("ui_draft", { type: "squad", id: SQUAD_ID }, "交互设计角色出交互草案"),
      step("done", { type: "none" }),
      step("cancelled", { type: "none" }),
    ],
    project_ids: [],
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    ...over,
  };
}

function directory(over: Partial<WorkbenchDirectory> = {}): WorkbenchDirectory {
  return {
    agents: [
      { id: LEADER_ID, name: "Leader" },
      { id: PM_ID, name: "ProductManager" },
      { id: DESIGNER_ID, name: "Designer" },
    ],
    members: [{ id: REQUESTER_ROW, name: "XHB", userId: REQUESTER_USER }],
    squads: [
      {
        id: SQUAD_ID,
        name: "产品调研与方案交付小队",
        leaderId: LEADER_ID,
        members: [
          { kind: "agent", id: LEADER_ID, role: "leader" },
          { kind: "agent", id: PM_ID, role: "ProductManager" },
          { kind: "agent", id: DESIGNER_ID, role: "Designer" },
          { kind: "member", id: REQUESTER_USER, role: "产品业务负责人" },
        ],
      },
    ],
    ...over,
  };
}

describe("findCollabWorkflow", () => {
  it("优先项目绑定的工作流，其次工作区配置的自定义工作流", () => {
    const own = workflow();
    const bound = workflow({ id: "wf-2", project_ids: ["project-1"] });
    expect(findCollabWorkflow([own, bound], "project-1")).toBe(bound);
    expect(findCollabWorkflow([own, bound], "project-2")).toBe(own);
    expect(findCollabWorkflow([own], null)).toBe(own);
  });

  it("工作区只有一条自定义工作流时按配置读取，不依赖名称", () => {
    const custom = workflow({ id: "wf-custom", name: "别的流程" });
    expect(findCollabWorkflow([custom], null)).toBe(custom);
    expect(findCollabWorkflow([custom], "project-unbound")).toBe(custom);
  });

  it("项目绑定的流程叫什么名字都用它", () => {
    const own = workflow();
    const renamed = workflow({ id: "wf-2", name: "产品调研与方案交付流程", project_ids: ["project-1"] });
    expect(findCollabWorkflow([own, renamed], "project-1")).toBe(renamed);
  });

  it("项目绑定了多个非默认流程时返回 null，页面如实说明", () => {
    const first = workflow({ id: "wf-1", name: "流程 A", project_ids: ["project-1"] });
    const second = workflow({ id: "wf-2", name: "流程 B", project_ids: ["project-1"] });
    expect(findCollabWorkflow([first, second], "project-1")).toBeNull();
  });

  it("没有自定义工作流时返回 null，不回退到 Default", () => {
    const other = workflow({ id: "wf-default", name: "Default", is_default: true });
    expect(findCollabWorkflow([other], null)).toBeNull();
    expect(findCollabWorkflow([other], "project-1")).toBeNull();
    expect(findCollabWorkflow([], "project-1")).toBeNull();
  });

  it("多条自定义工作流且项目未绑定时取配置顺序的第一条", () => {
    const first = workflow({ id: "wf-first", name: "流程 A" });
    const second = workflow({ id: "wf-second", name: "流程 B" });
    expect(findCollabWorkflow([first, second], "project-2")).toBe(first);
  });
});

describe("flowFromWorkflow", () => {
  it("按工作流列的顺序生成主链，并把材料确认识别为门禁", () => {
    const { config } = flowFromWorkflow(workflow(), STATUS_NAMES);
    expect(config.steps.map((entry) => [entry.order, entry.id, entry.title])).toEqual([
      [1, "research", "客户调研"],
      [2, "prd", "PRD 草案"],
      [3, "ui_draft", "交互草案"],
    ]);
    expect(config.gates).toEqual([
      {
        id: "materials",
        title: "材料确认",
        summary: "人工确认材料可信",
        afterStep: "research",
        unlocks: ["prd", "ui_draft"],
      },
    ]);
  });

  it("每一步的产出就是它自己的工位名，不补一份前端模板里的清单", () => {
    const { config } = flowFromWorkflow(workflow(), STATUS_NAMES);
    expect(config.steps.find((entry) => entry.id === "prd")?.expectedOutputs).toEqual(["PRD 草案"]);
  });

  it("每一步的 Handler 来自工作流本身", () => {
    const { config } = flowFromWorkflow(workflow(), STATUS_NAMES);
    expect(config.steps.map((entry) => entry.handler)).toEqual([
      { kind: "member", id: REQUESTER_USER },
      { kind: "squad", id: SQUAD_ID },
      { kind: "squad", id: SQUAD_ID },
    ]);
  });

  it("缺少 Handler 的列如实标记，不补默认执行者", () => {
    const noHandler = workflow({
      steps: workflow().steps.map((entry) =>
        entry.status_key === "prd" ? { ...entry, handler: { type: "none" } } : entry,
      ),
    });
    const flow = flowFromWorkflow(noHandler, STATUS_NAMES);
    expect(flow.unconfigured).toEqual(["prd"]);
    expect(flow.config.steps.find((entry) => entry.id === "prd")?.handler).toBeNull();
  });

  it("只有人员列、没有智能体列时没有门禁", () => {
    const humanOnly = workflow({
      steps: workflow().steps.map((entry) =>
        entry.status_key === "prd" || entry.status_key === "ui_draft"
          ? { ...entry, handler: { type: "member", id: REQUESTER_USER } }
          : entry,
      ),
    });
    expect(flowFromWorkflow(humanOnly, STATUS_NAMES).config.gates).toEqual([]);
  });

  it("先人员后人员的列是步骤，不是门禁", () => {
    const { config } = flowFromWorkflow(workflow(), STATUS_NAMES);
    expect(config.steps.map((entry) => entry.id)).not.toContain("materials");
  });
});

describe("collabSetupFromWorkflow", () => {
  it("绑定工作流指向的真实 Squad 与 Leader，不创建也不改写", () => {
    const setup = collabSetupFromWorkflow({
      workflow: workflow(),
      statusNames: STATUS_NAMES,
      directory: directory(),
      requesterUserId: REQUESTER_USER,
    });
    expect(setup.workflowId).toBe("wf-1");
    expect(setup.squad.squad).toEqual({ kind: "squad", id: SQUAD_ID });
    expect(setup.squad.roles.leader).toEqual({ kind: "agent", id: LEADER_ID });
    expect(setup.squad.humanInSquad).toBe(true);
    expect(setup.issues).toEqual([]);
  });

  it("装配后带上范围门禁：PRD 之后、交互草案之前", () => {
    const setup = collabSetupFromWorkflow({
      workflow: workflow(),
      statusNames: STATUS_NAMES,
      directory: directory(),
      requesterUserId: REQUESTER_USER,
    });
    expect(setup.config.gates.map((gate) => gate.id)).toEqual(["materials", "scope"]);
    expect(setup.config.gates.find((gate) => gate.id === "scope")).toMatchObject({
      title: "范围确认",
      afterStep: "prd",
      unlocks: ["ui_draft"],
    });
  });

  it("把工作流的成员 userId 归一成页面的人员行 id", () => {
    const setup = collabSetupFromWorkflow({
      workflow: workflow(),
      statusNames: STATUS_NAMES,
      directory: directory(),
      requesterUserId: REQUESTER_USER,
    });
    expect(setup.config.steps[0]?.handler).toEqual({ kind: "member", id: REQUESTER_ROW });
  });

  it("Squad 不存在时明确报告，不显示假 Leader", () => {
    const setup = collabSetupFromWorkflow({
      workflow: workflow(),
      statusNames: STATUS_NAMES,
      directory: directory({ squads: [] }),
      requesterUserId: null,
    });
    expect(setup.squad.squad).toBeNull();
    expect(setup.squad.roles.leader).toBeUndefined();
    expect(setup.issues).toEqual([
      "工作流步骤「PRD 草案」指向的 Squad 不存在或已归档",
      "工作流步骤「交互草案」指向的 Squad 不存在或已归档",
    ]);
  });

  it("Leader 不在工作区时报告缺少 Leader", () => {
    const setup = collabSetupFromWorkflow({
      workflow: workflow(),
      statusNames: STATUS_NAMES,
      directory: directory({
        agents: [{ id: PM_ID, name: "ProductManager" }],
      }),
      requesterUserId: null,
    });
    expect(setup.squad.squad).toBeNull();
    expect(setup.issues).toContain("Squad「产品调研与方案交付小队」没有可用的 Leader");
  });

  it("没有 Squad Handler 的流程不绑定假 Squad", () => {
    const humanOnly = workflow({
      steps: workflow().steps.map((entry) =>
        entry.status_key === "prd" || entry.status_key === "ui_draft"
          ? { ...entry, handler: { type: "none" } }
          : entry,
      ),
    });
    const setup = collabSetupFromWorkflow({
      workflow: humanOnly,
      statusNames: STATUS_NAMES,
      directory: directory(),
      requesterUserId: REQUESTER_USER,
    });
    expect(setup.squad.squad).toBeNull();
    expect(setup.issues).toEqual([
      "工作流步骤「PRD 草案」尚未配置 Handler",
      "工作流步骤「交互草案」尚未配置 Handler",
    ]);
  });

  it("线性研发流水线读成九个工位、九道门禁", () => {
    const names: Record<string, string> = {};
    const steps: IssueWorkflowStep[] = [];
    for (let number = 1; number <= 9; number += 1) {
      names[`station_${number}`] = `工位${number}`;
      names[`gate_${number}`] = `G${number} 确认`;
      steps.push(step(`station_${number}`, { type: "agent", id: `agent-${number}` }, `工位${number}的产出`));
      steps.push(step(`gate_${number}`, { type: "member", id: REQUESTER_USER }, `门禁${number}的检查项`));
    }
    names.released = "已发布";
    steps.push(step("released", { type: "agent", id: "agent-9" }, "已发布"));

    const { config } = flowFromWorkflow(workflow({ steps }), names);
    expect(config.steps.map((entry) => entry.id)).toEqual([
      "station_1",
      "station_2",
      "station_3",
      "station_4",
      "station_5",
      "station_6",
      "station_7",
      "station_8",
      "station_9",
      "released",
    ]);
    expect(config.gates.map((gate) => gate.id)).toEqual([
      "gate_1",
      "gate_2",
      "gate_3",
      "gate_4",
      "gate_5",
      "gate_6",
      "gate_7",
      "gate_8",
      "gate_9",
    ]);
    expect(config.gates[0]?.afterStep).toBe("station_1");
    expect(config.gates[0]?.unlocks[0]).toBe("station_2");
    expect(config.steps[0]?.summary).toBe("工位1的产出");
  });
});

describe("workflowHandlerPatch", () => {
  it("把页面选中的成员行换成工作流存储的 userId", () => {
    expect(workflowHandlerPatch({ kind: "member", id: REQUESTER_USER }, "说明")).toEqual({
      handler: { type: "member", id: REQUESTER_USER },
      instructions: "说明",
    });
  });

  it("清空 Handler 时同时清空说明", () => {
    expect(workflowHandlerPatch(null, "旧说明")).toEqual({
      handler: { type: "none" },
      instructions: "",
    });
  });
});

describe("workflowPosition", () => {
  const { config } = flowFromWorkflow(workflow(), STATUS_NAMES);

  it("需求项在某个步骤上时，之前的人工门禁都已通过", () => {
    expect(workflowPosition(config, "prd")).toEqual({
      currentStep: "prd",
      approvedGates: ["materials"],
    });
    expect(workflowPosition(config, "research")).toEqual({
      currentStep: "research",
      approvedGates: [],
    });
  });

  it("需求项停在门禁列时，流程等在那道门禁上", () => {
    expect(workflowPosition(config, "materials")).toEqual({
      currentStep: "research",
      approvedGates: [],
    });
  });

  it("状态不在流程里时返回 null，调用方保留已有标记", () => {
    expect(workflowPosition(config, "in_progress")).toBeNull();
    expect(workflowPosition(config, "done")).toBeNull();
    expect(workflowPosition(config, null)).toBeNull();
  });
});

describe("handlerRefOf", () => {
  it("只把具体对象当处理者，其余视为未配置", () => {
    expect(handlerRefOf({ type: "agent", id: "a" })).toEqual({ kind: "agent", id: "a" });
    expect(handlerRefOf({ type: "none" })).toBeNull();
    expect(handlerRefOf({ type: "creator" })).toBeNull();
    expect(handlerRefOf({ type: "squad", id: " " })).toBeNull();
  });
});

describe("squadRoleOf", () => {
  it("返回 Squad 名册里记录的角色原文", () => {
    expect(squadRoleOf(directory(), PM_ID)).toBe("ProductManager");
    expect(squadRoleOf(directory(), DESIGNER_ID)).toBe("Designer");
  });

  it("名册里没有这个人时返回 null，调用方不编造角色", () => {
    expect(squadRoleOf(directory(), "agent-unknown")).toBeNull();
    expect(squadRoleOf(directory({ squads: [] }), LEADER_ID)).toBeNull();
  });
});

describe("unified eight-stage workflow", () => {
  const UNIFIED_NAMES = {
    stage_1: "需求澄清/拆分(UED按需)",
    stage_2: "开发方案设计",
    stage_3: "开发/单元测试",
    stage_4: "业务测试",
    stage_5: "产物汇总（测试截图/修改文件清单/遗留问题）",
    stage_6: "人工审核",
    stage_7: "合并/上线",
    stage_8: "复盘(知识沉淀)",
  } as const;

  function eightStageWorkflow(): IssueWorkflow {
    return workflow({
      name: "线性研发流水线",
      steps: [
        step("stage_1", { type: "agent", id: "agent-1" }, "需求澄清与拆分"),
        step("stage_2", { type: "agent", id: "agent-2" }, "开发方案设计"),
        step("stage_3", { type: "agent", id: "agent-3" }, "开发与单元测试"),
        step("stage_4", { type: "agent", id: "agent-4" }, "业务测试"),
        step("stage_5", { type: "agent", id: "agent-5" }, "产物汇总"),
        step("stage_6", { type: "member", id: REQUESTER_USER }, "人工审核"),
        step("stage_7", { type: "agent", id: "agent-7" }, "合并发布"),
        step("stage_8", { type: "agent", id: "agent-8" }, "复盘沉淀"),
      ],
    });
  }

  it("以工作区配置的自定义流水线作为兜底流程", () => {
    const unified = eightStageWorkflow();
    expect(findCollabWorkflow([unified], null)).toBe(unified);
  });

  it("读成八个阶段卡，人工审核既是阶段卡又是门禁", () => {
    const { config } = flowFromWorkflow(eightStageWorkflow(), UNIFIED_NAMES);
    expect(config.steps.map((entry) => [entry.order, entry.id, entry.title])).toEqual([
      [1, "stage_1", "需求澄清/拆分(UED按需)"],
      [2, "stage_2", "开发方案设计"],
      [3, "stage_3", "开发/单元测试"],
      [4, "stage_4", "业务测试"],
      [5, "stage_5", "产物汇总（测试截图/修改文件清单/遗留问题）"],
      [6, "stage_6", "人工审核"],
      [7, "stage_7", "合并/上线"],
      [8, "stage_8", "复盘(知识沉淀)"],
    ]);
    expect(config.gates).toEqual([
      {
        id: "stage_6_review",
        title: "人工审核",
        summary: "人工审核",
        afterStep: "stage_6",
        unlocks: ["stage_7", "stage_8"],
      },
    ]);
  });

  it("站在人工审核上时门禁尚未通过，进入合并上线后门禁已在之前通过", () => {
    const { config } = flowFromWorkflow(eightStageWorkflow(), UNIFIED_NAMES);
    expect(workflowPosition(config, "stage_6")).toEqual({
      currentStep: "stage_6",
      approvedGates: [],
    });
    expect(workflowPosition(config, "stage_7")).toEqual({
      currentStep: "stage_7",
      approvedGates: ["stage_6_review"],
    });
  });
});

describe("v1.1 eight-column workflow", () => {
  const V11_NAMES = {
    backlog: "Backlog",
    design_spec: "Design / Spec",
    ready: "Ready",
    in_progress: "In Progress",
    code_review: "Code Review",
    biz_audit: "Biz Audit",
    ready_to_release: "Ready to Release",
    released: "Released",
  } as const;

  function v11Workflow(): IssueWorkflow {
    return workflow({
      steps: [
        step("backlog", { type: "none" }),
        step("design_spec", { type: "agent", id: "agent-tech-lead" }, "输出技术方案"),
        step("ready", { type: "agent", id: "agent-tech-lead" }, "检查前置依赖"),
        step("in_progress", { type: "agent", id: "agent-engineer" }, "推送特性分支"),
        step("code_review", { type: "agent", id: "agent-reviewer" }, "AI 质检"),
        step("biz_audit", { type: "member", id: REQUESTER_USER }, "人工业务审核"),
        step("ready_to_release", { type: "agent", id: "agent-integrator" }, "建 PR 合并集成分支"),
        step("released", { type: "agent", id: "agent-integrator" }, "统一上线"),
      ],
    });
  }

  it("读成七个中间阶段卡，业务审核既是阶段卡又是门禁", () => {
    const { config } = flowFromWorkflow(v11Workflow(), V11_NAMES);
    expect(config.steps.map((entry) => [entry.order, entry.id, entry.title])).toEqual([
      [1, "design_spec", "Design / Spec"],
      [2, "ready", "Ready"],
      [3, "in_progress", "In Progress"],
      [4, "code_review", "Code Review"],
      [5, "biz_audit", "Biz Audit"],
      [6, "ready_to_release", "Ready to Release"],
      [7, "released", "Released"],
    ]);
    expect(config.gates).toEqual([
      {
        id: "biz_audit_review",
        title: "Biz Audit",
        summary: "人工业务审核",
        afterStep: "biz_audit",
        unlocks: ["ready_to_release", "released"],
      },
    ]);
  });

  it("站在业务审核上时门禁尚未通过，进入待发布后门禁已在之前通过", () => {
    const { config } = flowFromWorkflow(v11Workflow(), V11_NAMES);
    expect(workflowPosition(config, "biz_audit")).toEqual({
      currentStep: "biz_audit",
      approvedGates: [],
    });
    expect(workflowPosition(config, "ready_to_release")).toEqual({
      currentStep: "ready_to_release",
      approvedGates: ["biz_audit_review"],
    });
  });
});

describe("linear six-stage workflow", () => {
  const LINEAR_NAMES = {
    flow_design: "方案设计",
    flow_dev: "开发",
    stage_4: "业务测试",
    flow_review: "审核",
    flow_merge: "代码合并",
  } as const;

  function linearWorkflow(): IssueWorkflow {
    return workflow({
      name: "线性研发流水线",
      project_ids: ["project-linear"],
      steps: [
        step("todo", { type: "none" }),
        step("flow_design", { type: "agent", id: "agent-design" }, "输出方案"),
        step("flow_dev", { type: "agent", id: "agent-dev" }, "实现代码"),
        step("stage_4", { type: "agent", id: "agent-test" }, "执行测试"),
        step("flow_review", { type: "member", id: REQUESTER_USER }, "人工审核"),
        step("flow_merge", { type: "agent", id: "agent-merge" }, "完成合并"),
        step("done", { type: "none" }),
        step("cancelled", { type: "none" }),
      ],
    });
  }

  it("项目绑定的自定义流水线优先，其次用工作区配置的流水线兜底", () => {
    const linear = linearWorkflow();
    expect(findCollabWorkflow([linear], "project-linear")).toBe(linear);
    expect(findCollabWorkflow([linear], null)).toBe(linear);
  });

  it("读成五个中间阶段卡，审核既是阶段卡又是门禁", () => {
    const { config } = flowFromWorkflow(linearWorkflow(), LINEAR_NAMES);
    expect(config.steps.map((entry) => [entry.order, entry.id, entry.title])).toEqual([
      [1, "flow_design", "方案设计"],
      [2, "flow_dev", "开发"],
      [3, "stage_4", "业务测试"],
      [4, "flow_review", "审核"],
      [5, "flow_merge", "代码合并"],
    ]);
    expect(config.gates).toEqual([
      {
        id: "flow_review_review",
        title: "审核",
        summary: "人工审核",
        afterStep: "flow_review",
        unlocks: ["flow_merge"],
      },
    ]);
  });
});

describe("isPermissionDenied", () => {
  it("只把 403 当作权限不足，其余错误走通用失败状态", () => {
    expect(isPermissionDenied(Object.assign(new Error("forbidden"), { status: 403 }))).toBe(true);
    expect(isPermissionDenied(Object.assign(new Error("boom"), { status: 500 }))).toBe(false);
    expect(isPermissionDenied(new Error("network"))).toBe(false);
    expect(isPermissionDenied(null)).toBe(false);
  });
});
