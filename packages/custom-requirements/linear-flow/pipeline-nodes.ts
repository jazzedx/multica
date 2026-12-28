import { paths } from "@multica/core/paths";
import type { IssueWorkflow, IssueWorkflowHandlerType } from "@multica/core/types";

/**
 * MULT-237: one shared vocabulary for the linear R&D pipeline nodes. Labels,
 * routes and gate attributes follow `server/internal/custom/linearflow/config/default/pipeline.yaml`;
 * the cockpits (docs / dev / pipeline console) read these values instead of
 * keeping their own copies. "人工门禁" is a `manualGate` attribute, never part
 * of a node name.
 */

export type LinearPipelineStatusKey =
  | "backlog"
  | "todo"
  | "flow_design"
  | "flow_design_review"
  | "flow_dev"
  | "flow_self_review"
  | "flow_test"
  | "flow_review"
  | "flow_merge"
  | "blocked"
  | "done"
  | "cancelled";

export type LinearPipelineStageKey =
  | "analysis"
  | "design"
  | "develop"
  | "test"
  | "review"
  | "release"
  | "retro";

export type LinearPipelineOwnerKind = "agent" | "member" | "squad";

export interface LinearPipelineNodeSpec {
  key: LinearPipelineStatusKey;
  label: string;
  /** Fixed workbench stage the node projects onto; cancelled has none. */
  stage: LinearPipelineStageKey | null;
  /** Lifecycle the node projects to in the workbench model. */
  lifecycle: "candidate" | "in_dev" | "released" | "terminated";
  /** Whether the node belongs to the dev slice. */
  devSlice: boolean;
  handlerKind: IssueWorkflowHandlerType;
  manualGate: boolean;
  blocked?: boolean;
  nextKey: LinearPipelineStatusKey | null;
  backKey: LinearPipelineStatusKey | null;
  nextActionLabel: string;
}

export const LINEAR_PIPELINE_STATUS_KEYS: readonly LinearPipelineStatusKey[] = [
  "backlog",
  "todo",
  "flow_design",
  "flow_design_review",
  "flow_dev",
  "flow_self_review",
  "flow_test",
  "flow_review",
  "flow_merge",
  "blocked",
  "done",
  "cancelled",
];

/** Legacy status keys kept for existing workspaces and bookmarked issues. */
export const LINEAR_PIPELINE_LEGACY_ALIASES: Readonly<Record<string, LinearPipelineStatusKey>> = {
  station_7: "flow_dev",
  stage_4: "flow_test",
  flow_blocked: "blocked",
};

export const LINEAR_PIPELINE_NODES: Readonly<Record<LinearPipelineStatusKey, LinearPipelineNodeSpec>> = {
  backlog: {
    key: "backlog",
    label: "需求池",
    stage: "analysis",
    lifecycle: "candidate",
    devSlice: false,
    handlerKind: "none",
    manualGate: false,
    nextKey: "todo",
    backKey: null,
    nextActionLabel: "确认排期后进入待办",
  },
  todo: {
    key: "todo",
    label: "待办",
    stage: "analysis",
    lifecycle: "candidate",
    devSlice: false,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "flow_design_review",
    backKey: null,
    nextActionLabel: "等待方案设计完成",
  },
  flow_design: {
    key: "flow_design",
    label: "方案设计",
    stage: "design",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "flow_design_review",
    backKey: "todo",
    nextActionLabel: "等待方案设计完成",
  },
  flow_design_review: {
    key: "flow_design_review",
    label: "方案确认",
    stage: "design",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "member",
    manualGate: true,
    nextKey: "flow_dev",
    backKey: "flow_design",
    nextActionLabel: "去签认",
  },
  flow_dev: {
    key: "flow_dev",
    label: "开发中",
    stage: "develop",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "flow_self_review",
    backKey: "flow_design",
    nextActionLabel: "等待开发与自测",
  },
  flow_self_review: {
    key: "flow_self_review",
    label: "AI 代码自审",
    stage: "test",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "flow_test",
    backKey: "flow_dev",
    nextActionLabel: "等待 AI 代码自审",
  },
  flow_test: {
    key: "flow_test",
    label: "业务验证",
    stage: "test",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "flow_review",
    backKey: "flow_dev",
    nextActionLabel: "等待业务验证",
  },
  flow_review: {
    key: "flow_review",
    label: "人工验收",
    stage: "review",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "member",
    manualGate: true,
    nextKey: "flow_merge",
    backKey: "flow_dev",
    nextActionLabel: "去签认",
  },
  flow_merge: {
    key: "flow_merge",
    label: "待合并/批量发版",
    stage: "release",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "done",
    backKey: "flow_dev",
    nextActionLabel: "等待合并发版",
  },
  blocked: {
    key: "blocked",
    label: "阻塞/需介入",
    stage: "review",
    lifecycle: "candidate",
    devSlice: true,
    handlerKind: "member",
    manualGate: false,
    blocked: true,
    nextKey: "flow_dev",
    backKey: "flow_design",
    nextActionLabel: "负责人介入处理",
  },
  done: {
    key: "done",
    label: "已完成",
    stage: "release",
    lifecycle: "released",
    devSlice: true,
    handlerKind: "none",
    manualGate: false,
    nextKey: null,
    backKey: null,
    nextActionLabel: "已交付",
  },
  cancelled: {
    key: "cancelled",
    label: "已取消",
    stage: null,
    lifecycle: "terminated",
    devSlice: false,
    handlerKind: "none",
    manualGate: false,
    nextKey: null,
    backKey: null,
    nextActionLabel: "已取消",
  },
};

