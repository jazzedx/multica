import { stepsInOrder } from "./config";
import type { CollabGraph, FlowConfig, HandlerRef, RunFacts, StepRunStatus } from "./contract";
import { COLLAB_COPY } from "./copy";
import { handlerLabelOf } from "./handler-label";
import type { WorkbenchDirectory } from "./workbench-types";

/**
 * The workbench's fixed seven-stage product navigation, laid over the real
 * workflow so the page and the platform never tell two stories.
 *
 * Mapping (unified eight-stage workflow → this seven-stage view):
 *   stage_1                    → 1 需求分析/拆分 (Mika)
 *   stage_2                    → 2 开发方案设计
 *   stage_3                    → 3 开发
 *   stage_4                    → 4 业务测试
 *   stage_5 + stage_6 (+ gate) → 5 人工审核（跨阶段、跨任务全部产物）
 *   stage_7                    → 6 打回或者合并上线
 *   stage_8                    → 7 复盘
 * Any other workflow falls back to the same shape by real step order: the
 * first four steps map one-to-one, the middle steps fold into 人工审核, the
 * last two are 打回或者合并上线 and 复盘.
 */

export type StageViewId = "analysis" | "design" | "develop" | "test" | "review" | "release" | "retro";

export type StageBadgeStatus = "not_started" | "in_progress" | "pending_review" | "returned" | "done";

export interface StageViewDef {
  id: StageViewId;
  order: number;
  title: string;
  /** What a person expects this stage to produce; empty means "待产出". */
  expected: readonly string[];
}

export const STAGE_VIEW_DEFS: readonly StageViewDef[] = [
  {
    id: "analysis",
    order: 1,
    title: "需求分析/拆分",
    expected: ["需求分析包（目标、范围与排除项、交付物、验收标准、待确认项）", "拆分出的需求任务清单"],
  },
  { id: "design", order: 2, title: "开发方案设计", expected: ["开发方案", "架构/接口契约", "数据模型", "ADR", "任务拆解与排期"] },
  { id: "develop", order: 3, title: "开发", expected: ["代码/MR", "修改文件清单", "自测记录"] },
  { id: "test", order: 4, title: "业务测试", expected: ["测试用例", "测试执行记录/截图", "缺陷与遗留问题"] },
  { id: "review", order: 5, title: "人工审核", expected: ["跨阶段、跨任务的全部产物汇总", "人工通过或打回"] },
  { id: "release", order: 6, title: "打回或者合并上线", expected: ["打回记录", "MR 列表与合并状态", "上线/发布记录"] },
  { id: "retro", order: 7, title: "复盘", expected: ["复盘纪要", "知识沉淀", "改进项"] },
];

/** Explicit mapping of the unified eight-stage pipeline onto the seven-stage view. */
const UNIFIED_STEP_MAP: Record<StageViewId, readonly string[]> = {
  analysis: ["stage_1"],
  design: ["stage_2"],
  develop: ["stage_3"],
  test: ["stage_4"],
  review: ["stage_5", "stage_6"],
  release: ["stage_7"],
  retro: ["stage_8"],
};

export type StageStepMap = Record<StageViewId, string[]>;

/** The real workflow steps behind each of the seven visible stages. */
export function viewStepIds(config: FlowConfig): StageStepMap {
  const ids = stepsInOrder(config).map((step) => step.id);
  const hasStageIds = ids.includes("stage_1");
  if (hasStageIds) {
    const existing = new Set(ids);
    const mapped = Object.fromEntries(
      STAGE_VIEW_DEFS.map((def) => [
        def.id,
        (UNIFIED_STEP_MAP[def.id] ?? []).filter((id) => existing.has(id)),
      ]),
    ) as StageStepMap;
    // An explicitly seeded unified pipeline is mapped as above; any step the
    // table could not place is still shown rather than silently dropped.
    const placed = new Set(Object.values(mapped).flat());
    const leftover = ids.filter((id) => !placed.has(id));
    if (leftover.length > 0) mapped.review = [...mapped.review, ...leftover];
    return mapped;
  }
  if (ids.length >= 7) {
    return {
      analysis: ids.slice(0, 1),
      design: ids.slice(1, 2),
      develop: ids.slice(2, 3),
      test: ids.slice(3, 4),
      review: ids.slice(4, ids.length - 2),
      release: ids.slice(ids.length - 2, ids.length - 1),
      retro: ids.slice(ids.length - 1, ids.length),
    };
  }
  const at = (index: number) => (ids[index] ? [ids[index]!] : []);
  return {
    analysis: at(0),
    design: at(1),
    develop: at(2),
    test: at(3),
    review: at(4),
    release: at(5),
    retro: at(6),
  };
}

/** Which visible stage a real workflow step belongs to. */
export function viewOfStep(mapping: StageStepMap, stepId: string | null | undefined): StageViewId | null {
  if (!stepId) return null;
  for (const def of STAGE_VIEW_DEFS) {
    if (mapping[def.id].includes(stepId)) return def.id;
  }
  return null;
}

export type StageHandlerKind = "mika" | "member" | "agent" | "squad" | "none";

export interface StageHandlerView {
  kind: StageHandlerKind;
  /** Display name: Mika, agent/person/squad label, or the unconfigured notice. */
  label: string;
  handler: HandlerRef | null;
}

/**
 * The fixed handler of one visible stage: stage 1 is Mika; every other stage
 * uses the handler of its real workflow steps (人工审核 prefers the human
 * member handler of the review step). This is the same configuration the
 * stage strip, the handoff and the graph read.
 */
