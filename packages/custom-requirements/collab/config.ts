import type {
  CollabDirectory,
  CollabDirectoryEntry,
  CollabFlowConfig,
  CollabGateDecision,
  CollabStepConfig,
} from "./types";

/** Step ids reuse the pipeline stage ids the requirement issue already carries. */
export const DEFAULT_FLOW_STEPS: readonly Omit<CollabStepConfig, "handler" | "startMode">[] = [
  {
    id: "research",
    kind: "work",
    title: "客户调研",
    summary: "由产品或业务人员完成客户访谈，客户是信息来源",
    after: null,
    artifactLabel: "调研纪要",
  },
  {
    id: "materials",
    kind: "gate",
    title: "材料确认",
    summary: "人工确认调研材料完整、可信后才进入后续步骤",
    after: "research",
    artifactLabel: null,
  },
  {
    id: "prd",
    kind: "work",
    title: "PRD 草案",
    summary: "基于确认后的材料撰写 PRD 草案与验收标准",
    after: "materials",
    artifactLabel: "PRD 草案",
  },
  {
    id: "ui_draft",
    kind: "work",
    title: "交互草案",
    summary: "基于 PRD 草案产出交互方案与页面流程",
    after: "prd",
    artifactLabel: "交互草案",
  },
];

export const DEFAULT_GATE_IDS: readonly string[] = DEFAULT_FLOW_STEPS.filter(
  (step) => step.kind === "gate",
).map((step) => step.id);

/** The product agent this flow never routes to by default. */
const EXCLUDED_AGENT = "mika";

function leaderOf(directory: CollabDirectory, squadId: string): CollabDirectoryEntry | undefined {
  const squad = directory.squads.find((candidate) => candidate.id === squadId);
  return directory.agents.find((agent) => agent.id === squad?.leaderId);
}

/**
 * The default flow against the workspace's existing agents and squads. Agent
 * and squad steps go to the first squad whose leader is not the excluded one;
 * the human step stays unassigned until a person picks the researcher. Nothing
 * is created or reconfigured here.
 */
export function defaultFlow(directory: CollabDirectory): CollabFlowConfig {
  // The product agent is recognised by its system key, not by a display
  // name an owner may change; the name is only the fallback for older servers.
  const squad = directory.squads.find((candidate) => {
    const leader = leaderOf(directory, candidate.id);
    return (
      leader !== undefined &&
      leader.systemKey?.toLowerCase() !== EXCLUDED_AGENT &&
      leader.name.toLowerCase() !== EXCLUDED_AGENT
    );
  });
  const squadHandler = squad
    ? { kind: "squad" as const, id: squad.id, name: squad.name }
    : null;
  return {
    steps: DEFAULT_FLOW_STEPS.map((step) => ({
      ...step,
      handler: step.kind === "work" && step.id !== "research" ? squadHandler : null,
      startMode: "todo" as const,
    })),
  };
}

// The flow configuration lives as a marker in a comment on the root issue,
// the same place the pipeline keeps its other state. The payload is a
// URL-encoded JSON document so a handler name can never close the comment.
const CONFIG_MARKER = /<!--\s*collab:config\s+v=1\s+([\s\S]*?)\s*-->/g;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseHandler(value: unknown): CollabStepConfig["handler"] {
  if (!isRecord(value)) return null;
  if (value.kind !== "member" && value.kind !== "agent" && value.kind !== "squad") return null;
  const id = optionalString(value.id);
  const name = optionalString(value.name);
  return id && name ? { kind: value.kind, id, name } : null;
}

function parseStep(value: unknown): CollabStepConfig | null {
  if (!isRecord(value)) return null;
  const id = optionalString(value.id);
  const title = optionalString(value.title);
  if (!id || !title || (value.kind !== "work" && value.kind !== "gate")) return null;
  return {
    id,
    kind: value.kind,
    title,
    summary: typeof value.summary === "string" ? value.summary : "",
    handler: parseHandler(value.handler),
    after: optionalString(value.after),
    artifactLabel: optionalString(value.artifactLabel),
    startMode: value.startMode === "backlog" ? "backlog" : "todo",
  };
}

function decodePayload(payload: string): unknown {
  const candidates: string[] = [];
  if (!payload.startsWith("{")) {
    try {
      candidates.push(decodeURIComponent(payload));
    } catch {
      // Not a valid encoding; the raw text is tried below.
    }
  }
  candidates.push(payload);
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next encoding.
    }
  }
  return null;
}

/** The newest valid configuration found in the issue's comments, or null. */
export function parseFlowConfig(comments: readonly CollabCommentLike[]): CollabFlowConfig | null {
  let found: CollabFlowConfig | null = null;
  for (const comment of comments) {
    const content = textOf(comment);
    if (!content.includes("collab:config")) continue;
    for (const match of content.matchAll(CONFIG_MARKER)) {
      const payload = decodePayload(match[1] ?? "");
      const steps = isRecord(payload) && Array.isArray(payload.steps) ? payload.steps : null;
      if (!steps) continue;
      found = { steps: steps.map(parseStep).filter((step): step is CollabStepConfig => step !== null) };
    }
  }
  return found;
}

/**
 * The comment that stores a configuration. It names no agent and no issue, so
 * posting it starts no run: saving a configuration is never a dispatch.
 */
export function flowConfigComment(config: CollabFlowConfig): string {
  const payload = encodeURIComponent(JSON.stringify({ steps: config.steps }));
  return [
    `<!-- collab:config v=1 ${payload} -->`,
    "",
    "步骤配置已更新。本评论只保存配置，不会启动任何任务；进入步骤或点击派发时才会执行。",
  ].join("\n");
}

const GATE_MARKER = /<!--\s*collab:gate\s+gate=([a-z0-9_]+)\s+decision=(approve|return)\s*-->/g;

/** A timeline entry, or the bare comment text. */
export type CollabCommentLike = string | { content?: string | null };

function textOf(comment: CollabCommentLike): string {
  return typeof comment === "string" ? (comment ?? "") : (comment.content ?? "");
}

export interface GateDecisionRecord {
  decision: CollabGateDecision;
  note: string;
}

/** Every gate's latest decision, read from the issue's comments in order. */
export function parseGateDecisions(
  comments: readonly CollabCommentLike[],
  gateIds: readonly string[] = DEFAULT_GATE_IDS,
): Record<string, GateDecisionRecord> {
  const decisions: Record<string, GateDecisionRecord> = {};
  for (const comment of comments) {
    const content = textOf(comment);
    if (!content.includes("collab:gate")) continue;
    for (const match of content.matchAll(GATE_MARKER)) {
      const gateId = match[1];
      if (!gateId || !gateIds.includes(gateId)) continue;
      const afterMarker = content.slice((match.index ?? 0) + match[0].length);
      decisions[gateId] = { decision: match[2] as CollabGateDecision, note: afterMarker.trim() };
    }
  }
  return decisions;
}

/** The comment that records a human's gate decision. */
export function gateDecisionComment(stepId: string, decision: CollabGateDecision, note: string): string {
  const lines = [
    `<!-- collab:gate gate=${stepId} decision=${decision} -->`,
    "",
    decision === "approve" ? "门禁已通过。" : "已退回修改。",
  ];
  if (note.trim()) lines.push(note.trim());
  return lines.join("\n");
}
