import { paths } from "@multica/core/paths";
import type { IssueWorkflow, IssueWorkflowHandlerType } from "@multica/core/types";

/**
 * MULT-237: one shared vocabulary for the linear R&D pipeline nodes. Labels
 * follow `pipeline/workflow.yaml` `statuses.*.station`; the three cockpits
 * (docs / dev / pipeline console) read these values instead of keeping their
 * own copies. "人工门禁" is a `manualGate` attribute, never part of a node name.
 */

export type LinearPipelineStatusKey =
  | "todo"
  | "flow_design"
  | "flow_design_review"
  | "station_7"
  | "stage_4"
  | "flow_review"
  | "flow_merge"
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
  nextKey: LinearPipelineStatusKey | null;
  backKey: LinearPipelineStatusKey | null;
  nextActionLabel: string;
}

export const LINEAR_PIPELINE_STATUS_KEYS: readonly LinearPipelineStatusKey[] = [
  "todo",
  "flow_design",
  "flow_design_review",
  "station_7",
  "stage_4",
  "flow_review",
  "flow_merge",
  "done",
  "cancelled",
];

export const LINEAR_PIPELINE_NODES: Readonly<Record<LinearPipelineStatusKey, LinearPipelineNodeSpec>> = {
  todo: {
    key: "todo",
    label: "待办",
    stage: "analysis",
    lifecycle: "candidate",
    devSlice: false,
    handlerKind: "none",
    manualGate: false,
    nextKey: "flow_design",
    backKey: null,
    nextActionLabel: "负责人确认后进入方案设计",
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
    backKey: null,
    nextActionLabel: "等待方案设计完成",
  },
  flow_design_review: {
    key: "flow_design_review",
    label: "方案设计确认",
    stage: "design",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "member",
    manualGate: true,
    nextKey: "station_7",
    backKey: "flow_design",
    nextActionLabel: "去签认",
  },
  station_7: {
    key: "station_7",
    label: "开发",
    stage: "develop",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "stage_4",
    backKey: "flow_design",
    nextActionLabel: "等待开发与自测",
  },
  stage_4: {
    key: "stage_4",
    label: "业务测试",
    stage: "test",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "flow_review",
    backKey: "station_7",
    nextActionLabel: "等待业务测试",
  },
  flow_review: {
    key: "flow_review",
    label: "人工审核",
    stage: "review",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "member",
    manualGate: true,
    nextKey: "flow_merge",
    backKey: "stage_4",
    nextActionLabel: "去签认",
  },
  flow_merge: {
    key: "flow_merge",
    label: "代码合并",
    stage: "release",
    lifecycle: "in_dev",
    devSlice: true,
    handlerKind: "agent",
    manualGate: false,
    nextKey: "done",
    backKey: "flow_review",
    nextActionLabel: "等待代码合并",
  },
  done: {
    key: "done",
    label: "完成",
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
    label: "取消",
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

const LINEAR_KEY_SET = new Set<string>(LINEAR_PIPELINE_STATUS_KEYS);

export function isLinearPipelineStatus(statusKey: string | null | undefined): statusKey is LinearPipelineStatusKey {
  return LINEAR_KEY_SET.has(statusKey?.trim() ?? "");
}

export function linearPipelineNode(statusKey: string | null | undefined): LinearPipelineNodeSpec | null {
  return isLinearPipelineStatus(statusKey) ? LINEAR_PIPELINE_NODES[statusKey.trim() as LinearPipelineStatusKey] : null;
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
  const key = statusKey?.trim() ?? "";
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
