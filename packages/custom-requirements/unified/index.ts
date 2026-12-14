/**
 * The unified full-chain pipeline's four-block view (CUST-11). The stage model
 * folds the workflow's columns into the four blocks; the view renders them at
 * the workspace workbench route.
 */
export {
  UNIFIED_COLUMNS,
  UNIFIED_INITIAL_STATUS,
  UNIFIED_STAGES,
  UNIFIED_TERMINAL_STATUS,
  UNIFIED_WORKFLOW_NAME,
  findUnifiedWorkflow,
  groupUnifiedStages,
  stageOfStatus,
  type UnifiedStageColumn,
  type UnifiedStageDefinition,
  type UnifiedStageGroup,
  type UnifiedStageKey,
} from "./stage-model";
export { UNIFIED_COPY } from "./copy";
export { UnifiedPipelineView, UnifiedStageBlocks } from "./unified-pipeline-view";
