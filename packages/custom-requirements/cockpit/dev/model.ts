import type { Issue, IssueProperty } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import {
  resolveRequirementProperties,
  type RequirementSourceTrace,
  type RequirementType,
} from "../../model";
import { DEV_GATE_TITLES, type DevGateId } from "../../lifecycle";
import {
  linkedContractsForRequirement,
  requirementDeliveryEvidence,
  requirementRefs,
} from "../model";
import {
  requirementLifecycleState,
  requirementOriginLabel,
  requirementWorkbenchSlices,
  workbenchSliceLabel,
  workbenchStatusProjection,
  workbenchUrl,
  type WorkbenchRequirement,
} from "../workbench-model";
import {
  isLinearManualGate,
  linearNodeLabel,
  linearNodeOwnerLabel,
  linearPipelineNode,
  pipelineSignoffHref,
  type LinearNodeOwnerDirectory,
  type LinearPipelineOwner,
} from "../../linear-flow/pipeline-nodes";
import { stageOfStatusKey, type WorkbenchStageId } from "../../workflow-stages";
import { chainStageOfRow, type ChainStageResult } from "../../stage-chain/model";

/**
 * MULT-95 pure model for the dev workbench: delivery slices, G6–G9 pending
 * gates, split tree projection, direct-input parsing and release overview.
 */

export type DevZone = "overview" | "delivery" | "issues" | "collab" | "blueprint" | "release";
export const DEV_ZONES: readonly DevZone[] = [
  "overview",
  "delivery",
  "issues",
  "collab",
  "blueprint",
  "release",
];

export type DeliveryBucket = "ready" | "in_dev" | "released" | "retro_done";
export const DELIVERY_BUCKETS: readonly DeliveryBucket[] = [
  "ready",
  "in_dev",
  "released",
  "retro_done",
];

export function deliveryBucketOf(
  requirement: WorkbenchRequirement,
): DeliveryBucket | null {
  switch (requirementLifecycleState(requirement)) {
    case "ready_for_dev":
      return "ready";
    case "in_dev":
      return "in_dev";
    case "released":
      return "released";
    case "retro_done":
      return "retro_done";
    default:
      return null;
  }
}

export function groupDeliveryRequirements(
  requirements: readonly WorkbenchRequirement[],
): Record<DeliveryBucket, WorkbenchRequirement[]> {
  const groups: Record<DeliveryBucket, WorkbenchRequirement[]> = {
    ready: [],
    in_dev: [],
    released: [],
    retro_done: [],
  };
  for (const requirement of requirements) {
    const bucket = deliveryBucketOf(requirement);
    if (bucket) groups[bucket].push(requirement);
  }
  return groups;
}

/**
 * The delivery gate the requirement is waiting on, derived from its workflow
 * column. Released, retro-done and terminated requirements have none.
 */
export function pendingDevGateFor(requirement: WorkbenchRequirement): DevGateId | string | null {
  const state = requirementLifecycleState(requirement);
  if (state === "released" || state === "retro_done" || state === "terminated") return null;
  const statusKey = requirement.statusKey?.trim() ?? "";
  // The old eight-stage pipeline used station_7 as its 开发 column with gate_7.
  if (statusKey === "station_7") return "gate_7";
  // Linear pipeline manual gates (MULT-237); the other linear nodes are not legacy gates.
  const linearNode = linearPipelineNode(statusKey);
  if (linearNode) return linearNode.manualGate ? statusKey : null;
  // Unified v1.1 pipeline has one person gate: 业务审核 (biz_audit).
  if (statusKey === "biz_audit") return "biz_audit_review";
  if (statusKey === "design_spec" || statusKey === "ready" || statusKey === "in_progress" || statusKey === "code_review" || statusKey === "ready_to_release") {
    return null;
  }
  // Unified eight-stage pipeline has one person gate: 人工审核 (stage_6).
  if (statusKey.startsWith("stage_")) {
    if (statusKey === "stage_5" || statusKey === "stage_6") return "stage_6_review";
    return null;
  }
  if (statusKey === "gate_9") return "gate_9";
  if (
    statusKey === "gate_8" ||
    statusKey === "station_9"
  ) {
    return "gate_9";
  }
  if (
    statusKey === "gate_7" ||
    statusKey === "station_8"
  ) {
    return "gate_8";
  }
  if (
    statusKey === "gate_6" ||
    statusKey === "station_7"
  ) {
    return "gate_7";
  }
  if (state === "ready_for_dev" || state === "in_dev" || statusKey === "station_6") {
    return "gate_6";
  }
  return null;
}

