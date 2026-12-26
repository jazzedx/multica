import {
  ANALYSIS_GATE_SEQUENCE,
  ANALYSIS_GATE_TITLES,
  type AnalysisGateId,
  type RequirementArtifact,
  type RequirementLifecycleState,
} from "../lifecycle";
import {
  linearNextActionLabel,
  linearPipelineNode,
  workflowStatusLabel,
} from "../linear-flow/pipeline-nodes";
import type { RequirementSourceTrace, RequirementType } from "../model";
import type { SpecStatus } from "../delivery-control/model";

/**
 * MULT-261: one user-facing chain stage vocabulary shared by every workbench
 * (research / docs / dev / pipeline console / requirement management). Every
 * stage carries its own trace back to the underlying pipeline node or gate, so
 * the same requirement never shows two different names in two places.
 */

export type ChainStageKey =
  | "research"
  | "scope"
  | "spec"
  | "contract"
  | "develop"
  | "release"
  | "done"
  | "cancelled"
  | "unknown";

export interface ChainStageDefinition {
  key: ChainStageKey;
  label: string;
  order: number;
  station: string;
  defaultNextAction: string;
  tab: boolean;
}

export const CHAIN_STAGES: readonly ChainStageDefinition[] = [
  {
    key: "research",
    label: "调研",
    order: 1,
    station: "调研工作台 · 负责人",
    defaultNextAction: "补充需求描述并启动文档分析",
    tab: true,
  },
  {
    key: "scope",
    label: "范围确认",
    order: 2,
    station: "文档工作台 · G2 范围确认",
    defaultNextAction: "在文档工作台确认范围与拆分清单（G2）",
    tab: true,
  },
  {
    key: "spec",
    label: "PRD/UED",
    order: 3,
    station: "文档工作台 · G3 PRD 确认 / G4 设计确认",
    defaultNextAction: "完成并确认 PRD / UED（G3 / G4）",
    tab: true,
  },
  {
    key: "contract",
    label: "契约",
    order: 4,
    station: "文档工作台 · G5 契约确认",
    defaultNextAction: "完成并确认架构与契约（G5），推送研发",
    tab: true,
  },
  {
    key: "develop",
    label: "研发",
    order: 5,
    station: "研发流水线（方案设计 → 方案确认 → 开发中 → AI 代码自审 → 业务验证）",
    defaultNextAction: "按流水线推进开发、自审与业务验证",
    tab: true,
  },
  {
    key: "release",
    label: "发布",
    order: 6,
    station: "人工验收（XHB）→ 待合并/批量发版（FlowMerger）",
    defaultNextAction: "完成人工验收并合并发版",
    tab: true,
  },
  {
    key: "done",
    label: "已交付",
    order: 7,
    station: "—",
    defaultNextAction: "无（已交付）",
    tab: true,
  },
  {
    key: "cancelled",
    label: "已取消",
    order: 8,
    station: "—",
    defaultNextAction: "无（已取消）",
    tab: true,
  },
  {
    key: "unknown",
    label: "待识别",
    order: 99,
    station: "—",
    defaultNextAction: "核对底层工作流状态",
    tab: false,
  },
];

const STAGE_BY_KEY: Readonly<Record<ChainStageKey, ChainStageDefinition>> = Object.fromEntries(
  CHAIN_STAGES.map((stage) => [stage.key, stage]),
) as Record<ChainStageKey, ChainStageDefinition>;

export const CHAIN_STAGE_TABS: readonly (ChainStageKey | "all")[] = [
  "all",
  ...CHAIN_STAGES.filter((stage) => stage.tab).map((stage) => stage.key),
];

export function chainStageDef(key: ChainStageKey): ChainStageDefinition {
  return STAGE_BY_KEY[key];
}

export type ChainStageTrace =
  | { kind: "pipeline-node"; key: string; label: string }
  | { kind: "analysis-gate"; key: AnalysisGateId; label: string; state: "pending" | "unread" }
  | { kind: "status"; key: string | null; label: string }
  | { kind: "none" };

export interface ChainStageResult {
  key: ChainStageKey;
  label: string;
  order: number;
  station: string;
  nextAction: string;
  blocked: boolean;
  trace: ChainStageTrace;
  traceHint: string;
}

export interface ChainStageInput {
  statusKey?: string | null;
  status?: string | null;
  requirementType?: RequirementType;
  specStatus?: SpecStatus;
  approvedGates?: readonly string[];
  artifacts?: readonly RequirementArtifact[];
  sourceTrace?: RequirementSourceTrace;
  lifecycle?: RequirementLifecycleState;
  blocked?: boolean;
}

function gateNumber(gate: AnalysisGateId): string {
  return `G${gate.slice("gate_".length)}`;
}