/** Every workflow status label the UI may show, keyed by status key. */
export const WORKFLOW_STATUS_LABELS: Readonly<Record<string, string>> = {
  backlog: "需求池",
  ...Object.fromEntries(
    LINEAR_PIPELINE_STATUS_KEYS.map((key) => [key, LINEAR_PIPELINE_NODES[key].label]),
  ),
};

export function workflowStatusLabel(key: string | null | undefined): string | null {
  const normalized = normalizeLinearStatusKey(key);
  if (!normalized) return null;
  return WORKFLOW_STATUS_LABELS[normalized] ?? null;
}

function normalizeLinearStatusKey(statusKey: string | null | undefined): string | null {
  const key = statusKey?.trim() ?? "";
  if (!key) return null;
  return LINEAR_PIPELINE_LEGACY_ALIASES[key] ?? key;
}

export function isLinearPipelineStatus(statusKey: string | null | undefined): statusKey is LinearPipelineStatusKey {
  const key = normalizeLinearStatusKey(statusKey);
  return key !== null && Object.prototype.hasOwnProperty.call(LINEAR_PIPELINE_NODES, key);
}

export function linearPipelineNode(statusKey: string | null | undefined): LinearPipelineNodeSpec | null {
  const key = normalizeLinearStatusKey(statusKey);
  if (!key || !Object.prototype.hasOwnProperty.call(LINEAR_PIPELINE_NODES, key)) return null;
  return LINEAR_PIPELINE_NODES[key as LinearPipelineStatusKey];
}

export function linearNodeLabel(statusKey: string | null | undefined): string | null {
  return linearPipelineNode(statusKey)?.label ?? null;
}

export function isLinearManualGate(statusKey: string | null | undefined): boolean {
  return linearPipelineNode(statusKey)?.manualGate ?? false;
}

export function linearNextActionLabel(statusKey: string | null | undefined): string | null {
  return linearPipelineNode(statusKey)?.nextActionLabel ?? null;
}

export function linearNextActions(): Readonly<Record<LinearPipelineStatusKey, string>> {
  return Object.fromEntries(
    LINEAR_PIPELINE_STATUS_KEYS.map((key) => [key, LINEAR_PIPELINE_NODES[key].nextActionLabel]),
  ) as Record<LinearPipelineStatusKey, string>;
}

export interface PipelineSignoffTarget {
  identifier?: string | null;
  statusKey?: string | null;
  signoffId?: string | null;
}

/** Deep link from the workbench to the console's "待我确认" sign-in inbox. */
export function pipelineSignoffHref(slug: string, target: PipelineSignoffTarget = {}): string {
  const base = paths.workspace(slug).cockpitPipeline();
  const params = new URLSearchParams();
  params.set("view", "inbox");
  const issue = target.identifier?.trim();
  const status = target.statusKey?.trim();
  const signoff = target.signoffId?.trim();
  if (issue) params.set("issue", issue);
  if (issue && status) params.set("status", status);
  if (issue && signoff) params.set("signoff", signoff);
  return `${base}#${params.toString()}`;
}

export interface LinearPipelineOwner {
  kind: LinearPipelineOwnerKind;
  id: string;
}

export interface LinearNodeOwnerDirectory {
  agents?: Readonly<Record<string, string>>;
  members?: Readonly<Record<string, string>>;
  squads?: Readonly<Record<string, string>>;
}

/** Owner configured on the workflow step for `statusKey`; null when unbound/unconfigured. */
export function linearNodeOwnerOf(
  workflow: IssueWorkflow | null | undefined,
  projectId: string | null | undefined,
  statusKey: string | null | undefined,
): LinearPipelineOwner | null {
  if (!workflow) return null;
  if (projectId && workflow.project_ids.length > 0 && !workflow.project_ids.includes(projectId)) return null;
  const key = normalizeLinearStatusKey(statusKey);
  if (!key) return null;
  const step = workflow.steps.find((entry) => entry.status_key === key);
  if (!step) return null;
  const { type, id } = step.handler;
  if (type !== "agent" && type !== "member" && type !== "squad") return null;
  const ownerId = id?.trim();
  return ownerId ? { kind: type, id: ownerId } : null;
}

export function linearNodeOwnerLabel(
  owner: LinearPipelineOwner | null | undefined,
  directory: LinearNodeOwnerDirectory = {},
  copy: { ownerAgentFallback?: string; ownerMemberFallback?: string; ownerUnassigned?: string } = {},
): string {
  if (!owner) return copy.ownerUnassigned ?? "未指派";
  if (owner.kind === "agent") return directory.agents?.[owner.id] ?? copy.ownerAgentFallback ?? "Agent";
  if (owner.kind === "member") return directory.members?.[owner.id] ?? copy.ownerMemberFallback ?? "成员";
  return directory.squads?.[owner.id] ?? "团队";
}
