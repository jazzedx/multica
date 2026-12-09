import {
  PIPELINE_STAGES,
  stageStatus,
  type PipelineGateId,
  type PipelineStage,
  type PipelineStageStatus,
  type PipelineState,
} from "./model";

export interface FlowStep {
  group: number;
  stages: PipelineStage[];
  /** The gate that approves this step's product; it sits on the connector leaving the step. */
  gate: PipelineGateId | null;
}

/** The pipeline as the axis draws it: one numbered step per parallel group. */
export function flowSteps(stages: readonly PipelineStage[] = PIPELINE_STAGES): FlowStep[] {
  const steps: FlowStep[] = [];
  for (const stage of stages) {
    const last = steps[steps.length - 1];
    if (last && last.group === stage.parallelGroup) {
      last.stages.push(stage);
      continue;
    }
    steps.push({ group: stage.parallelGroup, stages: [stage], gate: null });
  }
  for (const step of steps) {
    step.gate = step.stages.find((stage) => stage.gate)?.gate ?? null;
  }
  return steps;
}

const STATUS_RANK: Record<PipelineStageStatus, number> = {
  pending: 0,
  dispatched: 1,
  delivered: 2,
  approved: 3,
};

/** A step is only as far along as its slowest stage, so parallel work never reads as done early. */
export function stepStatusOf(
  state: PipelineState,
  stages: readonly PipelineStage[],
): PipelineStageStatus {
  let slowest: PipelineStageStatus = "approved";
  for (const stage of stages) {
    const status = stageStatus(state, stage.id);
    if (STATUS_RANK[status] < STATUS_RANK[slowest]) slowest = status;
  }
  return slowest;
}
