import {
  ASSISTANT_PICKER_REASON_LOAD_FAILED,
  assistantStorageKey,
  resolveAssistantChoice,
  type AssistantAgentsConfig,
  type ResolvedAssistantChoice,
  type StoredAssistantSelection,
} from "../assistant-picker-model";

/**
 * VTX-339 docs workbench scenarios: one chat surface that can be bound to a
 * different agent and produce a different artifact shape per scenario.
 *
 * Every scenario maps onto an existing workbench assistant capability
 * (`/api/workbench/assistant` stage + intent + assistant kind) — no new
 * backend endpoint is introduced. The split scenario reuses the existing
 * requirement-analysis / split capability; task 4 owns the split artifact.
 */

export const DOCS_SCENARIO_IDS = ["prd", "spec", "research", "meeting", "split"] as const;
export type DocsScenarioId = (typeof DOCS_SCENARIO_IDS)[number];

export interface DocsScenarioCapability {
  /** Existing workbench assistant kind (server/internal/custom/workbench/kinds.go). */
  kind: string;
  /** Existing /api/workbench/assistant stage context. */
  stageId: string;
  /** Existing /api/workbench/assistant intent. */
  intent: string;
  /** Draft shape for the spec_draft intent (PRD vs UED/契约). */
  draftKind?: "prd" | "ued";
}

export interface DocsScenario {
  id: DocsScenarioId;
  /** 场景名称 */
  label: string;
  /** 场景说明 */
  description: string;
  /** 空态起手式：点击后填进输入框的示例请求 */
  starter: string;
  /** 默认智能体 */
  defaultAgentName: string;
  /** 产物形态 */
  artifact: string;
  /** 对应的既有工作台助手能力 */
  capability: DocsScenarioCapability;
}

export const DOCS_SCENARIOS: readonly DocsScenario[] = [
  {
    id: "prd",
    label: "写需求文档",
    description: "PRD、验收标准、范围确认",
    starter:
      "把「智能体任务工作区可视化」的客户反馈整理成 PRD，重点写方案对比和工作过程可视化。",
    defaultAgentName: "Mika",
    artifact: "PRD 文档（目标与范围、验收标准、风险）",
    capability: {
      kind: "requirement_analysis",
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "prd",
    },
  },
  {
    id: "spec",
    label: "写规格与契约",
    description: "接口契约、字段、数据模型",
    starter: "为方案对比与工作过程可视化补一份接口契约和数据模型。",
    defaultAgentName: "Mika",
    artifact: "规格与契约（接口、字段、数据模型）",
    capability: {
      kind: "architecture_assistant",
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "ued",
    },
  },
  {
    id: "research",
    label: "调研整理",
    description: "调研纪要、结论与待确认项",
    starter: "把 Q3 客户反馈素材整理成调研纪要，列出结论和待确认项。",
    defaultAgentName: "Mika",
    artifact: "调研纪要（结论与待确认项）",
    capability: {
      kind: "research_report",
      stageId: "research.report",
      intent: "research",
    },
  },
  {
    id: "meeting",
    label: "会议纪要",
    description: "纪要、结论、待办与负责人",
    starter: "把今天的评审会整理成会议纪要，输出结论、待办和负责人。",
    defaultAgentName: "Mika",
    artifact: "会议纪要（结论、待办与负责人）",
    capability: {
      kind: "research_meeting",
      stageId: "research.meeting",
      intent: "research",
    },
  },
  {
    id: "split",
    label: "需求拆分建议",
    description: "Feature / Story 拆分与拆分依据",
    starter: "把这份 PRD 拆成 Feature / Story，并说明每一刀的拆分依据。",
    defaultAgentName: "Mika",
    artifact: "需求拆分建议（Feature / Story 与拆分依据）",
    capability: {
      kind: "requirement_analysis",
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "prd",
    },
  },
];

export const DOCS_DEFAULT_SCENARIO_ID: DocsScenarioId = "prd";

export function isDocsScenarioId(value: unknown): value is DocsScenarioId {
  return typeof value === "string" && (DOCS_SCENARIO_IDS as readonly string[]).includes(value);
}

export function findDocsScenario(id: DocsScenarioId): DocsScenario {
  return DOCS_SCENARIOS.find((scenario) => scenario.id === id) ?? DOCS_SCENARIOS[0]!;
}

export function resolveDocsScenario(id: unknown): DocsScenario {
  return isDocsScenarioId(id) ? findDocsScenario(id) : findDocsScenario(DOCS_DEFAULT_SCENARIO_ID);
}

/**
 * Body fields for an existing /api/workbench/assistant call in this scenario.
 * The explicit `agentId` is only added when the user picked one; otherwise the
 * server falls back to the bound agent / Mika.
 */
