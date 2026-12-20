import { COLLAB_COPY } from "./copy";
import type { StageBadgeStatus, StageViewId, StageViewState } from "./stage-view";

/**
 * What a person should do next on the collaboration workbench. Built from the
 * same stage view state the stage strip renders, so the headline, the owner
 * and the one main button always agree with the current stage.
 */
export type NextStepActionKind = "analyze" | "view-analysis" | "handoff" | "start-review" | "view-products";

export interface NextStepAction {
  label: string;
  kind: NextStepActionKind;
  disabled?: boolean;
}

export interface NextStepGuide {
  stageId: StageViewId;
  order: number;
  stageTitle: string;
  status: StageBadgeStatus;
  statusLabel: string;
  owner: string;
  guidance: string;
  action: NextStepAction;
}

export interface NextStepInput {
  viewStages: readonly StageViewState[];
  currentViewId: StageViewId | null;
  hasAnalysis: boolean;
  analysisConfirmed: boolean;
  handedOff: boolean;
  handoffBusy: boolean;
  handoffBlocked: boolean;
  handoffTargetLabel: string | null;
  requirement: { title: string; identifier: string } | null;
  reviewProductCount: number;
  reviewSubmitter: string | null;
  reviewStageCount: number;
  /** False when Mika is unavailable, so the analyze action is shown disabled. */
  canAnalyze: boolean;
}

export function buildNextStepGuide(input: NextStepInput): NextStepGuide | null {
  const stages = input.viewStages;
  if (stages.length === 0) return null;
  const copy = COLLAB_COPY.nextStep;
  const currentFromFlow = input.currentViewId
    ? stages.find((stage) => stage.id === input.currentViewId) ?? null
    : null;
  const allDone = stages.every((stage) => stage.status === "done");
  const current =
    currentFromFlow ??
    (allDone ? stages[stages.length - 1]! : null) ??
    stages.find((stage) => stage.id === "analysis") ??
    stages[0]!;
  const owner = current.handler.label;
  const base = {
    stageId: current.id,
    order: current.order,
    stageTitle: current.title,
    status: current.status,
    statusLabel: current.statusLabel,
    owner,
  };
  const viewProducts: NextStepAction = { label: copy.actions.viewProducts, kind: "view-products" };

  if (allDone) {
    return { ...base, guidance: copy.hints.allDone, action: viewProducts };
  }

  if (current.id === "analysis") {
    if (!input.hasAnalysis) {
      return {
        ...base,
        guidance: currentFromFlow ? copy.hints.analyze(owner) : copy.hints.notStarted(owner),
        action: { label: copy.actions.analyze, kind: "analyze", ...(input.canAnalyze ? {} : { disabled: true }) },
      };
    }
    if (!input.analysisConfirmed) {
      return {
        ...base,
        guidance: copy.hints.analysisReady,
        action: { label: copy.actions.viewAnalysis, kind: "view-analysis" },
      };
    }
    if (!input.handedOff) {
      return {
        ...base,
        guidance: copy.hints.handoff(input.handoffTargetLabel),
        action: {
          label: copy.actions.handoff,
          kind: "handoff",
          ...(input.handoffBlocked || input.handoffBusy ? { disabled: true } : {}),
        },
      };
    }
    return {
      ...base,
      guidance: copy.hints.handedOff,
      action: { label: copy.actions.viewAnalysis, kind: "view-analysis" },
    };
  }

  if (current.id === "review") {
    if (current.status === "done") {
      return { ...base, guidance: copy.hints.reviewDone, action: viewProducts };
    }
    const requirement = input.requirement
      ? `${input.requirement.identifier}「${input.requirement.title}」`
      : copy.requirementFallback;
    return {
      ...base,
      guidance: copy.hints.review(owner, requirement, input.reviewProductCount, input.reviewSubmitter),
      action: { label: copy.actions.startReview, kind: "start-review" },
    };
  }

  if (current.status === "done") {
    return { ...base, guidance: copy.hints.phaseDone(current.title), action: viewProducts };
  }
  return {
    ...base,
    guidance: copy.hints.phaseActive(current.title, owner, current.statusLabel),
    action: viewProducts,
  };
}
