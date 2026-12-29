import {
  ASSISTANT_PICKER_REASON_LOAD_FAILED,
  assistantStorageKey,
  findMikaAgent,
  resolveAssistantChoice,
  type AssistantAgentsConfig,
  type ResolvedAssistantChoice,
  type StoredAssistantSelection,
} from "../assistant-picker-model";
import { DOCS_COPY } from "./copy";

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
  /** Draft shape for the spec_draft intent (PRD vs UED/契约); prd only. */
  draftKind?: "prd" | "ued";
  /**
   * Request scope: "requirement" sends the selected requirement's issue id
   * (the analysis assistant and the PRD draft need it); "project" asks the
   * project-scoped assistant of that stage.
   */
  scope: "requirement" | "project";
  /**
   * One fixed instruction appended to the user message for a scenario whose
   * capability is selected by the prompt itself (the requirement-analysis
   * assistant produces split suggestions only when asked to split).
   */
  directive?: string;
}

export type DocsScenarioArtifactStorage = "stage-doc" | "session-transcript";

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
  /** 产物短名：只用于产物区「生成中」标题 */
  artifactName: string;
  /** 产物落点：stage-doc 复用已落盘阶段文档/拆分记录；session-transcript 为当前共享会话最近一次助手回复。 */
  artifactStorage: DocsScenarioArtifactStorage;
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
    artifactName: "PRD 文档",
    artifactStorage: "stage-doc",
    capability: {
      kind: "research_question",
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "prd",
      scope: "requirement",
    },
  },
  {
    id: "spec",
    label: "写规格与契约",
    description: "接口契约、字段、数据模型",
    starter: "为方案对比与工作过程可视化补一份接口契约和数据模型。",
    defaultAgentName: "Mika",
    artifact: "规格与契约（接口、字段、数据模型）",
    artifactName: "规格与契约",
    artifactStorage: "session-transcript",
    capability: {
      kind: "research_question",
      stageId: "docs.spec",
      intent: "question",
      scope: "project",
    },
  },
  {
    id: "research",
    label: "调研整理",
    description: "调研纪要、结论与待确认项",
    starter: "把最近一周的客户反馈和竞品调研整理成调研纪要。",
    defaultAgentName: "Mika",
    artifact: "调研纪要（结论与待确认项）",
    artifactName: "调研纪要",
    artifactStorage: "session-transcript",
    capability: {
      kind: "research_report",
      stageId: "research.report",
      intent: "question",
      scope: "project",
    },
  },
  {
    id: "meeting",
    label: "会议纪要",
    description: "纪要、结论、待办与负责人",
    starter: "把今天的方案评审会整理成纪要和待办。",
    defaultAgentName: "Mika",
    artifact: "会议纪要（结论、待办与负责人）",
    artifactName: "会议纪要",
    artifactStorage: "session-transcript",
    capability: {
      kind: "research_meeting",
      stageId: "research.meeting",
      intent: "question",
      scope: "project",
    },
  },
  {
    id: "split",
    label: "需求拆分建议",
    description: "Feature / Story 拆分与拆分依据",
    starter: "把 PRD 拆成 Feature 和 Story，按最小可交付切片排序。",
    defaultAgentName: "Mika",
    artifact: "需求拆分建议（Feature / Story 与拆分依据）",
    artifactName: "需求拆分建议",
    artifactStorage: "stage-doc",
    capability: {
      kind: "requirement_analysis",
      stageId: "docs.analysis",
      intent: "question",
      scope: "requirement",
      directive:
        "请把当前需求拆分为 Feature / Story，在 splitSuggestions 中给出拆分建议并说明拆分依据。",
    },
  },
];

export const DOCS_DEFAULT_SCENARIO_ID: DocsScenarioId = "prd";

export const DOCS_OTHER_CATEGORY_ID = "other" as const;
export type DocsSessionCategoryId = DocsScenarioId | typeof DOCS_OTHER_CATEGORY_ID;

export interface DocsSessionCategoryMeta {
  id: DocsSessionCategoryId;
  label: string;
  /** 可作为写作场景发送并写入会话绑定；「其他」恒为 false。 */
  writable: boolean;
}

export const DOCS_OTHER_CATEGORY: DocsSessionCategoryMeta = {
  id: "other",
  label: "其他",
  writable: false,
};

export function isDocsScenarioId(value: unknown): value is DocsScenarioId {
  return typeof value === "string" && (DOCS_SCENARIO_IDS as readonly string[]).includes(value);
}

export function isDocsSessionCategoryId(value: unknown): value is DocsSessionCategoryId {
  return value === DOCS_OTHER_CATEGORY_ID || isDocsScenarioId(value);
}

/** 会话归属：有效写作场景绑定 → 该场景；无绑定/非法/缺失 → other。 */
export function resolveDocsSessionCategory(
  wsId: string,
  projectId: string,
  sessionId: string,
): DocsSessionCategoryId {
  return readSessionDocsScenario(wsId, projectId, sessionId) ?? DOCS_OTHER_CATEGORY_ID;
}

