/**
 * Pure model helpers for the FDE workbench assistant configuration page.
 * The server owns the assistant kind registry; the page renders whatever the
 * config endpoint returns, grouped by `groupLabel`, so adding a kind on the
 * server needs no client change.
 */

export interface AssistantKindConfig {
  kind: string;
  group: string;
  groupLabel: string;
  name: string;
  description: string;
  agentId: string | null;
  agentName: string | null;
  source: "default" | "configured";
  available: boolean;
  reason: string | null;
  retryable: boolean;
}

export interface SelectableAssistantAgent {
  id: string;
  name: string;
  description: string | null;
  runtimeStatus: string | null;
  available: boolean;
  reason: string | null;
}

export interface AssistantConfig {
  defaultAgentKey: string;
  canEdit: boolean;
  assistants: AssistantKindConfig[];
  agents: SelectableAssistantAgent[];
}

export interface AssistantGroup {
  group: string;
  groupLabel: string;
  assistants: AssistantKindConfig[];
}

export const DEFAULT_AGENT_LABEL = "默认：Mika（内置）";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseAssistant(value: unknown): AssistantKindConfig | null {
  const record = asRecord(value);
  if (!record) return null;
  const kind = asString(record.kind);
  if (!kind) return null;
  const source = asString(record.source) === "configured" ? "configured" : "default";
  const agentId = asString(record.agentId);
  const agentName = asString(record.agentName);
  return {
    kind,
    group: asString(record.group) || "default",
    groupLabel: asString(record.groupLabel) || "其他助手",
    name: asString(record.name) || kind,
    description: asString(record.description),
    agentId: agentId || null,
    agentName: agentName || null,
    source,
    available: record.available === true,
    reason: asString(record.reason) || null,
    retryable: record.retryable === true,
  };
}

function parseAgent(value: unknown): SelectableAssistantAgent | null {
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

export function parseAssistantConfig(raw: unknown): AssistantConfig | null {
  const record = asRecord(raw);
  if (!record || !Array.isArray(record.assistants)) return null;
  const assistants = record.assistants
    .map(parseAssistant)
    .filter((item): item is AssistantKindConfig => item !== null);
  const agents = Array.isArray(record.agents)
    ? record.agents
        .map(parseAgent)
        .filter((item): item is SelectableAssistantAgent => item !== null)
    : [];
  return {
    defaultAgentKey: asString(record.defaultAgentKey) || "mika",
    canEdit: record.canEdit === true,
    assistants,
    agents,
  };
}

export function groupAssistantConfig(assistants: readonly AssistantKindConfig[]): AssistantGroup[] {
  const groups: AssistantGroup[] = [];
  const byGroup = new Map<string, AssistantGroup>();
  for (const assistant of assistants) {
    let group = byGroup.get(assistant.group);
    if (!group) {
      group = { group: assistant.group, groupLabel: assistant.groupLabel, assistants: [] };
      byGroup.set(assistant.group, group);
      groups.push(group);
    }
    group.assistants.push(assistant);
  }
  return groups;
}

/** Human label for the row's current effective binding. */
export function bindingLabel(assistant: AssistantKindConfig): string {
  if (assistant.source === "configured") {
    return assistant.agentName ?? assistant.agentId ?? "未知智能体";
  }
  if (assistant.agentName) {
    return `默认：${assistant.agentName}（内置）`;
  }
  return DEFAULT_AGENT_LABEL;
}

export function agentOptionLabel(agent: SelectableAssistantAgent): string {
  if (agent.available) return `${agent.name}（运行时在线）`;
  const status = agent.runtimeStatus && agent.runtimeStatus !== "online" ? agent.runtimeStatus : "离线";
  return `${agent.name}（运行时不可用：${status}）`;
}
