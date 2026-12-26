/**
 * MULT-148: the explicit mapping between workflow status keys and the
 * workbench's fixed seven stages. Pure data and selectors only; nothing here
 * calls the platform or writes workflow state.
 *
 * The status spine is `station_1 … station_9 / gate_1 … gate_9` plus the
 * archive columns. Both the standard channel and the lightweight channel use
 * a subset of that spine and go through `mapWorkflowToStages`; lifecycle
 * statuses are whitelisted and never occupy a stage slot.
 */

export type WorkbenchStageId =
  | "analysis"
  | "design"
  | "develop"
  | "test"
  | "review"
  | "release"
  | "retro";

export interface WorkbenchStageDef {
  id: WorkbenchStageId;
  order: number;
  title: string;
  /** Fixed handler name when the stage has one outside the workflow. */
  fixedHandler: string | null;
  expected: readonly string[];
}

/** The fixed seven stages, in the order and wording confirmed on MULT-144. */
export const WORKBENCH_STAGES: readonly WorkbenchStageDef[] = [
  {
    id: "analysis",
    order: 1,
    title: "需求分析/拆分",
    fixedHandler: "Mika",
    expected: [
      "需求分析包（目标、范围与排除项、交付物、验收标准、待确认项）",
      "拆分出的需求任务清单",
    ],
  },
  {
    id: "design",
    order: 2,
    title: "开发方案设计",
    fixedHandler: null,
    expected: ["开发方案", "架构/接口契约", "数据模型", "ADR", "任务拆解与排期"],
  },
  {
    id: "develop",
    order: 3,
    title: "开发",
    fixedHandler: null,
    expected: ["代码/MR", "修改文件清单", "自测记录"],
  },
  {
    id: "test",
    order: 4,
    title: "业务测试",
    fixedHandler: null,
    expected: ["测试用例", "测试执行记录/截图", "缺陷与遗留问题"],
  },
  {
    id: "review",
    order: 5,
    title: "人工审核",
    fixedHandler: null,
    expected: ["跨阶段、跨任务的全部产物汇总", "人工通过或打回"],
  },
  {
    id: "release",
    order: 6,
    title: "打回或者合并上线",
    fixedHandler: null,
    expected: ["打回记录", "MR 列表与合并状态", "上线/发布记录"],
  },
  {
    id: "retro",
    order: 7,
    title: "复盘",
    fixedHandler: null,
    expected: ["复盘纪要", "知识沉淀", "改进项"],
  },
];

const STAGE_BY_ID: Readonly<Record<WorkbenchStageId, WorkbenchStageDef>> = Object.fromEntries(
  WORKBENCH_STAGES.map((stage) => [stage.id, stage]),
) as Record<WorkbenchStageId, WorkbenchStageDef>;

export function workbenchStageDef(stageId: WorkbenchStageId): WorkbenchStageDef {
  return STAGE_BY_ID[stageId];
}

/**
 * Lifecycle statuses: they mark where an issue is parked or closed, never a
 * stage of the delivery flow. They are ignored by the stage mapping so they
 * can never shift the seven fixed stage slots.
 */
export const LIFECYCLE_STATUS_KEYS: readonly string[] = ["backlog", "todo", "cancelled", "done"];

const LIFECYCLE_KEYS = new Set(LIFECYCLE_STATUS_KEYS);

export function isLifecycleStatusKey(statusKey: string | null | undefined): boolean {
  return LIFECYCLE_KEYS.has(statusKey?.trim() ?? "");
}

/**
 * Explicit status-key → seven-stage mapping. The station/gate spine is the
 * primary table; the unified v1.1, eight-stage and linear keys are kept here
 * so an existing workspace's workflow reads through the same mapping.
 */
