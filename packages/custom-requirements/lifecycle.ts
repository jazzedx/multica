import { parseSpecItems } from "./collab/analysis-brief";
import type { RequirementGroupId } from "./delivery-control/model";
import type { RequirementSourceTrace, RequirementStartPhase, RequirementType } from "./model";
import { LINEAR_PIPELINE_NODES, isLinearPipelineStatus } from "./linear-flow/pipeline-nodes";

/**
 * MULT-92: the requirement lifecycle, progress stages, workbench slices and
 * G2–G5 release rules. Everything here is a derived view — no lifecycle state
 * is persisted. The five stages stay the progress vocabulary; lightweight
 * requirements start late and leave the earlier stages out of the denominator.
 */

export type RequirementLifecycleState =
  | "candidate"
  | "analyzing"
  | "ready_for_dev"
  | "in_dev"
  | "released"
  | "retro_done"
  | "terminated"
  | "unknown";

export const REQUIREMENT_LIFECYCLE_STATES: readonly RequirementLifecycleState[] = [
  "candidate",
  "analyzing",
  "ready_for_dev",
  "in_dev",
  "released",
  "retro_done",
  "terminated",
  "unknown",
];

export const LIFECYCLE_LABELS: Readonly<Record<RequirementLifecycleState, string>> = {
  candidate: "候选",
  analyzing: "分析中",
  ready_for_dev: "可研发",
  in_dev: "研发中",
  released: "已发布",
  retro_done: "复盘完成",
  terminated: "已终止或已取消",
  unknown: "待识别",
};

export type LifecycleStageKey = "research" | "analysis" | "development" | "release" | "retro";

export const LIFECYCLE_STAGES: readonly { key: LifecycleStageKey; label: string }[] = [
  { key: "research", label: "调研" },
  { key: "analysis", label: "分析" },
  { key: "development", label: "研发" },
  { key: "release", label: "发布" },
  { key: "retro", label: "复盘" },
];

const STAGE_ORDER: Readonly<Record<LifecycleStageKey, number>> = {
  research: 0,
  analysis: 1,
  development: 2,
  release: 3,
  retro: 4,
};

const START_PHASE_STAGE: Readonly<Record<RequirementStartPhase, LifecycleStageKey>> = {
  调研: "research",
  分析: "analysis",
  研发: "development",
};

export interface StageAvailability {
  key: LifecycleStageKey;
  label: string;
  applicable: boolean;
  /** "不适用" for the lightweight pre-stage slots; null otherwise. */
  displayNote: string | null;
}

/**
 * Which five stages apply to a requirement. A lightweight requirement skips
 * the stages before its start phase: those show 不适用 and are not counted in
 * the progress denominator. Standard requirements run the full five stages.
 */
export function requirementStages(
  requirementType: RequirementType,
  startPhase: RequirementStartPhase,
): StageAvailability[] {
  const start = STAGE_ORDER[START_PHASE_STAGE[startPhase]];
  return LIFECYCLE_STAGES.map((stage) => {
    const applicable = requirementType === "标准" || STAGE_ORDER[stage.key] >= start;
    return {
      key: stage.key,
      label: stage.label,
      applicable,
      displayNote: applicable ? null : "不适用",
    };
  });
}

/** Stages that count toward a requirement's progress denominator. */
export function progressStages(
  requirementType: RequirementType,
  startPhase: RequirementStartPhase,
): LifecycleStageKey[] {
  return requirementStages(requirementType, startPhase)
    .filter((stage) => stage.applicable)
    .map((stage) => stage.key);
}

export function progressDenominator(
  requirementType: RequirementType,
  startPhase: RequirementStartPhase,
): number {
  return progressStages(requirementType, startPhase).length;
}

export interface RequirementArtifact {
  kind?: string | null;
  title?: string | null;
  step?: string | null;
  docId?: string | null;
}