export function devGateTitle(gateId: DevGateId | string): string {
  if (gateId === "biz_audit_review") return "业务审核";
  if (gateId === "stage_6_review") return "人工审核";
  const linearLabel = linearNodeLabel(gateId);
  if (linearLabel) return linearLabel;
  return DEV_GATE_TITLES[gateId as DevGateId] ?? gateId;
}

export interface DevNodeProjectionOptions {
  slug?: string | null;
  directory?: LinearNodeOwnerDirectory;
}

export interface DevNodeProjection {
  nodeKey: string;
  nodeLabel: string;
  chainStage: ChainStageResult;
  stageId: WorkbenchStageId | null;
  ownerKind: LinearPipelineOwner["kind"] | null;
  ownerLabel: string;
  manualGate: boolean;
  pendingConfirmation: boolean;
  nextActionLabel: string;
  signoffHref: string | null;
  unknown: boolean;
}

const DEV_OWNER_COPY = {
  ownerAgentFallback: "Agent",
  ownerMemberFallback: "成员",
  ownerUnassigned: "未指派",
};

/** MULT-237: node / owner / next-step projection for one dev workbench row. */
export function devNodeProjection(
  requirement: WorkbenchRequirement,
  options: DevNodeProjectionOptions = {},
): DevNodeProjection {
  const statusKey = requirement.statusKey?.trim() ?? "";
  const slug = options.slug?.trim() ?? "";
  const owner = requirement.pipelineOwner ?? null;
  const ownerKind = owner?.kind ?? null;
  const ownerLabel = linearNodeOwnerLabel(owner, options.directory, DEV_OWNER_COPY);
  const projection = workbenchStatusProjection(requirement);
  const chainStage = chainStageOfRow(requirement);

  if (projection.kind === "linear-node") {
    const node = projection.node;
    const pendingConfirmation = node.manualGate;
    return {
      nodeKey: node.key,
      nodeLabel: node.label,
      chainStage,
      stageId: stageOfStatusKey(node.key),
      ownerKind,
      ownerLabel,
      manualGate: node.manualGate,
      pendingConfirmation,
      nextActionLabel: node.nextActionLabel,
      signoffHref:
        pendingConfirmation && slug
          ? pipelineSignoffHref(slug, { identifier: requirement.id, statusKey: node.key })
          : null,
      unknown: false,
    };
  }

  if (projection.kind === "unknown") {
    return {
      nodeKey: statusKey,
      nodeLabel: requirement.status?.trim() || "待识别节点",
      chainStage,
      stageId: null,
      ownerKind,
      ownerLabel,
      manualGate: false,
      pendingConfirmation: false,
      nextActionLabel: "待识别",
      signoffHref: null,
      unknown: true,
    };
  }

  const gateId = pendingDevGateFor(requirement);
  return {
    nodeKey: statusKey,
    nodeLabel: requirement.status?.trim() || statusKey,
    chainStage,
    stageId: stageOfStatusKey(statusKey),
    ownerKind,
    ownerLabel,
    manualGate: false,
    pendingConfirmation: false,
    nextActionLabel: gateId ? devGateTitle(gateId) : "—",
    signoffHref: null,
    unknown: false,
  };
}

export interface DevPendingGateItem {
  requirementId: string;
  requirementTitle: string;
  gateId: DevGateId | string;
  gateTitle: string;
  /** MULT-237: manual gate waiting for a person's sign-off. */
  manualGate: boolean;
  identifier: string;
  signoffHref: string | null;
}

export interface DevEvidenceTotals {
  video: number;
  sandbox: number;
  link: number;
}

export interface DevRecentContract {
  contractId: string;
  version: number;
  wish: string;
  requirementId: string | null;
}

export interface DevOverview {
  counts: Record<DeliveryBucket, number>;
  pendingGates: DevPendingGateItem[];
  blocked: { requirementId: string; requirementTitle: string }[];
  evidenceMissing: { requirementId: string; requirementTitle: string }[];
  evidence: DevEvidenceTotals;
  recentContracts: DevRecentContract[];
}

function linkedRequirementIdOf(
  contract: ContractRecord,
  requirements: readonly WorkbenchRequirement[],
): string | null {
  const parent = (contract.parentIssueId ?? "").trim().toLowerCase();
  if (!parent) return null;
  for (const requirement of requirements) {
    if (requirementRefs(requirement).includes(parent)) return requirement.id;
  }
  return null;
}

