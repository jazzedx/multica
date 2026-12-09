import { ROLE_AGENT_NAME } from "../pipeline/model";
import {
  DEFAULT_GATE_ID,
  DEFAULT_STEP_IDS,
  MIKA_SYSTEM_KEY,
  type CollabSetup,
  type FlowConfig,
  type FlowStep,
  type HandlerRef,
  type SquadBinding,
  type SquadRole,
  type SquadTemplate,
  type SquadTemplateSlot,
  type TargetAgentLike,
  type TargetDirectory,
} from "./contract";

/**
 * The default flow and the default Squad template (MULT-31). A template names
 * roles, never ids: `createDefaultCollabSetup` binds the roles to the agents,
 * squads and members a workspace already has, and reports what it could not
 * bind. Nothing here creates or reconfigures an agent or a squad.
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
 * 客户调研 → 材料确认 → PRD 草案 → 交互草案, with every handler unset.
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

/** Leader, PRD, 交互设计 and a human member; no Mika and no Researcher. */
export const DEFAULT_SQUAD_TEMPLATE: SquadTemplate = {
  id: "default",
  name: "需求协同 Squad",
  slots: [
    {
      role: "leader",
      title: "Leader",
      summary: "编排与验收：路由子任务、判门，不亲自产出",
      agentName: "Leader",
    },
    {
      role: "prd",
      title: "PRD",
      summary: "把确认过的材料写成 PRD 草案",
      agentName: ROLE_AGENT_NAME.productManager,
    },
    {
      role: "designer",
      title: "交互设计",
      summary: "产出交互草案",
      agentName: ROLE_AGENT_NAME.designer,
    },
    {
      role: "member",
      title: "人员成员",
      summary: "提单的产品 / 业务人员：完成客户调研、确认材料",
      agentName: null,
    },
  ],
};

/** Identity check on the agent's system key; an owner may rename the agent. */
export function isMikaAgent(agent: Pick<TargetAgentLike, "system_key">): boolean {
  return agent.system_key === MIKA_SYSTEM_KEY;
}

function findAgent(agents: readonly TargetAgentLike[], name: string): HandlerRef | undefined {
  const agent = agents.find(
    (candidate) => candidate.name === name && !candidate.archived_at && !isMikaAgent(candidate),
  );
  return agent ? { kind: "agent", id: agent.id } : undefined;
}

export function bindSquadTemplate(
  template: SquadTemplate,
  directory: TargetDirectory,
  options: { requesterId: string | null },
): SquadBinding {
  const roles: Partial<Record<SquadRole, HandlerRef>> = {};
  const unbound: SquadRole[] = [];
  const requester = options.requesterId;
  for (const slot of template.slots) {
    const handler = slot.agentName
      ? findAgent(directory.agents, slot.agentName)
      : requester && directory.members.some((member) => member.id === requester)
        ? ({ kind: "member", id: requester } as const)
        : undefined;
    if (handler) roles[slot.role] = handler;
    else unbound.push(slot.role);
  }

  // Only an existing squad that already holds the leader and both agent
  // roles qualifies; its membership is needed to tell.
  const { leader, prd, designer, member } = roles;
  const squad =
    leader && prd && designer
      ? directory.squads.find((candidate) => {
          if (candidate.archived_at || !candidate.members) return false;
          const hasAgent = (ref: HandlerRef) =>
            candidate.members!.some((row) => row.member_type === "agent" && row.member_id === ref.id);
          return candidate.leader_id === leader.id && hasAgent(prd) && hasAgent(designer);
        })
      : undefined;

  return {
    roles,
    squad: squad ? { kind: "squad", id: squad.id } : null,
    humanInSquad: Boolean(
      member &&
        squad?.members?.some(
          (row) => row.member_type === "member" && row.member_id === member.id,
        ),
    ),
    unbound,
  };
}

function missingMessage(slot: SquadTemplateSlot): string {
  return slot.agentName
    ? `工作区缺少可用的 ${slot.agentName} 智能体`
    : "提单人不是工作区成员，无法指派人员步骤";
}

/** The default flow bound to a workspace, with every unbound role reported. */
export function createDefaultCollabSetup(
  directory: TargetDirectory,
  options: { requesterId: string | null },
): CollabSetup {
  const squad = bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, directory, options);
  return {
    config: createDefaultFlow(squad.roles),
    squad,
    issues: DEFAULT_SQUAD_TEMPLATE.slots.filter((slot) => squad.unbound.includes(slot.role)).map(
      missingMessage,
    ),
  };
}

/** The handlers that get a run when their step is entered, in step order. */
export function automaticHandlers(config: FlowConfig): HandlerRef[] {
  return config.steps.flatMap((step) =>
    step.handler && step.handler.kind !== "member" ? [step.handler] : [],
  );
}

/** Whether any automatically started handler is the built-in Chief of Staff. */
export function usesMika(config: FlowConfig, agents: readonly TargetAgentLike[]): boolean {
  return automaticHandlers(config).some((handler) =>
    agents.some((agent) => agent.id === handler.id && isMikaAgent(agent)),
  );
}