export interface RequirementLifecycleInput {
  statusKey?: string | null;
  status?: string | null;
  group?: RequirementGroupId;
  requirementType: RequirementType;
  startPhase: RequirementStartPhase;
  /** Approved gate ids from the root timeline (pipeline:gate markers). */
  approvedGates?: readonly string[];
  /** Registered artifacts from the root timeline (pipeline:artifact markers). */
  artifacts?: readonly RequirementArtifact[];
  /** Blocking is an orthogonal marker, never a lifecycle state of its own. */
  blocked?: boolean;
  cancelled?: boolean;
}

export interface RequirementLifecycleView {
  state: RequirementLifecycleState;
  label: string;
  /** Five-stage axis the state sits on; null when terminated. */
  stage: LifecycleStageKey | null;
  /** Orthogonal blocked marker. */
  blocked: boolean;
  stages: StageAvailability[];
  applicableStages: LifecycleStageKey[];
  skippedStages: LifecycleStageKey[];
  progressDenominator: number;
}

const ANALYSIS_STATUS_KEYS = new Set([
  "station_2",
  "gate_2",
  "station_3",
  "gate_3",
  "station_4",
  "gate_4",
  "station_5",
  "gate_5",
]);

const DEV_STATUS_KEYS = new Set([
  "station_6",
  "gate_6",
  "station_7",
  "gate_7",
  "station_8",
  "gate_8",
  "station_9",
  "gate_9",
]);

/** Unified v1.1 pipeline columns: their progress is the status key itself, not the old G-gates. */
const V11_ANALYSIS_STATUS_KEYS = new Set(["design_spec"]);
const V11_READY_STATUS_KEYS = new Set(["ready"]);
const V11_DEV_STATUS_KEYS = new Set(["in_progress", "code_review", "biz_audit", "ready_to_release"]);

/** Whether a standard requirement in this column needs gate/artifact evidence from its timeline. */
export function statusNeedsGateEvidence(statusKey: string | null | undefined): boolean {
  const key = statusKey?.trim() ?? "";
  if (isLinearPipelineStatus(key) || key === "flow_test") return false;
  if (V11_ANALYSIS_STATUS_KEYS.has(key) || V11_READY_STATUS_KEYS.has(key) || V11_DEV_STATUS_KEYS.has(key)) {
    return false;
  }
  return ANALYSIS_STATUS_KEYS.has(key) || DEV_STATUS_KEYS.has(key);
}

const RELEASED_STATUS_KEYS = new Set(["released", "done"]);
const ARCHIVED_STATUS_KEYS = new Set(["archived"]);
const TERMINATED_NAME = /终止|取消/;
const RELEASED_NAME = /已发布/;
const BLOCKED_NAME = /阻塞/;

/** Joins a verb/prefix with a gate title, keeping a space before Latin-initial titles. */
export function withGateTitle(prefix: string, title: string): string {
  return /^[A-Za-z0-9]/.test(title) ? `${prefix} ${title}` : `${prefix}${title}`;
}

export const ANALYSIS_GATE_SEQUENCE = ["gate_2", "gate_3", "gate_4", "gate_5"] as const;
export type AnalysisGateId = (typeof ANALYSIS_GATE_SEQUENCE)[number];

export const ANALYSIS_GATE_TITLES: Readonly<Record<AnalysisGateId, string>> = {
  gate_2: "范围确认",
  gate_3: "PRD 确认",
  gate_4: "设计确认",
  gate_5: "契约确认",
};

/** Short readable badge labels for the analysis gates. */
export const ANALYSIS_GATE_SHORT_LABELS: Readonly<Record<AnalysisGateId, string>> = {
  gate_2: "范围",
  gate_3: "PRD",
  gate_4: "设计",
  gate_5: "契约",
};

function artifactKindOf(artifact: RequirementArtifact): "prd" | "ued" | "contract" | "architecture" | null {
  const kind = (artifact.kind ?? "").toLowerCase();
  if (kind === "prd" || kind === "ued") return kind;
  if (kind === "contract" || kind === "adr" || kind === "data_model") return "contract";
  if (kind === "architecture" || kind === "4a" || kind === "arch") return "architecture";
  const title = artifact.title ?? "";
  const prd = /PRD/i.test(title);
  const ued = /UED|交互|设计/i.test(title);
  if (prd && !ued) return "prd";
  if (ued && !prd) return "ued";
  if (/契约|合同|ADR|数据模型|API/i.test(title)) return "contract";
  if (/4A|架构/.test(title)) return "architecture";
  return null;
}

