/**
 * Pure model and persistence helpers for the in-chat assistant agent picker.
 * The picker asks the existing internal assistant config endpoint for the
 * workspace's selectable agents and stores one selection per workspace,
 * requirement and assistant kind in localStorage.
 */

export const ASSISTANT_AGENTS_ENDPOINT = "/api/workbench/assistant/config";
export const DEFAULT_AGENT_NAME = "Mika";
const STORAGE_PREFIX = "multica:workbench:assistant:agent:v1";

export interface AssistantAgentOption {
  id: string;
  name: string;
  description: string | null;
  runtimeStatus: string | null;
  available: boolean;
  reason: string | null;
}

export interface AssistantKindBinding {
  kind: string;
  agentId: string | null;
  agentName: string | null;
  source: "default" | "configured";
  available: boolean;
  reason: string | null;
  retryable: boolean;
}

export interface AssistantAgentsConfig {
  defaultAgentKey: string;
  defaultAgentId: string | null;
  defaultAgentName: string;
  defaultAvailable: boolean;
  defaultReason: string | null;
  defaultRetryable: boolean;
  agents: AssistantAgentOption[];
  assistants: AssistantKindBinding[];
}

export interface StoredAssistantSelection {
  id: string;
  name: string;
}

export interface ResolvedAssistantChoice {
  /** Explicit agentId to send with chat requests; null means server default. */
  agentId: string | null;
  name: string;
  available: boolean;
  reason: string | null;
  retryable: boolean;
  source: "selected" | "default";
  isDefaultAgent: boolean;
}

export const ASSISTANT_PICKER_REASON_UNKNOWN =
  "所选智能体已停用、删除或当前成员不可见";
export const ASSISTANT_PICKER_REASON_LOAD_FAILED = "智能体列表加载失败";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseAgent(value: unknown): AssistantAgentOption | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const name = asString(record.name);
  if (!id || !name) return null;
  return {
    id,
    name,
    description: asString(record.description) || null,
    runtimeStatus: asString(record.runtimeStatus) || null,
    available: record.available === true,
    reason: asString(record.reason) || null,
  };
}

function parseBinding(value: unknown): AssistantKindBinding | null {
  const record = asRecord(value);
  if (!record) return null;
  const kind = asString(record.kind);
  if (!kind) return null;
  return {
    kind,
    agentId: asString(record.agentId) || null,
    agentName: asString(record.agentName) || null,
    source: asString(record.source) === "configured" ? "configured" : "default",
    available: record.available === true,
    reason: asString(record.reason) || null,
    retryable: record.retryable === true,
  };
}

export function parseAssistantAgentsConfig(raw: unknown): AssistantAgentsConfig | null {
  const record = asRecord(raw);
  if (!record) return null;
  const agents = Array.isArray(record.agents)
    ? record.agents
        .map(parseAgent)
        .filter((item): item is AssistantAgentOption => item !== null)
    : [];
  const assistants = Array.isArray(record.assistants)
    ? record.assistants
        .map(parseBinding)
        .filter((item): item is AssistantKindBinding => item !== null)
    : [];
  if (!Array.isArray(record.agents) && !Array.isArray(record.assistants)) return null;
  return {
    defaultAgentKey: asString(record.defaultAgentKey) || "mika",
    defaultAgentId: asString(record.defaultAgentId) || null,
    defaultAgentName: asString(record.defaultAgentName) || DEFAULT_AGENT_NAME,
    defaultAvailable: record.defaultAvailable === true,
    defaultReason: asString(record.defaultReason) || null,
    defaultRetryable: record.defaultRetryable === true,
    agents,
    assistants,
  };
}

export function assistantStorageKey(wsId: string, requirementKey: string, kind: string): string {
  return `${STORAGE_PREFIX}:${wsId}:${requirementKey}:${kind}`;
}

export function readStoredAssistantSelection(key: string): StoredAssistantSelection | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    const record = asRecord(parsed);
    if (!record) return null;
    const id = asString(record.id);
    if (!id) return null;
    return { id, name: asString(record.name) || "未知智能体" };
  } catch {
    return null;
  }
}