export function devOverview(
  requirements: readonly WorkbenchRequirement[],
  contracts: readonly ContractRecord[],
  options: { slug?: string | null } = {},
): DevOverview {
  const slug = options.slug?.trim() ?? "";
  const groups = groupDeliveryRequirements(requirements);
  const pendingGates: DevPendingGateItem[] = [];
  const blocked: { requirementId: string; requirementTitle: string }[] = [];
  const evidenceMissing: { requirementId: string; requirementTitle: string }[] = [];
  const evidence: DevEvidenceTotals = { video: 0, sandbox: 0, link: 0 };

  for (const requirement of requirements) {
    const gateId = pendingDevGateFor(requirement);
    if (gateId) {
      const statusKey = requirement.statusKey?.trim() ?? "";
      const manualGate = isLinearManualGate(statusKey) && gateId === statusKey;
      pendingGates.push({
        requirementId: requirement.id,
        requirementTitle: requirement.title,
        gateId,
        gateTitle: devGateTitle(gateId),
        manualGate,
        identifier: requirement.id,
        signoffHref:
          manualGate && slug
            ? pipelineSignoffHref(slug, { identifier: requirement.id, statusKey })
            : null,
      });
    }
    if (requirement.blocked || requirement.group === "abnormal") {
      blocked.push({ requirementId: requirement.id, requirementTitle: requirement.title });
    }
    const linked = linkedContractsForRequirement(requirement, contracts);
    const evidenceForRequirement = requirementDeliveryEvidence(requirement, contracts);
    evidence.video += evidenceForRequirement.video;
    evidence.sandbox += evidenceForRequirement.sandbox;
    evidence.link += evidenceForRequirement.link;
    if (linked.length > 0 && evidenceForRequirement.items.length === 0) {
      evidenceMissing.push({
        requirementId: requirement.id,
        requirementTitle: requirement.title,
      });
    }
  }

  const recentContracts = [...contracts]
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, 5)
    .map((contract) => ({
      contractId: contract.id,
      version: contract.version,
      wish: contract.wish,
      requirementId: linkedRequirementIdOf(contract, requirements),
    }));

  return {
    counts: {
      ready: groups.ready.length,
      in_dev: groups.in_dev.length,
      released: groups.released.length,
      retro_done: groups.retro_done.length,
    },
    pendingGates,
    blocked,
    evidenceMissing,
    evidence,
    recentContracts,
  };
}

export interface SplitIssueNode {
  id: string;
  identifier: string;
  title: string;
  status: string;
  statusName: string;
  isContractTask: boolean;
}

/** Projects child issues of a requirement into the split-tree view. */
export function splitIssuesOf(children: readonly Issue[]): SplitIssueNode[] {
  return children.map((issue) => ({
    id: issue.id,
    identifier: issue.identifier || issue.id,
    title: issue.title,
    status: issue.status,
    statusName: issue.status_name?.trim() || issue.status,
    isContractTask: (issue.description ?? "").includes("<!-- omac:contract:v1 -->"),
  }));
}

export interface DirectInputDraft {
  title: string;
  description: string;
  requirementType: RequirementType;
}

export function validateDirectInput(draft: DirectInputDraft): string[] {
  const problems: string[] = [];
  if (!draft.title.trim()) problems.push("请输入需求标题。");
  if (draft.requirementType !== "标准" && draft.requirementType !== "轻量") {
    problems.push("需求类型必须是 标准 或 轻量。");
  }
  return problems;
}

export function directInputPayload(
  projectId: string,
  draft: DirectInputDraft,
): {
  projectId: string;
  title: string;
  description: string;
  requirementType: RequirementType;
  startPhase: "调研" | "研发";
} {
  const requirementType = draft.requirementType;
  return {
    projectId,
    title: draft.title.trim(),
    description: draft.description.trim(),
    requirementType,
    startPhase: requirementType === "轻量" ? "研发" : "调研",
  };
}

export interface CreatedRequirement {
  issueId: string;
  identifier?: string;
  requirementType?: string;
  projectId?: string;
}

export function parseDirectInputResponse(raw: unknown): CreatedRequirement | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const issue =
    record.issue && typeof record.issue === "object" && !Array.isArray(record.issue)
      ? (record.issue as Record<string, unknown>)
      : null;
  if (!issue) return null;
  const issueId = typeof issue.id === "string" ? issue.id.trim() : "";
  if (!issueId) return null;
  const identifier = typeof issue.identifier === "string" ? issue.identifier.trim() : "";
  return {
    issueId,
    ...(identifier ? { identifier } : {}),
    ...(typeof record.requirementType === "string"
      ? { requirementType: record.requirementType }
      : {}),
    ...(typeof record.projectId === "string" ? { projectId: record.projectId } : {}),
  };
}