/** 「其他」→ "其他"；写作场景 → findDocsScenario(id).label。 */
export function docsSessionCategoryLabel(category: DocsSessionCategoryId): string {
  if (category === DOCS_OTHER_CATEGORY_ID) return DOCS_OTHER_CATEGORY.label;
  return findDocsScenario(category).label;
}

export function findDocsScenario(id: DocsScenarioId): DocsScenario {
  return DOCS_SCENARIOS.find((scenario) => scenario.id === id) ?? DOCS_SCENARIOS[0]!;
}

export interface DocsComposerStateInput {
  scenarioId: DocsScenarioId;
  hasMessages: boolean;
  running: boolean;
  agentName: string;
  /** 「其他」分类会话：输入区提示先选择写作场景，优先于 running/hasMessages 分支。 */
  otherSession?: boolean;
}

/** Placeholder shown in the docs composer for the active scenario and turn state. */
export function docsScenarioComposerPlaceholder(input: DocsComposerStateInput): string {
  if (input.otherSession) return DOCS_COPY.otherSession.composerPlaceholder;
  if (input.running) return DOCS_COPY.shell.composerPlaceholderRunning(input.agentName);
  if (input.hasMessages) {
    return input.scenarioId === "split"
      ? DOCS_COPY.shell.composerPlaceholderSplitFollowUp
      : DOCS_COPY.shell.composerPlaceholderFollowUp;
  }
  return DOCS_COPY.shell.composerPlaceholderEmpty;
}

/** Hint shown at the right of the scenario row: shortcut keys or running status. */
export function docsScenarioComposerHint(input: {
  running: boolean;
  agentName: string;
}): string {
  if (input.running) return DOCS_COPY.shell.composerRunningHint(input.agentName);
  return DOCS_COPY.shell.composerShortcutHint;
}

/**
 * True only when the workbench has no active shared session and no history
 * (including a pending task) to preserve. Empty-state starters then switch
 * the scenario inline without asking for a switch mode.
 */
export function isBlankDocsConversation(input: {
  activeSessionId: string | null;
  hasMessages: boolean;
}): boolean {
  return !input.activeSessionId && !input.hasMessages;
}

export interface ScenarioAssistantRequestBody {
  projectId: string;
  issueId?: string;
  requirementId?: string;
  stageId: string;
  intent: string;
  draftKind?: "prd" | "ued";
  message: string;
  /** The reader's own text (without citations / directives) recorded in the shared chat session. */
  userMessage?: string;
  agentId?: string;
  /** Shared chat session this turn is written into (docs workbench ↔ workspace chat). */
  chatSessionId?: string;
}

/**
 * Body for the existing `/api/workbench/assistant` call of one scenario, sent
 * when a message is posted from the docs chat shell. The explicit `agentId` is
 * only added when the user picked one; otherwise the server falls back to the
 * bound agent / Mika.
 *
 * - `prd`: `spec_draft` + `draftKind: "prd"` over the requirement's issue
 *   (existing PRD draft capability); without a selected requirement it falls
 *   back to the project-scoped `docs.spec` question so the send still works.
 * - `split`: the requirement-analysis assistant (`docs.analysis`), the existing
 *   capability that produces `splitSuggestions`.
 * - `research` / `meeting`: the project-scoped report / meeting assistants.
 * - `spec`: the project-scoped `docs.spec` Q&A assistant.
 */
export function buildScenarioAssistantRequest(input: {
  scenarioId: DocsScenarioId;
  projectId: string;
  requirementId?: string | null;
  issueId?: string | null;
  message: string;
  agentId?: string | null;
  chatSessionId?: string | null;
  contextRefs?: readonly string[];
}): ScenarioAssistantRequestBody {
  const scenario = findDocsScenario(input.scenarioId);
  const capability = scenario.capability;
  const contextLine = input.contextRefs?.length
    ? `${DOCS_COPY.shell.referencesPrefix(input.contextRefs)}\n`
    : "";
  const directive = capability.directive ? `\n${capability.directive}` : "";
  const message = `${contextLine}${input.message.trim()}${directive}`;
  const userMessage = input.message.trim() || undefined;
  const agentId = input.agentId?.trim() || undefined;
  const chatSessionId = input.chatSessionId?.trim() || undefined;
  const requirementId = input.requirementId?.trim() || undefined;
  const issueId = input.issueId?.trim() || undefined;

  if (capability.draftKind && requirementId && issueId) {
    return {
      projectId: input.projectId,
      issueId,
      requirementId,
      stageId: capability.stageId,
      intent: capability.intent,
      draftKind: capability.draftKind,
      message,
      ...(userMessage ? { userMessage } : {}),
      ...(agentId ? { agentId } : {}),
      ...(chatSessionId ? { chatSessionId } : {}),
    };
  }

  const base = {
    projectId: input.projectId,
    stageId: capability.stageId,
    intent: capability.intent,
    message,
    ...(userMessage ? { userMessage } : {}),
    ...(agentId ? { agentId } : {}),
    ...(chatSessionId ? { chatSessionId } : {}),
  };
  if (capability.scope === "requirement" && issueId) {
    return {
      ...base,
      ...(requirementId ? { requirementId } : {}),
      ...(capability.intent === "question" ? { intent: capability.intent } : {}),
      issueId,
    };
  }
  if (capability.draftKind) {
    // PRD draft without a selected requirement: fall back to the existing
    // project-scoped docs Q&A so the message still reaches an assistant.
    return { ...base, stageId: "docs.spec", intent: "question" };
  }
  return base;
}