export function writeStoredAssistantSelection(key: string, selection: StoredAssistantSelection | null): void {
  if (typeof window === "undefined") return;
  try {
    if (selection) {
      window.localStorage.setItem(key, JSON.stringify(selection));
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable (private mode / quota); selection still holds in memory.
  }
}

export function findMikaAgent(config: AssistantAgentsConfig | null): AssistantAgentOption | null {
  if (!config) return null;
  if (config.defaultAgentId) {
    const listed = config.agents.find((agent) => agent.id === config.defaultAgentId);
    if (listed) return listed;
    return {
      id: config.defaultAgentId,
      name: config.defaultAgentName || DEFAULT_AGENT_NAME,
      description: null,
      runtimeStatus: config.defaultAvailable ? "online" : null,
      available: config.defaultAvailable,
      reason: config.defaultAvailable ? null : config.defaultReason,
    };
  }
  return config.agents.find((agent) => agent.name === DEFAULT_AGENT_NAME) ?? null;
}

export function resolveAssistantChoice(
  config: AssistantAgentsConfig | null,
  selected: StoredAssistantSelection | null,
  kind: string,
): ResolvedAssistantChoice {
  const mika = findMikaAgent(config);
  const mikaId = mika?.id ?? null;
  if (selected) {
    const listed = config?.agents.find((agent) => agent.id === selected.id) ?? null;
    if (config && !listed) {
      return {
        agentId: selected.id,
        name: selected.name || "所选智能体",
        available: false,
        reason: ASSISTANT_PICKER_REASON_UNKNOWN,
        retryable: false,
        source: "selected",
        isDefaultAgent: selected.id === mikaId,
      };
    }
    if (listed) {
      const available = listed.available;
      return {
        agentId: listed.id,
        name: listed.name,
        available,
        reason: available ? null : listed.reason ?? "智能体运行时离线",
        retryable: !available && listed.runtimeStatus !== null && listed.runtimeStatus !== "online",
        source: "selected",
        isDefaultAgent: listed.id === mikaId,
      };
    }
    return {
      agentId: selected.id,
      name: selected.name || "所选智能体",
      available: true,
      reason: null,
      retryable: false,
      source: "selected",
      isDefaultAgent: selected.id === mikaId,
    };
  }

  const binding = config?.assistants.find((item) => item.kind === kind) ?? null;
  if (binding) {
    const name = binding.agentName || config?.defaultAgentName || DEFAULT_AGENT_NAME;
    return {
      agentId: null,
      name,
      available: binding.available,
      reason: binding.available ? null : binding.reason ?? config?.defaultReason ?? null,
      retryable: !binding.available && binding.retryable,
      source: "default",
      isDefaultAgent: binding.source === "default" || binding.agentId === mikaId,
    };
  }
  if (config) {
    return {
      agentId: null,
      name: config.defaultAgentName || DEFAULT_AGENT_NAME,
      available: config.defaultAvailable,
      reason: config.defaultAvailable ? null : config.defaultReason,
      retryable: !config.defaultAvailable && config.defaultRetryable,
      source: "default",
      isDefaultAgent: true,
    };
  }
  return {
    agentId: null,
    name: DEFAULT_AGENT_NAME,
    available: true,
    reason: null,
    retryable: false,
    source: "default",
    isDefaultAgent: true,
  };
}

export function filterAssistantAgents(
  agents: readonly AssistantAgentOption[],
  query: string,
): AssistantAgentOption[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...agents];
  return agents.filter(
    (agent) =>
      agent.name.toLowerCase().includes(needle) ||
      (agent.description ?? "").toLowerCase().includes(needle),
  );
}

export function agentOptionStatusLabel(agent: AssistantAgentOption): string {
  if (agent.available) return "运行时在线";
  if (agent.reason) return `不可用：${agent.reason}`;
  if (agent.runtimeStatus && agent.runtimeStatus !== "online") {
    return `运行时${agent.runtimeStatus === "offline" ? "离线" : agent.runtimeStatus}`;
  }
  return "运行时不可用";
}

/**
 * Single-character avatar label for an assistant: the first character of its
 * display name, uppercased, falling back to "M" for an empty name. Shared by
 * the compact picker avatar and the docs empty state so the two never drift.
 */
export function assistantInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "M";
}
