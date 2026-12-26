import type { IssueWorkflow, IssueWorkflowStep } from "../types";
import { workflowNextStatus } from "./queries";

/**
 * The manual move a workflow expects at the issue's current step: confirming
 * the next stage, or skipping a skippable one (VTX-315). A stage that advances
 * on its own offers no advance action, but still offers the skip when the next
 * stage is marked skippable; a stage with neither returns null.
 */
export type WorkflowStageActionKind = "start" | "confirm" | "approve";

export interface WorkflowStageAction {
  kind: WorkflowStageActionKind;
  /** Status key the issue moves to. */
  to: string;
}

export interface WorkflowStageSkip {
  to: string;
  skippedKey: string;
}

export interface WorkflowStagePlan {
  currentKey: string;
  nextKey: string;
  /** Null when the stage advances on its own; the skip action may still exist. */
  advance: WorkflowStageAction | null;
  skip: WorkflowStageSkip | null;
  /** An agent stage finished and holds the issue until a person confirms. */
  waiting: boolean;
}

type CategoryOf = (statusKey: string) => string;

function isTerminal(categoryOf: CategoryOf | undefined, key: string): boolean {
  const category = categoryOf?.(key);
  if (category) return category === "done" || category === "closed";
  return key === "done" || key === "cancelled";
}

/** The stage that follows `step`: its pinned next status, else the next usable column. */
function followingStep(
  steps: readonly IssueWorkflowStep[],
  step: IssueWorkflowStep,
  categoryOf: CategoryOf | undefined,
): IssueWorkflowStep | null {
  if (isTerminal(categoryOf, step.status_key)) return null;
  const nextKey =
    step.next_status_key ||
    workflowNextStatus({ steps: [...steps] }, step.status_key, categoryOf);
  if (!nextKey) return null;
  return steps.find((candidate) => candidate.status_key === nextKey) ?? null;
}

/**
 * What the issue page offers for an issue on `statusKey` of a workflow. Null
 * when the status is not a stage the bar acts on (a terminal status, a stage
 * outside the workflow, or a stage with neither an advance action nor a
 * skippable next stage).
 *
 * The bar offers confirming the next stage only where the pipeline waits for a
 * person: the entry station (start the first stage), an agent stage marked
 * `confirm_before_advance`, and a person-handled stage (approve). When the
 * next stage is marked `skippable`, a second action jumps over it — offered
 * from any current stage, including one whose handler advances on its own.
 */
export function planWorkflowStage(
  workflow: Pick<IssueWorkflow, "steps">,
  statusKey: string,
  categoryOf?: CategoryOf,
): WorkflowStagePlan | null {
  const steps = workflow.steps;
  const index = steps.findIndex((step) => step.status_key === statusKey);
  if (index < 0) return null;
  const current = steps[index]!;
  if (isTerminal(categoryOf, current.status_key)) return null;

  const next = followingStep(steps, current, categoryOf);
  if (!next) return null;

  const handlerType = current.handler.type;
  const handsOff = handlerType !== "none";
  let advance: WorkflowStageAction | null = null;
  let waiting = false;
  if (!handsOff && !current.confirm_before_advance) {
    advance = { kind: "start", to: next.status_key };
  } else if (handlerType === "member" || handlerType === "project_lead") {
    advance = { kind: "approve", to: next.status_key };
  } else if (current.confirm_before_advance) {
    waiting = true;
    advance = { kind: "confirm", to: next.status_key };
  }

  let skip: WorkflowStageSkip | null = null;
  if (next.skippable) {
    const after = followingStep(steps, next, categoryOf);
    if (after && after.status_key !== current.status_key && !isTerminal(categoryOf, after.status_key)) {
      skip = { to: after.status_key, skippedKey: next.status_key };
    }
  }
  if (!advance && !skip) return null;

  return { currentKey: current.status_key, nextKey: next.status_key, advance, skip, waiting };
}