export type ScenarioAssistantReply =
  | { available: true; text: string }
  | { available: false; reason: string };

const UNUSABLE_REPLY_REASON = "助手返回的内容无法识别";

/**
 * Reads the terminal reply of one scenario assistant call. Project Q&A and
 * analysis replies carry `reply`; the `spec_draft` PRD reply carries `body`.
 * An unavailable answer keeps its server reason so the chat bubble can show it.
 */
export function parseScenarioAssistantReply(raw: unknown): ScenarioAssistantReply {
  if (typeof raw !== "object" || raw === null) {
    return { available: false, reason: UNUSABLE_REPLY_REASON };
  }
  const record = raw as Record<string, unknown>;
  if (record.available !== true) {
    const reason = typeof record.reason === "string" ? record.reason.trim() : "";
    return { available: false, reason: reason || UNUSABLE_REPLY_REASON };
  }
  const reply = typeof record.reply === "string" ? record.reply.trim() : "";
  const body = typeof record.body === "string" ? record.body.trim() : "";
  const text = reply || body;
  if (!text) return { available: false, reason: UNUSABLE_REPLY_REASON };
  return { available: true, text };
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

/**
 * Scenario bound to one shared chat session: a thread opened from the docs
 * workbench remembers the scenario it was started for across reloads, so
 * selecting it restores the matching scenario switcher state.
 */
export function docsSessionScenarioStorageKey(
  wsId: string,
  projectId: string,
  sessionId: string,
): string {
  return `${SCENARIO_STORAGE_PREFIX}:session:${wsId}:${projectId}:${sessionId}`;
}

export interface SessionDocsScenarioBinding {
  scenarioId: DocsScenarioId;
  /** 绑定/切换场景时会话内最后一条消息 id；更早的消息不属于当前场景产物（null = 从会话开头算起）。 */
  sinceMessageId: string | null;
}

/** Parses both the legacy plain scenario id and the JSON binding format. */
export function readSessionDocsScenarioBinding(
  wsId: string,
  projectId: string,
  sessionId: string,
): SessionDocsScenarioBinding | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(docsSessionScenarioStorageKey(wsId, projectId, sessionId));
    if (!raw) return null;
    if (isDocsScenarioId(raw)) return { scenarioId: raw, sinceMessageId: null };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (!isDocsScenarioId(record.scenarioId)) return null;
    const since = typeof record.sinceMessageId === "string" && record.sinceMessageId.trim()
      ? record.sinceMessageId
      : null;
    return { scenarioId: record.scenarioId, sinceMessageId: since };
  } catch {
    return null;
  }
}

export function readSessionDocsScenario(
  wsId: string,
  projectId: string,
  sessionId: string,
): DocsScenarioId | null {
  return readSessionDocsScenarioBinding(wsId, projectId, sessionId)?.scenarioId ?? null;
}

export function writeSessionDocsScenario(
  wsId: string,
  projectId: string,
  sessionId: string,
  scenarioId: DocsScenarioId,
  sinceMessageId?: string | null,
): void {
  if (typeof window === "undefined") return;
  try {
    const existing = readSessionDocsScenarioBinding(wsId, projectId, sessionId);
    const binding: SessionDocsScenarioBinding =
      existing && existing.scenarioId === scenarioId
        ? { scenarioId, sinceMessageId: existing.sinceMessageId }
        : { scenarioId, sinceMessageId: sinceMessageId ?? null };
    window.localStorage.setItem(
      docsSessionScenarioStorageKey(wsId, projectId, sessionId),
      JSON.stringify(binding),
    );
  } catch {
    // Storage unavailable — the session's scenario still holds for this view.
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

/**
 * Concrete agent UUID a new shared chat session for a scenario is created
 * with: the explicit selection when present, else the scenario kind's bound
 * agent, else the workspace default agent.
 */
export function scenarioNewSessionAgentId(input: {
  config: AssistantAgentsConfig | null;
  scenarioId: DocsScenarioId;
  explicitAgentId: string | null;
}): string | null {
  if (input.explicitAgentId) return input.explicitAgentId;
  const scenario = findDocsScenario(input.scenarioId);
  const binding = input.config?.assistants.find(
    (item) => item.kind === scenario.capability.kind && item.agentId,
  );
  if (binding?.agentId) return binding.agentId;
  return (
    findMikaAgent(input.config)?.id ??
    input.config?.defaultAgentId ??
    input.config?.agents[0]?.id ??
    null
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

export function conversationTitleFromMessage(message: string): string {
  const firstLine = message.trim().split(/\r?\n/)[0]?.trim() ?? "";
  return firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine;
}