function traceHintOf(trace: ChainStageTrace): string {
  switch (trace.kind) {
    case "pipeline-node":
      return `底层节点：${trace.key}「${trace.label}」`;
    case "analysis-gate":
      return `底层门禁：${gateNumber(trace.key)}「${trace.label}」（${
        trace.state === "unread" ? "未读取门禁记录" : "待确认"
      }）`;
    case "status":
      return trace.key
        ? `底层状态：${trace.key}「${trace.label}」`
        : `底层状态：${trace.label}`;
    default:
      return "尚未进入流水线";
  }
}

function stageResult(
  key: ChainStageKey,
  trace: ChainStageTrace,
  nextActionOverride?: string | null,
  blocked = false,
): ChainStageResult {
  const def = STAGE_BY_KEY[key];
  return {
    key,
    label: def.label,
    order: def.order,
    station: def.station,
    nextAction: nextActionOverride ?? def.defaultNextAction,
    blocked,
    trace,
    traceHint: traceHintOf(trace),
  };
}

const ENTRY_STATUS_KEYS = new Set([
  "backlog",
  "todo",
  "",
  "station_1",
  "gate_1",
  "station_2",
  "gate_2",
  "station_3",
  "gate_3",
  "station_4",
  "gate_4",
  "station_5",
  "gate_5",
  "design_spec",
  "ready",
]);

const EXPLICIT_GATE_BY_STATUS: Readonly<Record<string, AnalysisGateId>> = {
  station_2: "gate_2",
  gate_2: "gate_2",
  station_3: "gate_3",
  gate_3: "gate_3",
  station_4: "gate_4",
  gate_4: "gate_4",
  station_5: "gate_5",
  gate_5: "gate_5",
};

const DEVELOP_LINEAR_KEYS = new Set([
  "flow_design",
  "flow_design_review",
  "flow_dev",
  "flow_self_review",
  "flow_test",
  "blocked",
]);

const RELEASE_LINEAR_KEYS = new Set(["flow_review", "flow_merge"]);

const LEGACY_DEVELOP_KEYS = new Set([
  "station_6",
  "gate_6",
  "gate_7",
  "station_8",
  "gate_8",
  "in_progress",
  "code_review",
  "biz_audit",
  "stage_3",
  "stage_4",
  "stage_5",
  "stage_6",
  "stage_6_review",
]);

const LEGACY_RELEASE_KEYS = new Set([
  "station_9",
  "gate_9",
  "stage_7",
  "ready_to_release",
]);

const LEGACY_DONE_KEYS = new Set(["released", "archived"]);

/** Whether the root-issue gate evidence is needed to derive this status' stage. */
export function needsChainGateEvidence(statusKey: string | null | undefined): boolean {
  const key = (statusKey ?? "").trim();
  return ENTRY_STATUS_KEYS.has(key);
}

function gateStageKey(gate: AnalysisGateId): ChainStageKey {
  if (gate === "gate_2") return "scope";
  if (gate === "gate_3" || gate === "gate_4") return "spec";
  return "contract";
}

