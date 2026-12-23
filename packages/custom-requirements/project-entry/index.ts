/**
 * Requirement pipeline entries: the project detail page's launch button
 * (MULT-41). It resolves the project's root requirement; it only navigates,
 * never seeds.
 */
export { RequirementPipelineLaunchEntry, PipelineLaunchButton } from "./launch";
export type { PipelineLaunchButtonProps, PipelineLaunchState } from "./launch";
export {
  PIPELINE_ROOT_MARKER,
  findPipelineRootIssue,
  isPipelineRootIssue,
  pipelineRootDescription,
  pipelineRootMarker,
  pipelineRootTitle,
  requirementLabelIds,
  type PipelineRootIssueRow,
} from "./model";
