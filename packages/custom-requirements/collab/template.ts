import {
  DEFAULT_GATE_ID,
  DEFAULT_STEP_IDS,
  type FlowConfig,
  type FlowStep,
  type HandlerRef,
  type SquadRole,
} from "./contract";

/**
 * The default flow (MULT-31): 客户调研 → 材料确认 → PRD 草案 → 交互草案, with
 * every handler unset. It is the fixture the contract tests build on; the page
 * itself reads the same chain from the workflow stored in Multica (MULT-35),
 * never from this template.
 */

const STEP_DEFINITIONS: readonly Omit<FlowStep, "handler">[] = [
  {
    id: DEFAULT_STEP_IDS.research,
    order: 1,
    title: "客户调研",
    summary: "产品 / 业务人员完成客户访谈并整理纪要；智能体只做可选辅助，不替代人工访谈",
    role: "member",
    expectedOutputs: ["调研纪要", "原始材料"],
    // Research is a human step: no research agent is enabled by default.
    assistants: [],
  },
  {
    id: DEFAULT_STEP_IDS.prd,
    order: 2,
    title: "PRD 草案",
    summary: "PRD 角色把确认过的材料写成 PRD 草案",
    role: "prd",
    expectedOutputs: ["PRD 草案 Doc"],
    assistants: [],
  },
  {
    id: DEFAULT_STEP_IDS.uiDraft,
    order: 3,
    title: "交互草案",
    summary: "交互设计角色基于确认过的材料产出交互草案",
    role: "designer",
    expectedOutputs: ["交互草案 Doc"],
    assistants: [],
  },
];

/**
 * Step ids match the MULT-28 stage ids so existing timeline markers keep
 * reading.
 */
export function createDefaultFlow(handlers: Partial<Record<SquadRole, HandlerRef>> = {}): FlowConfig {
  return {
    steps: STEP_DEFINITIONS.map((step) => ({
      ...step,
      expectedOutputs: [...step.expectedOutputs],
      assistants: [],
      handler: (step.role && handlers[step.role]) || null,
    })),
    gates: [
      {
        id: DEFAULT_GATE_ID,
        title: "材料确认",
        summary: "人工确认调研材料可信后，才启动 PRD 草案与交互草案",
        afterStep: DEFAULT_STEP_IDS.research,
        unlocks: [DEFAULT_STEP_IDS.prd, DEFAULT_STEP_IDS.uiDraft],
      },
    ],
  };
}