export function buildScenarioAssistantRequest(input: {
  scenarioId: DocsScenarioId;
  projectId: string;
  message: string;
  agentId?: string | null;
  contextRefs?: readonly string[];
}): {
  projectId: string;
  stageId: string;
  intent: string;
  draftKind?: "prd" | "ued";
  message: string;
  agentId?: string;
} {
  const scenario = findDocsScenario(input.scenarioId);
  const contextLine = input.contextRefs?.length
    ? `\n已挂载上下文：${input.contextRefs.join("、")}`
    : "";
  return {
    projectId: input.projectId,
    stageId: scenario.capability.stageId,
    intent: scenario.capability.intent,
    ...(scenario.capability.draftKind ? { draftKind: scenario.capability.draftKind } : {}),
    message: `${input.message.trim()}${contextLine}`,
    ...(input.agentId ? { agentId: input.agentId } : {}),
  };
}

// ---------------------------------------------------------------------------
// Persistence: scenario selection is per workspace + project (+ requirement).
// Session scenario bindings keep a session's scenario stable across reloads
// so switching a scenario never changes the scenario of an older thread.
// ---------------------------------------------------------------------------

const SCENARIO_STORAGE_PREFIX = "multica:docs:scenario:v1";

export function docsScenarioStorageKey(
  wsId: string,
  projectId: string,
  requirementId?: string | null,
): string {
  return `${SCENARIO_STORAGE_PREFIX}:${wsId}:${projectId}:${requirementId ?? ""}`;
}

export function readStoredDocsScenario(key: string): DocsScenarioId | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    return isDocsScenarioId(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeStoredDocsScenario(key: string, scenarioId: DocsScenarioId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, scenarioId);
  } catch {
    // Storage can be unavailable (private mode / quota); the in-memory
    // selection still holds for this session.
  }
}

function readSessionScenarioMap(wsId: string, projectId: string): Record<string, DocsScenarioId> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(docsSessionScenarioStorageKey(wsId, projectId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: Record<string, DocsScenarioId> = {};
    for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isDocsScenarioId(value)) result[sessionId] = value;
    }
    return result;
  } catch {
    return {};
  }
}

export function docsSessionScenarioStorageKey(wsId: string, projectId: string): string {
  return `${SCENARIO_STORAGE_PREFIX}:sessions:${wsId}:${projectId}`;
}

export function readSessionDocsScenario(
  wsId: string,
  projectId: string,
  sessionId: string,
): DocsScenarioId | null {
  return readSessionScenarioMap(wsId, projectId)[sessionId] ?? null;
}

export function writeSessionDocsScenario(
  wsId: string,
  projectId: string,
  sessionId: string,
  scenarioId: DocsScenarioId,
): void {
  if (typeof window === "undefined") return;
  try {
    const map = readSessionScenarioMap(wsId, projectId);
    map[sessionId] = scenarioId;
    window.localStorage.setItem(
      docsSessionScenarioStorageKey(wsId, projectId),
      JSON.stringify(map),
    );
  } catch {
    // Storage unavailable — in-memory state still tracks the open session.
  }
}

/** Agent selection for a scenario: workspace + scenario (+ project/requirement). */
export function scenarioAgentStorageKey(input: {
  wsId: string;
  projectId: string;
  requirementId?: string | null;
  scenarioId: DocsScenarioId;
}): string {
  const requirementKey = input.requirementId
    ? `${input.projectId}:${input.requirementId}`
    : input.projectId;
  return assistantStorageKey(
    input.wsId,
    requirementKey,
    `docs_scenario:${input.scenarioId}`,
  );
}

export interface ScenarioAgentResolution {
  /** Explicit selection sent as `agentId`; null leaves the server default (Mika). */
  explicitAgentId: string | null;
  choice: ResolvedAssistantChoice;
}

export function resolveScenarioAgent(input: {
  config: AssistantAgentsConfig | null;
  selected: StoredAssistantSelection | null;
  scenarioId: DocsScenarioId;
  loadFailed?: boolean;
}): ScenarioAgentResolution {
  const scenario = findDocsScenario(input.scenarioId);
  const choice = resolveAssistantChoice(input.config, input.selected, scenario.capability.kind);
  if (input.loadFailed && !input.selected) {
    return {
      explicitAgentId: null,
      choice: {
        ...choice,
        name: choice.name || scenario.defaultAgentName,
        available: false,
        reason: ASSISTANT_PICKER_REASON_LOAD_FAILED,
        retryable: true,
      },
    };
  }
  return {
    explicitAgentId: input.selected?.id ?? null,
    choice,
  };
}
