import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";

/**
 * Stage model for the seeded five-stage R&D pipeline (CUST-8).
 *
 * Only the 9 columns → 5 stages grouping lives here. Every other fact the
 * cockpit shows — column names, colours, handlers, instructions — is read
 * from the workflow and the status catalog, so an admin who renames a column
 * or hands it to somebody else sees the cockpit follow.
 */

/** The workflow the seeding writes; the cockpit reads it by this name. */
export const DEV_PIPELINE_WORKFLOW_NAME = "AI 研发流水线";

export type StageKey =
  | "baseline"
  | "build"
  | "verify"
  | "acceptance"
  | "release";

export interface StageDefinition {
  key: StageKey;
  /** The workflow columns this stage covers, in board order. */
  columns: readonly string[];
}

/** Grouping by column key: a column belongs to exactly one stage. */
export const DEV_PIPELINE_STAGES: readonly StageDefinition[] = [
  { key: "baseline", columns: ["dev_baseline"] },
  { key: "build", columns: ["dev_build", "dev_gate_design"] },
  { key: "verify", columns: ["dev_verify", "dev_gate_evidence", "dev_candidate"] },
  { key: "acceptance", columns: ["dev_acceptance"] },
  { key: "release", columns: ["dev_release", "dev_released"] },
];

/** Every pipeline column, the window the cockpit lists its tasks from. */
export const DEV_PIPELINE_COLUMNS: readonly string[] = DEV_PIPELINE_STAGES.flatMap(
  (stage) => stage.columns,
);

/**
 * What an issue is doing in its stage. `done` and `waiting` are not
 * interchangeable: a gate column waits for a person, an executor column is
 * being worked on, and an issue is only ever one of them.
 */
export type StageState = "done" | "running" | "waiting" | "idle";

export interface IssuePlacement {
  stageKey: StageKey;
  statusKey: string;
  state: StageState;
}

export interface StageCounts {
  key: StageKey;
  total: number;
  running: number;
  waiting: number;
  done: number;
  idle: number;
}

/** Handlers that hand the issue to a person; nothing runs until they act. */
const HUMAN_HANDLERS = new Set(["member", "project_lead", "creator"]);
/** Handlers that start a run. */
const AI_HANDLERS = new Set(["agent", "squad"]);

/** The seeded pipeline, or null while workflows are unknown or it is absent. */
export function findDevPipelineWorkflow(
  workflows: readonly IssueWorkflow[] | undefined,
): IssueWorkflow | null {
  return workflows?.find((workflow) => workflow.name === DEV_PIPELINE_WORKFLOW_NAME) ?? null;
}

/** The stage a column belongs to, or null for a status outside the pipeline. */
export function stageOfStatus(statusKey: string): StageKey | null {
  return (
    DEV_PIPELINE_STAGES.find((stage) => stage.columns.includes(statusKey))?.key ?? null
  );
}

/**
 * The state a column puts an issue in. A done-category column is finished
 * whatever its handler says — the terminal column keeps an agent handler and
 * is still where delivered work sits.
 */
export function stageStateOf(
  step: IssueWorkflowStep | undefined,
  categoryOf: (statusKey: string) => string,
): StageState {
  if (step && categoryOf(step.status_key) === "done") return "done";
  const type = step?.handler.type;
  if (type && HUMAN_HANDLERS.has(type)) return "waiting";
  if (type && AI_HANDLERS.has(type)) return "running";
  // A column with no handler, or one the workflow no longer lists, is in the
  // stage but is neither being worked on nor waiting for a person.
  return "idle";
}

/**
 * Where an issue sits, or null when its status is not one of the pipeline's
 * columns (an issue parked in todo or cancelled is not a pipeline task).
 */
export function placeIssue(
  workflow: IssueWorkflow,
  statusKey: string,
  categoryOf: (statusKey: string) => string,
): IssuePlacement | null {
  const stageKey = stageOfStatus(statusKey);
  if (!stageKey) return null;
  const step = workflow.steps.find((s) => s.status_key === statusKey);
  return { stageKey, statusKey, state: stageStateOf(step, categoryOf) };
}

/** Per-stage counts; the stages come back in pipeline order, including empty ones. */
export function buildStageCounts(
  placements: readonly IssuePlacement[],
): StageCounts[] {
  const counts = new Map<StageKey, StageCounts>(
    DEV_PIPELINE_STAGES.map((stage) => [
      stage.key,
      { key: stage.key, total: 0, running: 0, waiting: 0, done: 0, idle: 0 },
    ]),
  );
  for (const placement of placements) {
    const stage = counts.get(placement.stageKey);
    if (!stage) continue;
    stage.total += 1;
    stage[placement.state] += 1;
  }
  return [...counts.values()];
}