/** Requirement row id (`identifier` when present) the created issue projects to. */
export function createdRequirementRef(created: CreatedRequirement): string {
  return created.identifier || created.issueId;
}

export interface StandardRequirementPropertyOp {
  propertyId: string;
  optionId: string;
}

/** Property ids needed to switch a lightweight requirement's 需求类型 to 标准. */
export function standardRequirementPropertyOp(
  definitions: readonly IssueProperty[],
): StandardRequirementPropertyOp | null {
  const ids = resolveRequirementProperties(definitions, "内部");
  const optionId = ids.requirementTypeOptionIds?.["标准"];
  if (!ids.requirementTypePropertyId || !optionId) return null;
  return { propertyId: ids.requirementTypePropertyId, optionId };
}

export function sourceTraceLines(trace: RequirementSourceTrace | undefined): {
  label: string;
  value: string;
}[] {
  if (!trace || !trace.present) return [];
  const lines: { label: string; value: string }[] = [];
  if (trace.source) lines.push({ label: "来源", value: trace.source });
  if (trace.materials.length > 0) lines.push({ label: "素材", value: trace.materials.join("、") });
  if (trace.knowledge.length > 0) {
    lines.push({ label: "知识条目", value: trace.knowledge.join("、") });
  }
  if (trace.stageDocs.length > 0) {
    lines.push({ label: "阶段文档", value: trace.stageDocs.join("、") });
  }
  if (trace.feedback) lines.push({ label: "外部反馈", value: trace.feedback });
  if (trace.directInputBy) {
    lines.push({ label: "工程师直接输入", value: trace.directInputBy });
  }
  if (trace.note) lines.push({ label: "备注", value: trace.note });
  return lines;
}

export function requirementMetaLine(requirement: WorkbenchRequirement): {
  origin: string;
  type: string;
  startPhase: string;
} {
  return {
    origin: requirementOriginLabel(requirement),
    type: requirement.requirementType ?? "标准",
    startPhase: requirement.startPhase ?? "调研",
  };
}

/** Requirement list rows for the release/retro zone. */
export function releaseRequirements(
  requirements: readonly WorkbenchRequirement[],
): WorkbenchRequirement[] {
  const groups = groupDeliveryRequirements(requirements);
  return [...groups.released, ...groups.retro_done];
}

/** 占位分组最多直接列出的条目数，超出部分提示去文档工作台查看。 */
export const PENDING_ANALYSIS_ITEM_LIMIT = 5;

/**
 * 研发工作台「待分析通过」候选：仍在文档工作台切片、且不在研发切片中的需求。
 * - 纯函数、无 React / 无 I/O，保持入参顺序。
 * - 文档切片口径与 sliceRequirements(projectRows, "docs") 同源；
 *   同时排除 devRequirements 中的 id，防止过期 workbenchSlices 造成双重展示。
 */
export function pendingAnalysisRequirements(
  projectRequirements: readonly WorkbenchRequirement[],
  devRequirements: readonly WorkbenchRequirement[],
): WorkbenchRequirement[] {
  const devIds = new Set(devRequirements.map((row) => row.id));
  return projectRequirements.filter((row) => {
    if (devIds.has(row.id)) return false;
    const slices = requirementWorkbenchSlices(row);
    return slices.includes("docs") && !slices.includes("dev");
  });
}

/**
 * 占位项「当前阶段」文案：
 * 1) candidate / analyzing 阶段优先取文档切片标签（backlog / todo 等线性节点也统一显示
 *    「待分析」，analyzing 显示「分析中」），与文档工作台口径保持一致；
 * 2) 其他阶段优先线性流程节点：linearNodeLabel(statusKey)；
 * 3) 再取文档切片标签 workbenchSliceLabel("docs", row)；
 * 4) 兜底 requirement.status?.trim() || "待分析"。
 */
export function pendingAnalysisStageLabel(requirement: WorkbenchRequirement): string {
  const state = requirementLifecycleState(requirement);
  if (state === "candidate" || state === "analyzing") {
    return workbenchSliceLabel("docs", requirement);
  }
  return (
    linearNodeLabel(requirement.statusKey) ??
    workbenchSliceLabel("docs", requirement) ??
    (requirement.status?.trim() || "待分析")
  );
}

/** 文档工作台深链：复用既有 req 选中契约，不新增 URL 参数。 */
export function pendingAnalysisDocsHref(
  slug: string,
  projectId: string,
  requirementId?: string | null,
): string {
  return workbenchUrl(slug, "docs", { project: projectId, req: requirementId ?? null });
}
