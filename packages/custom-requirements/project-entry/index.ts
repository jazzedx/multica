/**
 * The project detail page's requirement pipeline launch entry (MULT-41).
 * The page-level container is the only export: it reads the project's root
 * requirement and creates it when missing.
 */
export { RequirementPipelineLaunchEntry, PipelineLaunchButton } from "./launch";
export type { PipelineLaunchButtonProps, PipelineLaunchState } from "./launch";
export {
  PIPELINE_ROOT_MARKER,
  collabPath,
  findPipelineRootIssue,
  isPipelineRootIssue,
  pipelineRootDescription,
  pipelineRootMarker,
  pipelineRootTitle,
  requirementLabelIds,
  type PipelineRootIssueRow,
} from "./model";