export interface AnalysisArtifactReport {
  prd: RequirementArtifact[];
  ued: RequirementArtifact[];
  contract: RequirementArtifact[];
  architecture: RequirementArtifact[];
  current: {
    prd?: RequirementArtifact;
    ued?: RequirementArtifact;
    contract?: RequirementArtifact;
    architecture?: RequirementArtifact;
  };
}

/** Splits the timeline's registered artifacts by the analysis product they hold. */
export function analysisArtifacts(artifacts: readonly RequirementArtifact[] = []): AnalysisArtifactReport {
  const report: AnalysisArtifactReport = {
    prd: [],
    ued: [],
    contract: [],
    architecture: [],
    current: {},
  };
  for (const artifact of artifacts) {
    const kind = artifactKindOf(artifact);
    if (!kind) continue;
    report[kind].push(artifact);
    report.current[kind] = artifact;
  }
  return report;
}

/** G5 handoff requires the analysis products (PRD, UED, contract) to be registered. */
export function analysisArtifactsComplete(artifacts: readonly RequirementArtifact[] = []): boolean {
  const report = analysisArtifacts(artifacts);
  return Boolean(report.current.prd && report.current.ued && report.current.contract);
}

/** Whether a standard requirement is released from analysis into the dev workbench. */
export function analysisReleased(
  approvedGates: readonly string[] | undefined,
  artifacts: readonly RequirementArtifact[] | undefined,
): boolean {
  if (!approvedGates?.includes("gate_5")) return false;
  return analysisArtifactsComplete(artifacts);
}

function isTerminated(input: RequirementLifecycleInput): boolean {
  if (input.cancelled) return true;
  const statusKey = input.statusKey?.trim() ?? "";
  const status = input.status?.trim() ?? "";
  if (statusKey === "cancelled" || input.group === "terminal") return true;
  return TERMINATED_NAME.test(status);
}

function stageOfState(state: RequirementLifecycleState): LifecycleStageKey | null {
  switch (state) {
    case "candidate":
      return "research";
    case "analyzing":
    case "ready_for_dev":
      return "analysis";
    case "in_dev":
    case "unknown":
      return "development";
    case "released":
      return "release";
    case "retro_done":
      return "retro";
    default:
      return null;
  }
}

/**
 * Derives the seven-state lifecycle from the issue's status column plus the
 * root timeline's gate/artifact evidence. When gate evidence is supplied, a
 * status dragged into dev columns without gate_5 never counts as 可研发/研发中;
 * it stays 分析中. Blocking is reported alongside, not as a state.
 */