export function stageHandlerOf(
  viewId: StageViewId,
  config: FlowConfig,
  directory: WorkbenchDirectory,
  mikaName: string | null | undefined,
): StageHandlerView {
  if (viewId === "analysis") {
    return { kind: "mika", label: mikaName?.trim() || COLLAB_COPY.mika.assistant, handler: null };
  }
  const ids = viewStepIds(config)[viewId];
  const handlers = ids
    .map((id) => config.steps.find((step) => step.id === id)?.handler ?? null)
    .filter((handler): handler is HandlerRef => handler !== null);
  const chosen =
    viewId === "review"
      ? (handlers.find((handler) => handler.kind === "member") ?? handlers.at(-1) ?? null)
      : (handlers[0] ?? null);
  if (!chosen) return { kind: "none", label: COLLAB_COPY.stage.noHandler, handler: null };
  return { kind: chosen.kind, label: handlerLabelOf(chosen, directory), handler: chosen };
}

export interface StageViewState extends StageViewDef {
  stepIds: string[];
  gateIds: string[];
  handler: StageHandlerView;
  status: StageBadgeStatus;
  statusLabel: string;
}

export interface StageViewInput {
  config: FlowConfig;
  graph: CollabGraph;
  facts: RunFacts;
  directory: WorkbenchDirectory;
  mikaName?: string | null;
  hasAnalysis: boolean;
  handedOff: boolean;
}

const IDLE_STATUSES: readonly StepRunStatus[] = ["not_started", "unscheduled"];

function nodeStatus(graph: CollabGraph, id: string): StepRunStatus {
  return graph.nodes.find((node) => node.id === id)?.status ?? "not_started";
}

/**
 * Derives the seven visible stages with their real handlers, mapped real
 * steps/gates and a small status badge (未开始/进行中/待审核/已打回/完成).
 * Nothing here invents progress: every badge comes from the real workflow
 * position, run facts or open returns.
 */
export function stageViewStates(input: StageViewInput): StageViewState[] {
  const { config, graph, facts, directory, mikaName } = input;
  const mapping = viewStepIds(config);
  const currentView = viewOfStep(mapping, facts.currentStep);
  const currentOrder = currentView ? (STAGE_VIEW_DEFS.find((def) => def.id === currentView)?.order ?? 0) : 0;

  return STAGE_VIEW_DEFS.map((def) => {
    const stepIds = mapping[def.id];
    const gateIds = config.gates.filter((gate) => stepIds.includes(gate.afterStep)).map((gate) => gate.id);
    const handler = stageHandlerOf(def.id, config, directory, mikaName);
    const reason = (facts.returns ?? []).some((entry) => entry.open && stepIds.includes(entry.toStep));
    const gateWaiting = gateIds.some((gateId) => nodeStatus(graph, `gate:${gateId}`) === "waiting_human");
    const approvedGates = gateIds.filter((gateId) => nodeStatus(graph, `gate:${gateId}`) === "completed");
    const foldedComplete = (stepId: string): boolean => {
      const stepStatus = nodeStatus(graph, `step:${stepId}`);
      if (stepStatus === "completed") return true;
      const ownGate = config.gates.find((gate) => gate.afterStep === stepId);
      return Boolean(ownGate && nodeStatus(graph, `gate:${ownGate.id}`) === "completed");
    };
    const allStepsDone = stepIds.length > 0 && stepIds.every(foldedComplete);
    const mappedCurrent = stepIds.includes(facts.currentStep ?? "");
    const anyStarted = stepIds.some((stepId) => !IDLE_STATUSES.includes(nodeStatus(graph, `step:${stepId}`)));
    const anyWaitingHuman = stepIds.some((stepId) => nodeStatus(graph, `step:${stepId}`) === "waiting_human");
    const anyGateInProgress = gateIds.some((gateId) => !IDLE_STATUSES.includes(nodeStatus(graph, `gate:${gateId}`)));

    let status: StageBadgeStatus;
    if (def.id === "analysis") {
      if (input.handedOff || currentOrder > 1 || allStepsDone) status = "done";
      else if (mappedCurrent || input.hasAnalysis || anyStarted) status = "in_progress";
      else status = "not_started";
    } else if (reason) {
      status = "returned";
    } else if (gateWaiting) {
      status = "pending_review";
    } else if (allStepsDone || (def.id === "review" && approvedGates.length === gateIds.length && gateIds.length > 0)) {
      status = "done";
    } else if (anyWaitingHuman) {
      status = "pending_review";
    } else if (mappedCurrent || anyStarted || anyGateInProgress) {
      status = "in_progress";
    } else {
      status = "not_started";
    }

    return {
      ...def,
      stepIds,
      gateIds,
      handler,
      status,
      statusLabel: COLLAB_COPY.stage.status[status],
    };
  });
}

/** The real step a return to this visible stage should move the root issue to. */
export function returnTargetStepId(config: FlowConfig, viewId: StageViewId): string | null {
  return viewStepIds(config)[viewId][0] ?? null;
}

/** The visible stages a return from 人工审核 / 打回或者合并上线 may target. */
export function returnTargetStages(fromView: StageViewId): StageViewDef[] {
  const fromOrder = STAGE_VIEW_DEFS.find((def) => def.id === fromView)?.order ?? 5;
  return STAGE_VIEW_DEFS.filter((def) => def.order < fromOrder && def.id !== fromView);
}