export function chainStageOfRequirement(input: ChainStageInput): ChainStageResult {
  const key = input.statusKey?.trim() ?? "";
  const status = input.status?.trim() ?? "";
  const statusLabel = status || key;
  const linearNode = linearPipelineNode(key);
  const normalizedLinearKey = linearNode?.key ?? null;
  const blocked =
    input.blocked === true || normalizedLinearKey === "blocked" || linearNode?.blocked === true;

  // P0: cancelled / terminated.
  if (key === "cancelled" || input.lifecycle === "terminated") {
    return stageResult(
      "cancelled",
      { kind: "status", key: "cancelled", label: "已取消" },
      linearNextActionLabel("cancelled"),
      blocked,
    );
  }

  // P1: done / released / retro_done.
  if (key === "done" || input.lifecycle === "released" || input.lifecycle === "retro_done") {
    return stageResult(
      "done",
      { kind: "status", key: "done", label: "已完成" },
      linearNextActionLabel("done"),
      blocked,
    );
  }

  // P2: linear pipeline nodes (and legacy station_7 alias).
  if (normalizedLinearKey && (DEVELOP_LINEAR_KEYS.has(normalizedLinearKey) || RELEASE_LINEAR_KEYS.has(normalizedLinearKey))) {
    const stageKey: ChainStageKey = DEVELOP_LINEAR_KEYS.has(normalizedLinearKey) ? "develop" : "release";
    return stageResult(
      stageKey,
      {
        kind: "pipeline-node",
        key: normalizedLinearKey,
        label: workflowStatusLabel(normalizedLinearKey) ?? linearNode?.label ?? normalizedLinearKey,
      },
      linearNextActionLabel(normalizedLinearKey),
      blocked,
    );
  }

  // P3: lightweight requirements start in development.
  if (input.requirementType === "轻量") {
    return stageResult(
      "develop",
      { kind: "status", key: key || null, label: "轻量" },
      null,
      blocked,
    );
  }

  // P4: standard requirements in an entry / analysis column.
  if (ENTRY_STATUS_KEYS.has(key)) {
    const approved = new Set(input.approvedGates ?? []);
    const hasEvidence =
      input.specStatus === "draft" ||
      input.specStatus === "clarifying" ||
      input.specStatus === "finalized" ||
      approved.size > 0 ||
      (input.sourceTrace?.stageDocs.length ?? 0) > 0 ||
      (input.artifacts?.length ?? 0) > 0;

    if (!hasEvidence) {
      if (key === "backlog") {
        return stageResult("research", { kind: "status", key: "backlog", label: "需求池" }, null, blocked);
      }
      if (key === "todo") {
        return stageResult("research", { kind: "status", key: "todo", label: "待办" }, null, blocked);
      }
      return stageResult("research", { kind: "none" }, null, blocked);
    }

    if (input.approvedGates === undefined) {
      return stageResult(
        "scope",
        { kind: "analysis-gate", key: "gate_2", label: ANALYSIS_GATE_TITLES.gate_2, state: "unread" },
        null,
        blocked,
      );
    }

    const explicitGate = EXPLICIT_GATE_BY_STATUS[key];
    let atGate: AnalysisGateId | null = null;
    if (explicitGate && !approved.has(explicitGate)) {
      atGate = explicitGate;
    } else {
      atGate = ANALYSIS_GATE_SEQUENCE.find((gate) => !approved.has(gate)) ?? null;
    }
    if (!atGate) {
      return stageResult(
        "develop",
        { kind: "status", key: key || null, label: "全部门禁已通过" },
        null,
        blocked,
      );
    }
    return stageResult(
      gateStageKey(atGate),
      { kind: "analysis-gate", key: atGate, label: ANALYSIS_GATE_TITLES[atGate], state: "pending" },
      null,
      blocked,
    );
  }

  // P5: legacy dev / release / archived keys.
  if (LEGACY_DEVELOP_KEYS.has(key)) {
    return stageResult(
      "develop",
      { kind: "status", key, label: statusLabel || workflowStatusLabel(key) || key },
      null,
      blocked,
    );
  }
  if (LEGACY_RELEASE_KEYS.has(key)) {
    return stageResult(
      "release",
      { kind: "status", key, label: statusLabel || workflowStatusLabel(key) || key },
      null,
      blocked,
    );
  }
  if (LEGACY_DONE_KEYS.has(key)) {
    return stageResult(
      "done",
      { kind: "status", key, label: statusLabel || workflowStatusLabel(key) || key },
      null,
      blocked,
    );
  }

  // P6: unrecognised non-empty status.
  if (key) {
    return stageResult("unknown", { kind: "status", key, label: statusLabel || key }, null, blocked);
  }

  // P7: empty status and no information.
  return stageResult("research", { kind: "none" }, null, blocked);
}

/** Row entry point: use the projected stage, or derive it for legacy rows. */
export function chainStageOfRow(
  row: ChainStageInput & { chainStage?: ChainStageResult },
): ChainStageResult {
  return row.chainStage ?? chainStageOfRequirement(row);
}

export interface AnalysisGateStep {
  gateId: AnalysisGateId;
  state: "done" | "now" | "todo" | "unstarted";
}

export function analysisGateStepsOf(stage: ChainStageResult): AnalysisGateStep[] {
  switch (stage.key) {
    case "research":
      return ANALYSIS_GATE_SEQUENCE.map((gateId) => ({ gateId, state: "unstarted" }));
    case "scope":
      return ANALYSIS_GATE_SEQUENCE.map((gateId) => ({
        gateId,
        state: gateId === "gate_2" ? "now" : "todo",
      }));
    case "spec": {
      const traceGate =
        stage.trace.kind === "analysis-gate" &&
        (stage.trace.key === "gate_3" || stage.trace.key === "gate_4")
          ? stage.trace.key
          : null;
      if (!traceGate) {
        return ANALYSIS_GATE_SEQUENCE.map((gateId) => ({ gateId, state: "todo" }));
      }
      const currentIndex = ANALYSIS_GATE_SEQUENCE.indexOf(traceGate);
      return ANALYSIS_GATE_SEQUENCE.map((gateId, index) => ({
        gateId,
        state: index < currentIndex ? "done" : index === currentIndex ? "now" : "todo",
      }));
    }
    case "contract":
      return ANALYSIS_GATE_SEQUENCE.map((gateId) => ({
        gateId,
        state: gateId === "gate_5" ? "now" : "done",
      }));
    case "develop":
    case "release":
    case "done":
      return ANALYSIS_GATE_SEQUENCE.map((gateId) => ({ gateId, state: "done" }));
    case "cancelled":
    case "unknown":
    default:
      return ANALYSIS_GATE_SEQUENCE.map((gateId) => ({ gateId, state: "todo" }));
  }
}

export function nextAnalysisGateOf(stage: ChainStageResult): AnalysisGateId | null {
  switch (stage.key) {
    case "scope":
      return "gate_2";
    case "spec":
      if (stage.trace.kind === "analysis-gate") {
        return stage.trace.key === "gate_3" || stage.trace.key === "gate_4" ? stage.trace.key : null;
      }
      return null;
    case "contract":
      return "gate_5";
    default:
      return null;
  }
}
