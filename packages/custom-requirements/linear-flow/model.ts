import { workflowNextStatus } from "@multica/core/issue-workflows";
import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import { LINEAR_WORKFLOW_NAME } from "../model";

/**
 * The six-stage linear pipeline on the issue page. The stage bar reads the
 * workflow the issue's project is bound to and offers the one manual move the
 * pipeline needs: confirming the next stage, or skipping a skippable one.
 */

export type LinearActionKind = "start" | "confirm" | "approve";

export interface LinearStageAction {
  kind: LinearActionKind;
  /** Status key the issue moves to. */
  to: string;
  /** Button label. */
  title: string;
  /** One line saying where the issue stands and what confirming does. */
  summary: string;
}

export interface LinearSkipAction {
  /** Status key the issue moves to. */
  to: string;
  /** The stage this action jumps over. */
  skippedKey: string;
  skippedTitle: string;
  title: string;
}

export interface LinearStagePlan {
  current: IssueWorkflowStep;
  currentTitle: string;
  next: IssueWorkflowStep | null;
  nextTitle: string;
  advance: LinearStageAction | null;
  skip: LinearSkipAction | null;
  /** An agent stage finished and holds the issue until a person confirms. */
  waiting: boolean;
}

type CategoryOf = (statusKey: string) => string;

function isTerminal(categoryOf: CategoryOf | undefined, key: string): boolean {
  const category = categoryOf?.(key);
  if (category) return category === "done" || category === "closed";
  return key === "done" || key === "cancelled";
}

/**
 * The linear workflow bound to `projectId`, or null. A project binds a
 * workflow by id through `project_ids`, so the binding wins over the name; a
 * Default workflow is never a pipeline.
 */
export function findLinearWorkflow(
  workflows: readonly IssueWorkflow[],
  projectId: string | null | undefined,
): IssueWorkflow | null {
  if (!projectId) return null;
  return (
    workflows.find(
      (workflow) =>
        !workflow.is_default &&
        workflow.name.trim() === LINEAR_WORKFLOW_NAME &&
        workflow.project_ids.includes(projectId),
    ) ?? null
  );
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
    workflowNextStatus({ steps: [...steps] }, step.status_key, categoryOf ? (key) => categoryOf(key) : undefined);
  if (!nextKey) return null;
  return steps.find((candidate) => candidate.status_key === nextKey) ?? null;
}

/**
 * What the issue page offers for an issue on `statusKey` of a linear
 * workflow. Null when the status is not a stage the bar acts on (a terminal
 * status, a stage outside the workflow, or a stage the platform advances on
 * its own).
 *
 * The bar offers confirming the next stage only where the pipeline waits for a
 * person: the entry station (start the first stage), an agent stage marked
 * `confirm_before_advance`, and a person-handled stage (approve). When the
 * next stage is marked `skippable`, a second action jumps over it.
 */
export function planLinearStage(
  workflow: IssueWorkflow,
  statusKey: string,
  categoryOf?: CategoryOf,
  statusTitle?: (key: string) => string,
): LinearStagePlan | null {
  const steps = workflow.steps;
  const index = steps.findIndex((step) => step.status_key === statusKey);
  if (index < 0) return null;
  const current = steps[index]!;
  if (isTerminal(categoryOf, current.status_key)) return null;
  const titleOf = (key: string, fallback?: string) => statusTitle?.(key) || fallback || key;
  const currentTitle = titleOf(current.status_key);

  const next = followingStep(steps, current, categoryOf);
  if (!next) return null;
  const nextTitle = titleOf(next.status_key);

  const handlerType = current.handler.type;
  const handsOff = handlerType !== "none";
  let advance: LinearStageAction | null = null;
  let waiting = false;
  if (!handsOff && !current.confirm_before_advance) {
    advance = {
      kind: "start",
      to: next.status_key,
      title: `开始「${nextTitle}」`,
      summary: `当前处于「${currentTitle}」，确认后开始「${nextTitle}」环节。`,
    };
  } else if (handlerType === "member" || handlerType === "project_lead") {
    advance = {
      kind: "approve",
      to: next.status_key,
      title: `通过，进入「${nextTitle}」`,
      summary: `当前处于人工环节「${currentTitle}」，通过后进入「${nextTitle}」。`,
    };
  } else if (current.confirm_before_advance) {
    waiting = true;
    advance = {
      kind: "confirm",
      to: next.status_key,
      title: `确认，进入「${nextTitle}」`,
      summary: `「${currentTitle}」环节完成后保持当前状态，确认后进入「${nextTitle}」。`,
    };
  }
  if (!advance) return null;

  let skip: LinearSkipAction | null = null;
  if (next.skippable) {
    const after = followingStep(steps, next, categoryOf);
    if (after && after.status_key !== current.status_key && !isTerminal(categoryOf, after.status_key)) {
      skip = {
        to: after.status_key,
        skippedKey: next.status_key,
        skippedTitle: nextTitle,
        title: `跳过「${nextTitle}」，进入「${titleOf(after.status_key)}」`,
      };
    }
  }

  return { current, currentTitle, next, nextTitle, advance, skip, waiting };
}