export const WORKBENCH_STAGE_BY_STATUS_KEY: Readonly<Record<string, WorkbenchStageId>> = {
  // Unified state spine: station_1…station_9 / gate_1…gate_9.
  station_1: "analysis",
  gate_1: "analysis",
  station_2: "analysis",
  gate_2: "analysis",
  station_3: "design",
  gate_3: "design",
  station_4: "design",
  gate_4: "design",
  station_5: "design",
  gate_5: "design",
  station_6: "design",
  gate_6: "design",
  station_7: "develop",
  gate_7: "develop",
  station_8: "test",
  gate_8: "review",
  station_9: "release",
  gate_9: "release",
  released: "release",
  archive_summary: "retro",
  archive_confirm: "retro",
  archived: "retro",

  // Unified v1.1 eight-column workflow.
  design_spec: "design",
  ready: "design",
  in_progress: "develop",
  code_review: "test",
  spec_review: "review",
  biz_audit: "review",
  ready_to_release: "release",

  // Unified eight-stage workflow.
  stage_1: "analysis",
  stage_2: "design",
  stage_3: "develop",
  stage_4: "test",
  flow_test: "test",
  stage_5: "review",
  stage_6: "review",
  stage_6_review: "review",
  stage_7: "release",
  stage_8: "retro",

  // Linear R&D pipeline nodes (MULT-237).
  flow_design: "design",
  flow_design_review: "design",
  flow_dev: "develop",
  flow_self_review: "test",
  flow_test: "test",
  flow_review: "review",
  flow_merge: "release",
  blocked: "review",
};

/** The seven-stage slot of one status key; null for lifecycle or unknown keys. */
export function stageOfStatusKey(statusKey: string | null | undefined): WorkbenchStageId | null {
  const key = statusKey?.trim() ?? "";
  if (!key || isLifecycleStatusKey(key)) return null;
  return WORKBENCH_STAGE_BY_STATUS_KEY[key] ?? null;
}

export interface GateChecklistDef {
  number: number;
  label: string;
  title: string;
  checklist: readonly string[];
}

/** G1–G9 gate checklists, shared by the folded human-review card. */
export const GATE_CHECKLISTS: Readonly<Record<number, GateChecklistDef>> = {
  1: {
    number: 1,
    label: "材料",
    title: "材料确认",
    checklist: ["调研材料齐全且来源可追溯", "待确认信息已有明确结论或标注"],
  },
  2: {
    number: 2,
    label: "范围",
    title: "范围确认",
    checklist: [
      "需求范围与排除项明确",
      "验收标准可验证",
      "未决问题已有结论或豁免",
      "L0 拆分清单已签认（L1 子 Issue 均可独立验收、可独立交付，禁止按技术层拆分）",
      "INVEST 检查结果已记录，NFR 六项已记录并在 L1 标注受影响质量属性",
    ],
  },
  3: {
    number: 3,
    label: "PRD",
    title: "PRD 确认",
    checklist: ["PRD 覆盖需求条目", "每条 REQ 有可验证验收标准"],
  },
  4: {
    number: 4,
    label: "设计",
    title: "设计确认",
    checklist: ["UED 交互规则与 PRD 字段一致", "正常/空/加载/异常/边界状态覆盖完整"],
  },
  5: {
    number: 5,
    label: "契约",
    title: "契约确认",
    checklist: ["接口契约与数据模型已登记", "ADR/4A 架构影响已确认"],
  },
  6: {
    number: 6,
    label: "粒度",
    title: "粒度确认",
    checklist: ["任务拆分可独立交付与验收", "依赖与排期已记录"],
  },
  7: {
    number: 7,
    label: "提测",
    title: "提测确认",
    checklist: ["开发与单元测试完成", "修改文件清单与自测记录齐全"],
  },
  8: {
    number: 8,
    label: "验收",
    title: "验收确认",
    checklist: ["业务测试用例与执行证据齐全", "缺陷与遗留问题已有结论"],
  },
  9: {
    number: 9,
    label: "发布",
    title: "发布确认",
    checklist: ["关联 MR 已合并或明确关闭原因", "上线/回滚记录已登记"],
  },
};

/**
 * Canonical gate number for human steps whose key does not carry a `gate_<n>`
 * suffix. Each maps to the checklist gate it actually confirms; every other
 * human key is not a canonical gate and receives an independent `H<n>` label
 * instead of borrowing a `G<n>` slot it does not mean.
 */
const CANONICAL_GATE_NUMBER_BY_KEY: Readonly<Record<string, number>> = {
  materials: 1,
  scope: 2,
  spec_review: 5,
  biz_audit: 8,
};