export function requirementLifecycle(input: RequirementLifecycleInput): RequirementLifecycleView {
  const statusKey = input.statusKey?.trim() ?? "";
  const status = input.status?.trim() ?? "";
  const stages = requirementStages(input.requirementType, input.startPhase);
  const applicableStages = stages.filter((stage) => stage.applicable).map((stage) => stage.key);
  const skippedStages = stages.filter((stage) => !stage.applicable).map((stage) => stage.key);
  const blocked =
    input.blocked ?? (statusKey === "blocked" || BLOCKED_NAME.test(status) || Boolean(input.group === "abnormal" && BLOCKED_NAME.test(status)));

  let state: RequirementLifecycleState;
  if (isTerminated(input)) {
    state = "terminated";
  } else if (ARCHIVED_STATUS_KEYS.has(statusKey)) {
    state = "retro_done";
  } else if (RELEASED_STATUS_KEYS.has(statusKey) || RELEASED_NAME.test(status)) {
    state = "released";
  } else if (input.requirementType === "轻量") {
    // The front stages are skipped; a lightweight requirement is delivered
    // through G6–G9 from the moment it enters the pool.
    state = "in_dev";
  } else if (isLinearPipelineStatus(statusKey)) {
    // MULT-237: linear pipeline nodes project explicitly; they never wait on
    // the old gate_5 timeline evidence.
    state = LINEAR_PIPELINE_NODES[statusKey].lifecycle;
  } else if (statusKey === "flow_test") {
    // flow_test is linearflow's business validation stage: in dev and never waiting on gate_5 evidence.
    state = "in_dev";
  } else {
    const hasGateEvidence = input.approvedGates !== undefined;
    const gate5Approved = input.approvedGates?.includes("gate_5") ?? false;
    const artifactsComplete = analysisArtifactsComplete(input.artifacts);
    const inDevColumn = DEV_STATUS_KEYS.has(statusKey);

    if (V11_DEV_STATUS_KEYS.has(statusKey)) {
      state = "in_dev";
    } else if (V11_READY_STATUS_KEYS.has(statusKey)) {
      state = "ready_for_dev";
    } else if (V11_ANALYSIS_STATUS_KEYS.has(statusKey)) {
      state = "analyzing";
    } else if (hasGateEvidence && !gate5Approved) {
      // A dragged status column is not a legitimate release: only evidence
      // recorded on the requirement moves it past analysis.
      state = "analyzing";
    } else if (inDevColumn) {
      state = "in_dev";
    } else if (gate5Approved && artifactsComplete) {
      state = "ready_for_dev";
    } else if (ANALYSIS_STATUS_KEYS.has(statusKey) || (input.group === "abnormal" && ANALYSIS_STATUS_KEYS.has(statusKey))) {
      state = "analyzing";
    } else if (
      statusKey === "backlog" ||
      statusKey === "todo" ||
      statusKey === "blocked" ||
      statusKey === "station_1" ||
      statusKey === "gate_1"
    ) {
      state = "candidate";
    } else if (statusKey === "" || input.group === "human") {
      state = "candidate";
    } else {
      // MULT-237: an unrecognised status key is reported explicitly instead of
      // silently falling back to "analyzing".
      state = "unknown";
    }
  }

  return {
    state,
    label: LIFECYCLE_LABELS[state],
    stage: stageOfState(state),
    blocked,
    stages,
    applicableStages,
    skippedStages,
    progressDenominator: applicableStages.length,
  };
}

export type RequirementWorkbenchSlice = "research" | "docs" | "dev";
export type RequirementOrigin = "pool" | "analysis_passed" | "direct_input";

export interface RequirementSliceInput {
  requirementType: RequirementType;
  lifecycle: RequirementLifecycleView;
  sourceTrace?: RequirementSourceTrace;
}

/** Where a requirement entered the dev workbench from. */
export function requirementOriginOf(input: RequirementSliceInput): RequirementOrigin {
  if (input.sourceTrace?.directInputBy) return "direct_input";
  if (
    input.lifecycle.state === "ready_for_dev" ||
    input.lifecycle.state === "in_dev" ||
    input.lifecycle.state === "released" ||
    input.lifecycle.state === "retro_done"
  ) {
    return "analysis_passed";
  }
  return "pool";
}

/**
 * The workbench slices a requirement belongs to:
 * - 调研: candidate / produced items;
 * - 文档: standard requirements waiting for analysis or analyzing;
 * - 研发: released standard requirements (分析通过) and every lightweight direct input.
 * A terminated requirement enters no working slice.
 */
export function requirementSlicesOf(input: RequirementSliceInput): RequirementWorkbenchSlice[] {
  const { state } = input.lifecycle;
  if (state === "terminated") return [];
  const slices: RequirementWorkbenchSlice[] = [];
  if (state === "candidate") slices.push("research");
  if (input.requirementType === "标准" && (state === "candidate" || state === "analyzing")) {
    slices.push("docs");
  }
  if (
    state === "ready_for_dev" ||
    state === "in_dev" ||
    state === "released" ||
    state === "retro_done" ||
    state === "unknown"
  ) {
    slices.push("dev");
  }
  return slices;
}

/** The gate that must be approved next, or null once G5 is through. */
export function nextAnalysisGate(approvedGates: readonly string[] = []): AnalysisGateId | null {
  return ANALYSIS_GATE_SEQUENCE.find((gate) => !approvedGates.includes(gate)) ?? null;
}

export const DEV_GATE_SEQUENCE = ["gate_6", "gate_7", "gate_8", "gate_9"] as const;
export type DevGateId = (typeof DEV_GATE_SEQUENCE)[number];

