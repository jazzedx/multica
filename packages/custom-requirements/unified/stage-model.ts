import type { IssueWorkflow } from "@multica/core/types";
import type { HandlerRef } from "../collab/contract";
import { gateKeysOf, handlerRefOf } from "../collab/workflow";
import { UNIFIED_WORKFLOW_NAME } from "../model";

export { UNIFIED_WORKFLOW_NAME };

/**
 * The four blocks the unified full-chain workflow folds into. A block is a
 * group of the workflow's column keys, not a separate workflow: every column
 * belongs to exactly one block, and the stage titles are the only copy this
 * model owns.
 */
export type UnifiedStageKey = "discovery" | "development" | "release" | "archive";

export interface UnifiedStageDefinition {
  key: UnifiedStageKey;
  /** The block title a person reads. */
  title: string;
  /** The workflow columns this block covers, in board order. */
  columns: readonly string[];
}

/**
 * Grouping by column key, matching the columns
 * `server/internal/custom/unifiedpipeline` seeds. Development and test stay
 * two distinct columns behind G7 and G8; `released` ends the release block but
 * is not the pipeline terminal — `archived` is.
 */
export const UNIFIED_STAGES: readonly UnifiedStageDefinition[] = [
  {
    key: "discovery",
    title: "客户调研与需求",
    columns: [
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
      "station_6",
      "gate_6",
    ],
  },
  {
    key: "development",
    title: "研发",
    columns: ["station_7", "gate_7", "station_8", "gate_8"],
  },
  {
    key: "release",
    title: "上线",
    columns: ["station_9", "gate_9", "released"],
  },
  {
    key: "archive",
    title: "知识沉淀",
    columns: ["archive_summary", "archive_confirm", "archived"],
  },
];

/** Every pipeline column, in board order. */
export const UNIFIED_COLUMNS: readonly string[] = UNIFIED_STAGES.flatMap(
  (stage) => stage.columns,
);

/** Where a root requirement enters the pipeline. */
export const UNIFIED_INITIAL_STATUS = "station_1";
/** Where the pipeline finishes: the archived agent terminal, not `released`. */
export const UNIFIED_TERMINAL_STATUS = "archived";

/** The seeded pipeline, or null while workflows are unknown or it is absent. */
export function findUnifiedWorkflow(
  workflows: readonly IssueWorkflow[] | undefined,
): IssueWorkflow | null {
  return (
    workflows?.find((workflow) => workflow.name.trim() === UNIFIED_WORKFLOW_NAME) ?? null
  );
}

/** The block a column belongs to, or null for a status outside the pipeline. */
export function stageOfStatus(statusKey: string): UnifiedStageKey | null {
  return (
    UNIFIED_STAGES.find((stage) => stage.columns.includes(statusKey))?.key ?? null
  );
}

export interface UnifiedStageColumn {
  key: string;
  /** The column's name from the status catalog, falling back to its key. */
  title: string;
  /** True when the column is a human gate, under the workbench's gate rule. */
  gate: boolean;
  handler: HandlerRef | null;
}

export interface UnifiedStageGroup {
  key: UnifiedStageKey;
  title: string;
  columns: UnifiedStageColumn[];
}

/**
 * Fold one workflow's columns into the four blocks, in board order. Columns
 * outside the unified chain are ignored; gate flags come from `gateKeysOf`, so
 * a stage grouping reads gates the same way the collab workbench does.
 */
export function groupUnifiedStages(
  workflow: IssueWorkflow | null | undefined,
  statusNames: Readonly<Record<string, string>>,
): UnifiedStageGroup[] {
  if (!workflow) return [];
  const gates = gateKeysOf(workflow, statusNames);
  const groups = new Map<UnifiedStageKey, UnifiedStageGroup>(
    UNIFIED_STAGES.map((stage) => [
      stage.key,
      { key: stage.key, title: stage.title, columns: [] },
    ]),
  );
  for (const step of workflow.steps) {
    const stageKey = stageOfStatus(step.status_key);
    if (!stageKey) continue;
    const group = groups.get(stageKey);
    if (!group) continue;
    group.columns.push({
      key: step.status_key,
      title: statusNames[step.status_key]?.trim() || step.status_key,
      gate: gates.has(step.status_key),
      handler: handlerRefOf(step.handler),
    });
  }
  return [...groups.values()];
}