function canonicalGateNumber(key: string): number | null {
  const numbered = /^gate_(\d+)$/.exec(key);
  if (numbered) {
    const parsed = Number(numbered[1]);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return CANONICAL_GATE_NUMBER_BY_KEY[key] ?? null;
}

/** Checklist items written as bullets/numbered lines in a workflow step's instructions. */
export function parseInstructionChecklist(instructions: string | null | undefined): string[] {
  const items: string[] = [];
  for (const rawLine of (instructions ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^(?:[-*]|\d+[.)、])\s+(.+)$/.exec(line);
    if (!match) continue;
    const item = (match[1] ?? "").trim();
    if (item) items.push(item);
  }
  return items;
}

const FALLBACK_CHECKLIST_BY_KEY: Readonly<Record<string, readonly string[]>> = {
  materials: ["调研材料齐全且来源可追溯", "材料可信度与结论已确认"],
  scope: ["范围与排除项已确认", "验收标准已确认"],
  spec_review: ["方案规格与需求范围一致", "技术方案评审结论已记录"],
  biz_audit: ["业务验收包与需求一致", "业务风险与遗留问题已确认"],
};

function fallbackChecklist(key: string, title: string): string[] {
  const known = FALLBACK_CHECKLIST_BY_KEY[key];
  if (known) return [...known];
  const titleChecklist = /PRD/i.test(title)
    ? GATE_CHECKLISTS[3]!.checklist
    : /UED|设计/i.test(title)
      ? GATE_CHECKLISTS[4]!.checklist
      : /业务|验收/i.test(title)
        ? GATE_CHECKLISTS[8]!.checklist
        : /发布|上线/i.test(title)
          ? GATE_CHECKLISTS[9]!.checklist
          : null;
  return titleChecklist ? [...titleChecklist] : title ? [title] : [];
}

function checklistForKey(
  key: string,
  title: string,
  instructions: string,
  number: number | null,
): string[] {
  const fromInstructions = parseInstructionChecklist(instructions);
  if (fromInstructions.length > 0) return fromInstructions;
  if (number !== null) {
    const def = GATE_CHECKLISTS[number];
    if (def) {
      // A merged G3/G4 gate keeps both checklists instead of dropping one.
      if (number === 4 && /G3|PRD/i.test(title) && /G4|UED|设计/i.test(title)) {
        return [...GATE_CHECKLISTS[3]!.checklist, ...GATE_CHECKLISTS[4]!.checklist];
      }
      return [...def.checklist];
    }
  }
  return fallbackChecklist(key, title);
}

export type NormalizedHandlerKind = "member" | "agent" | "squad" | "none" | "other";

export interface WorkflowStepLike {
  status_key: string;
  title?: string;
  handler?: { type?: string; id?: string | null } | null;
  instructions?: string;
}

export interface WorkflowLike {
  name?: string;
  steps: readonly WorkflowStepLike[];
}

export type WorkflowChannel = "standard" | "lightweight" | "custom";

export interface StageGateView {
  key: string;
  title: string;
  /** Canonical G number, or null for a workflow-local `H<n>` human step. */
  number: number | null;
  numberLabel: string;
  checklist: readonly string[];
  handlerKind: NormalizedHandlerKind;
  handlerIsMember: boolean;
  instructions: string;
  active: boolean;
  approved: boolean;
  returned: boolean;
  /** Approve/return controls render only on the active member-handled step. */
  canDecide: boolean;
  canApprove: boolean;
  canReturn: boolean;
}

export interface StageStepView {
  statusKey: string;
  title: string;
  handlerKind: NormalizedHandlerKind;
  handlerIsMember: boolean;
  instructions: string;
  active: boolean;
  gate: boolean;
}

export interface StageView {
  stage: WorkbenchStageDef;
  steps: StageStepView[];
  stepKeys: string[];
  gates: StageGateView[];
  /** True when two or more human gates were folded into this stage card. */
  foldedGates: boolean;
  isCurrent: boolean;
  /** True when no workflow status currently maps to this fixed stage. */
  isEmpty: boolean;
}

export interface WorkflowStageMap {
  channel: WorkflowChannel;
  workflowName: string | null;
  stages: StageView[];
  ignoredLifecycleKeys: string[];
  unknownStatusKeys: string[];
  currentStepKey: string | null;
  activeStageId: WorkbenchStageId | null;
  activeGate: StageGateView | null;
}

export interface StageMapOptions {
  channel?: WorkflowChannel;
  currentStep?: string | null;
  statusNames?: Readonly<Record<string, string>>;
  approvedGates?: readonly string[];
  returnedSteps?: readonly string[];
}

function normalizedHandlerKind(handler: WorkflowStepLike["handler"]): NormalizedHandlerKind {
  const type = handler?.type?.trim();
  if (type === "member" || type === "agent" || type === "squad" || type === "none") return type;
  return "other";
}

function normalizedWorkflowName(workflow: WorkflowLike): string | null {
  const name = workflow.name?.trim();
  return name ? name : null;
}

/**
 * The one mapping entry both channels use: fold the workflow's real columns
 * into the fixed seven stages. Lifecycle columns are recorded and ignored;
 * human-handled steps become gate cards inside their stage, and only an
 * active member-handled gate exposes approve/return.
 */
export function mapWorkflowToStages(
  workflow: WorkflowLike,
  options: StageMapOptions = {},
): WorkflowStageMap {
  const currentStepKey = options.currentStep?.trim() || null;
  const approved = new Set(options.approvedGates ?? []);
  const returned = new Set(options.returnedSteps ?? []);
  const statusNames = options.statusNames ?? {};
  const stages: StageView[] = WORKBENCH_STAGES.map((stage) => ({
    stage,
    steps: [],
    stepKeys: [],
    gates: [],
    foldedGates: false,
    isCurrent: false,
    isEmpty: true,
  }));
  const viewById = new Map(stages.map((view) => [view.stage.id, view]));
  const ignoredLifecycleKeys: string[] = [];
  const unknownStatusKeys: string[] = [];
  const usedCanonicalNumbers = new Set<number>();
  const usedLabels = new Set<string>();
  let nextIndependentNumber = 1;

  for (const raw of workflow.steps) {
    const key = raw.status_key?.trim() ?? "";
    if (!key) continue;
    if (isLifecycleStatusKey(key)) {
      ignoredLifecycleKeys.push(key);
      continue;
    }
    const stageId = stageOfStatusKey(key);
    if (!stageId) {
      unknownStatusKeys.push(key);
      continue;
    }
    const view = viewById.get(stageId)!;
    const title = raw.title?.trim() || statusNames[key]?.trim() || key;
    const instructions = raw.instructions ?? "";
    const handlerKind = normalizedHandlerKind(raw.handler);
    const handlerIsMember = handlerKind === "member";
    const active = currentStepKey === key;
    const gate = handlerIsMember;
    view.steps.push({
      statusKey: key,
      title,
      handlerKind,
      handlerIsMember,
      instructions,
      active,
      gate,
    });
    view.stepKeys.push(key);
    view.isEmpty = false;
    if (active) view.isCurrent = true;
    if (!gate) continue;

    const canonicalNumber = canonicalGateNumber(key);
    // One canonical G label per workflow: a duplicate canonical step falls
    // back to the independent namespace so labels never collide.
    const number =
      canonicalNumber !== null && !usedCanonicalNumbers.has(canonicalNumber)
        ? canonicalNumber
        : null;
    if (number !== null) usedCanonicalNumbers.add(number);
    let numberLabel: string;
    if (number !== null) {
      numberLabel = `G${number}`;
    } else {
      while (usedLabels.has(`H${nextIndependentNumber}`)) nextIndependentNumber += 1;
      numberLabel = `H${nextIndependentNumber}`;
      nextIndependentNumber += 1;
    }
    usedLabels.add(numberLabel);
    const gateView: StageGateView = {
      key,
      title,
      number,
      numberLabel,
      checklist: checklistForKey(key, title, instructions, number),
      handlerKind,
      handlerIsMember,
      instructions,
      active,
      approved: approved.has(key),
      returned: returned.has(key),
      canDecide: active && handlerIsMember,
      canApprove: active && handlerIsMember,
      canReturn: active && handlerIsMember,
    };
    view.gates.push(gateView);
  }

  for (const view of stages) {
    view.foldedGates = view.gates.length > 1;
  }

  const activeStageId = stageOfStatusKey(currentStepKey);
  const activeGate =
    stages
      .flatMap((view) => view.gates)
      .find((gate) => gate.active && gate.handlerIsMember) ?? null;

  return {
    channel: options.channel ?? "custom",
    workflowName: normalizedWorkflowName(workflow),
    stages,
    ignoredLifecycleKeys,
    unknownStatusKeys,
    currentStepKey,
    activeStageId,
    activeGate,
  };
}

export interface StageMappingRow {
  statusKey: string;
  title: string;
  stageId: WorkbenchStageId;
  stageTitle: string;
  order: number;
  handlerKind: NormalizedHandlerKind;
}

/** Flat rows for a mapping table or walkthrough evidence. */
export function stageMappingRows(mapping: WorkflowStageMap): StageMappingRow[] {
  return mapping.stages.flatMap((view) =>
    view.steps.map((step) => ({
      statusKey: step.statusKey,
      title: step.title,
      stageId: view.stage.id,
      stageTitle: view.stage.title,
      order: view.stage.order,
      handlerKind: step.handlerKind,
    })),
  );
}

export interface StageReturnTarget {
  stageId: WorkbenchStageId;
  stageTitle: string;
  order: number;
  statusKey: string;
  title: string;
}

/**
 * The real workflow columns a return from `fromStageId` may target: earlier
 * fixed stages that actually carry a mapped status key in this workflow.
 */
export function returnTargetsBefore(
  mapping: WorkflowStageMap,
  fromStageId: WorkbenchStageId,
): StageReturnTarget[] {
  const fromOrder = STAGE_BY_ID[fromStageId].order;
  return mapping.stages
    .filter((view) => view.stage.order < fromOrder)
    .flatMap((view) => {
      const step = view.steps.find((candidate) => !candidate.gate) ?? view.steps[0];
      if (!step) return [];
      return [
        {
          stageId: view.stage.id,
          stageTitle: view.stage.title,
          order: view.stage.order,
          statusKey: step.statusKey,
          title: step.title,
        },
      ];
    });
}

/** The status key a return to `toStageId` writes, or null when not a valid earlier target. */
export function returnTargetStatusKey(
  mapping: WorkflowStageMap,
  fromStageId: WorkbenchStageId,
  toStageId: WorkbenchStageId,
): string | null {
  if (toStageId === fromStageId) return null;
  return (
    returnTargetsBefore(mapping, fromStageId).find((target) => target.stageId === toStageId)
      ?.statusKey ?? null
  );
}

export interface ChannelWorkflowConfig {
  channel: Exclude<WorkflowChannel, "custom">;
  workflow: WorkflowLike;
}

export const STANDARD_CHANNEL_WORKFLOW_NAME = "标准研发通道";
export const LIGHTWEIGHT_CHANNEL_WORKFLOW_NAME = "轻量研发通道";

function noneHandler() {
  return { type: "none" };
}

function agentHandler(id: string) {
  return { type: "agent", id };
}

function memberHandler(id: string) {
  return { type: "member", id };
}

function step(
  status_key: string,
  title: string,
  handler: WorkflowStepLike["handler"],
  instructions = "",
): WorkflowStepLike {
  return { status_key, title, handler, instructions };
}

/**
 * Standard channel: the full station/gate spine from requirement analysis to
 * retrospective. Every step key comes from the existing status vocabulary.
 */
export const STANDARD_CHANNEL_WORKFLOW: ChannelWorkflowConfig = {
  channel: "standard",
  workflow: {
    name: STANDARD_CHANNEL_WORKFLOW_NAME,
    steps: [
      step("backlog", "Backlog", noneHandler(), "生命周期状态：需求池，不占用阶段位。"),
      step("todo", "待开始", noneHandler(), "生命周期状态：待开始，不占用阶段位。"),
      step("station_1", "需求调研", agentHandler("agent-mika")),
      step("gate_1", "材料确认", memberHandler("member-reviewer")),
      step(
        "station_2",
        "产品分析",
        agentHandler("agent-analyst"),
        [
          "输出 L0 包需求拆分清单：范围、排除项、NFR 六项与 INVEST 检查结果。",
          "- 每个 L1 子 Issue 必须是可独立验收、可独立交付的垂直切片",
          "- 禁止按前端/后端/数据库等技术层拆分",
          "- L1 继承标注受影响质量属性，在 L0 层范围确认时人工签认",
        ].join("\n"),
      ),
      step("gate_2", "范围确认", memberHandler("member-reviewer")),
      step("station_3", "PRD 定稿", agentHandler("agent-architect")),
      step("gate_3", "PRD 确认", memberHandler("member-reviewer")),
      step("station_4", "UED 设计", agentHandler("agent-ued")),
      step("gate_4", "设计确认", memberHandler("member-reviewer")),
      step("station_5", "架构与契约", agentHandler("agent-architect")),
      step("gate_5", "契约确认", memberHandler("member-reviewer")),
      step("station_6", "需求拆分", agentHandler("agent-planner")),
      step("gate_6", "粒度确认", memberHandler("member-reviewer")),
      step("station_7", "开发", agentHandler("agent-developer")),
      step("gate_7", "提测确认", memberHandler("member-reviewer")),
      step("station_8", "业务测试", agentHandler("agent-tester")),
      step("gate_8", "验收确认", memberHandler("member-reviewer")),
      step("station_9", "合并上线", agentHandler("agent-releaser")),
      step("gate_9", "发布确认", memberHandler("member-reviewer")),
      step("archive_summary", "复盘沉淀", agentHandler("agent-archivist")),
      step("archive_confirm", "复盘确认", memberHandler("member-reviewer")),
      step("done", "已完成", noneHandler(), "生命周期状态：完成，不占用阶段位。"),
      step("cancelled", "已取消", noneHandler(), "生命周期状态：取消，不占用阶段位。"),
    ],
  },
};

/**
 * Lightweight channel: Story-level entry, one merged design confirmation
 * (G3 + G4), development, test, release and retrospective. Only existing
 * spine keys are used; skipped intermediate stations/gates never introduce a
 * new status key.
 */
export const LIGHTWEIGHT_CHANNEL_WORKFLOW: ChannelWorkflowConfig = {
  channel: "lightweight",
  workflow: {
    name: LIGHTWEIGHT_CHANNEL_WORKFLOW_NAME,
    steps: [
      step("todo", "Story 级入口（待办）", noneHandler(), "生命周期状态：Story 入口，不占用阶段位。"),
      step(
        "station_1",
        "Story 需求分析/拆分",
        agentHandler("agent-mika"),
        [
          "输出轻量 Story 拆分的 L1 Story 与 L2 任务卡，使用合并设计稿模板（PRD + 关键态 + 内嵌契约字段）。",
          "- 合并一次人工确认（同时覆盖 PRD 与设计），跳过范围确认与契约确认",
          "- 每条 L2 任务卡引用其承接的 L1 GWT 条目与契约版本",
        ].join("\n"),
      ),
      step(
        "gate_4",
        "合并设计确认（PRD + 设计）",
        memberHandler("member-reviewer"),
        [
          "一次确认同时覆盖 PRD 与设计：",
          "- PRD 覆盖需求条目，每条 REQ 有可验证验收标准",
          "- UED 交互规则与 PRD 字段一致，关键状态覆盖完整",
        ].join("\n"),
      ),
      step("station_7", "开发", agentHandler("agent-developer")),
      step("station_8", "业务测试", agentHandler("agent-tester")),
      step("gate_8", "人工审核", memberHandler("member-reviewer")),
      step("station_9", "合并上线", agentHandler("agent-releaser")),
      step("archive_confirm", "复盘确认", memberHandler("member-reviewer")),
      step("cancelled", "已取消", noneHandler(), "生命周期状态：取消，不占用阶段位。"),
    ],
  },
};

export const CHANNEL_WORKFLOWS: readonly ChannelWorkflowConfig[] = [
  STANDARD_CHANNEL_WORKFLOW,
  LIGHTWEIGHT_CHANNEL_WORKFLOW,
];

/** Standard and lightweight channels mapped through the same entry, in one call. */
export function mapChannelWorkflows(
  options: Omit<StageMapOptions, "channel"> = {},
): Readonly<Record<"standard" | "lightweight", WorkflowStageMap>> {
  return {
    standard: mapWorkflowToStages(STANDARD_CHANNEL_WORKFLOW.workflow, {
      ...options,
      channel: "standard",
    }),
    lightweight: mapWorkflowToStages(LIGHTWEIGHT_CHANNEL_WORKFLOW.workflow, {
      ...options,
      channel: "lightweight",
    }),
  };
}