export const DEV_GATE_TITLES: Readonly<Record<DevGateId, string>> = {
  gate_6: "粒度确认",
  gate_7: "提测确认",
  gate_8: "验收确认",
  gate_9: "发布确认",
};

export function isDevGateId(gateId: string): gateId is DevGateId {
  return (DEV_GATE_SEQUENCE as readonly string[]).includes(gateId);
}

/** The delivery gate that must be approved next, or null once G9 is through. */
export function nextDevGate(approvedGates: readonly string[] = []): DevGateId | null {
  return DEV_GATE_SEQUENCE.find((gate) => !approvedGates.includes(gate)) ?? null;
}

/**
 * G6→G9 order enforcement. Standard requirements must pass G5 first;
 * lightweight requirements start directly at G6.
 */
export function devGateProblems(
  gateId: string,
  approvedGates: readonly string[] = [],
  requirementType: RequirementType = "标准",
): string[] {
  if (!isDevGateId(gateId)) return [`未知研发门禁：${gateId}`];
  const index = (DEV_GATE_SEQUENCE as readonly string[]).indexOf(gateId);
  const problems: string[] = [];
  if (requirementType === "标准" && !approvedGates.includes("gate_5")) {
    problems.push("必须先通过契约确认");
  }
  for (const earlier of DEV_GATE_SEQUENCE.slice(0, index)) {
    if (!approvedGates.includes(earlier)) {
      problems.push(withGateTitle("必须先通过", DEV_GATE_TITLES[earlier]));
    }
  }
  return problems;
}

/** Target workflow column after a G6–G9 approval; G9 moves the requirement to released. */
export function devGateTargetStatus(gateId: DevGateId): string {
  return gateId === "gate_9" ? "released" : gateId;
}

/** G2→G5 order enforcement for a standard requirement. */
export function analysisGateProblems(
  gateId: string,
  approvedGates: readonly string[] = [],
): string[] {
  const index = (ANALYSIS_GATE_SEQUENCE as readonly string[]).indexOf(gateId);
  if (index < 0) return [`未知分析门禁：${gateId}`];
  const problems: string[] = [];
  for (const earlier of ANALYSIS_GATE_SEQUENCE.slice(0, index)) {
    if (!approvedGates.includes(earlier)) {
      problems.push(withGateTitle("必须先通过", ANALYSIS_GATE_TITLES[earlier]));
    }
  }
  return problems;
}

/**
 * G3 PRD gate: every `### REQ-xxx` rule must carry at least one verifiable
 * acceptance criterion, and a PRD without any rule block is not ready to freeze.
 */
export function prdApprovalProblems(prdContent: string | null | undefined): string[] {
  const items = parseSpecItems(prdContent ?? "");
  if (items.length === 0) return ["PRD 还没有 REQ 规则条目"];
  return items
    .filter((item) => item.acceptanceCriteria.length === 0)
    .map((item) => `${item.id} 缺少可验证验收标准`);
}

/** Artifacts a gate depends on, beyond the universal ordering rule. */
export function gateArtifactProblems(
  gateId: string,
  artifacts: readonly RequirementArtifact[] = [],
  options: { architectureChanged?: boolean } = {},
): string[] {
  const report = analysisArtifacts(artifacts);
  switch (gateId) {
    case "gate_3":
      return report.current.prd ? [] : ["PRD 确认需要先登记 PRD 阶段文档"];
    case "gate_4":
      return report.current.ued ? [] : ["设计确认需要先登记 UED 阶段文档"];
    case "gate_5": {
      const problems: string[] = [];
      if (!report.current.prd) problems.push("契约确认需要已登记的 PRD 阶段文档");
      if (!report.current.ued) problems.push("契约确认需要已登记的 UED 阶段文档");
      if (!report.current.contract) problems.push("契约确认需要已登记的契约/数据模型/ADR 文档");
      if (options.architectureChanged && !report.current.architecture) {
        problems.push("涉架构变更的契约确认需要引用或更新 4A 架构章节");
      }
      return problems;
    }
    default:
      return [];
  }
}
