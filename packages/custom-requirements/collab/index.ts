/**
 * Public contract of the configurable human-agent requirement flow (MULT-31).
 *
 * Stage 2 consumes this module and nothing else of `collab/`:
 * - MULT-32 (adapter) implements `DispatchAdapter` on top of `planDispatch`,
 *   `DispatchLedger` and the record marker, and collects `RunFacts`.
 * - MULT-33 (workbench) edits `FlowConfig`, builds `DispatchCommand`s, and
 *   renders `projectCollabGraph`.
 */
export {
  DEFAULT_GATE_ID,
  DEFAULT_STEP_IDS,
  DISPATCH_LIMITS,
  HANDLER_KINDS,
  SQUAD_ROLES,
  START_MODES,
  handlerKey,
  isHandlerRef,
  type CollabGraph,
  type CollabNode,
  type CollabSetup,
  type CollabSnapshot,
  type DispatchAdapter,
  type DispatchCommand,
  type DispatchContext,
  type DispatchEffect,
  type DispatchError,
  type DispatchErrorCode,
  type DispatchInstructions,
  type DispatchLedger,
  type DispatchLedgerEntry,
  type DispatchPlan,
  type DispatchRecord,
  type DispatchRecordStatus,
  type DispatchResult,
  type EdgeKind,
  type FlowChainItem,
  type FlowConfig,
  type FlowStep,
  type GateRule,
  type HandlerKind,
  type HandlerRef,
  type NodeKind,
  type ReturnFact,
  type RunFacts,
  type RunSnapshot,
  type RunStatus,
  type RunTaskFact,
  type SquadBinding,
  type SquadRole,
  type StartMode,
  type StepArtifact,
  type StepRunStatus,
  type TargetAgentLike,
  type TargetDirectory,
  type TargetMemberLike,
  type TargetSquadLike,
} from "./contract";
export {
  flowChain,
  gateOf,
  gatesLocking,
  isStepUnlocked,
  setStepAssistants,
  setStepHandler,
  stepOf,
  stepsInOrder,
  validateFlowConfig,
  type ConfigIssue,
} from "./config";
export { createDefaultFlow } from "./template";
export {
  collabSetupFromWorkflow,
  findCollabWorkflow,
  flowFromWorkflow,
  gateKeysOf,
  handlerRefOf,
  isPermissionDenied,
  squadRoleOf,
  workflowHandlerPatch,
  workflowPosition,
  type WorkflowFlow,
  type WorkflowPosition,
  type WorkflowSetup,
} from "./workflow";
export {
  createDispatchLedger,
  dispatchEffect,
  dispatchIssueDescription,
  dispatchKey,
  parseDispatchRecords,
  planDispatch,
  recordMarker,
  stepEntryCommand,
  validateDispatchCommand,
  type FieldIssue,
} from "./dispatch";
export {
  SCOPE_ARTIFACT_KINDS,
  SCOPE_GATE_ID,
  SCOPE_GATE_SUMMARY,
  SCOPE_GATE_TITLE,
  artifactKind,
  isPrdStep,
  isScopeGate,
  prdStepOf,
  scopeApprovalProblems,
  scopeArtifactInstruction,
  scopeArtifacts,
  scopeGateOf,
  withScopeGate,
  type ScopeArtifactKind,
  type ScopeArtifactReport,
} from "./scope";
export {
  combineRunStatus,
  projectCollabGraph,
  runStatusFromTask,
  stationCards,
  stepRunStatus,
  type StationCard,
} from "./projection";

// The collaboration workbench (MULT-33). It builds on the contract and the
// dispatch adapter above and exports only page-level pieces.
export { CollabWorkbench } from "./workbench";
export { CollabNetwork, StepChain } from "./graph";
export { ChatPanel, InputsAndPeople, SidePanel } from "./side-panel";
export { ResearchWorkspace } from "./research";
export {
  EMPTY_RESEARCH_BRIEF,
  isResearchStep,
  researchBriefFromDescription,
} from "./research-brief";
export type { ResearchBrief, ResearchFlowNode, ResearchPainPoint, ResearchQuestion } from "./research-brief";
export { AnalysisWorkspace } from "./analysis";
export type {
  AnalysisWorkspaceProps,
  AnalysisWriteBackRequest,
  AnalysisWriteBackResult,
  AnalysisWriteBackTarget,
} from "./analysis";
export {
  EMPTY_ANALYSIS_BRIEF,
  analysisBriefFromSources,
  analysisGateChecklist,
  filterSpecItems,
  isAnalysisStep,
  parseSpecItems,
  specFilterCounts,
  specOutlineCounts,
  specTraceability,
  triggerPointFor,
} from "./analysis-brief";
export type {
  AnalysisBrief,
  AnalysisChecklistInput,
  AnalysisSources,
  SpecFilter,
  SpecFilterCounts,
  SpecItem,
  SpecItemStatus,
  SpecOutlineCounts,
  SpecPriority,
  SpecTraceability,
  StepTriggerPoint,
} from "./analysis-brief";
export { chatMessages } from "./comments";
export { askWorkbenchAssistant, parseAssistantReply } from "./assistant";
export type { AssistantReply } from "./assistant";
export { chatComment, chatRoleOf, chatTextOf, messageTooLong, withoutMarkerComments } from "./chat";
export type { ChatRole } from "./chat";
export { RequirementWorkbench } from "./requirement-workbench";
export { buildNetwork, STATUS_META, STATUS_ORDER } from "./network";
export {
  chainLabel,
  chatContext,
  initialWorkbenchState,
  panelFor,
  stepDispatchCommand,
  workbenchReducer,
} from "./workbench-state";
export type {
  ChatOutcome,
  GateDecision,
  HandlerDraft,
  WorkbenchAction,
  WorkbenchEffect,
  WorkbenchNotice,
  WorkbenchState,
} from "./workbench-state";
export { handlerName, taskRows } from "./workbench-facts";
export type { TaskRow } from "./workbench-facts";
export type { ChatMessage } from "./panels";
export type {
  Network,
  NetworkEdge,
  NetworkNode,
  WorkbenchDensity,
  WorkbenchDirectory,
  WorkbenchPanel,
  WorkbenchSelection,
  WorkbenchSnapshot,
} from "./workbench-types";
export { errorText, gateApprovalComment, runWorkbenchEffect, settleThrownDispatch } from "./workbench-effects";
export type { WorkbenchPorts } from "./workbench-effects";

// MULT-144: the stage strip on top and Mika's chat underneath.
export { MikaWorkbench, StageStrip } from "./mika-workbench";
export type { MikaChatModelView, MikaHandoffModel, MikaReviewModel, MikaStageProductModel, MikaWorkbenchProps } from "./mika-workbench";
export {
  ANALYSIS_FENCE_LANGUAGE,
  analysisFingerprint,
  buildAnalysisRequest,
  formatAnalysisPackage,
  latestAnalysis,
  normalizeAnalysisPackage,
  parseAnalysisPackage,
  parseAnalysisPackages,
  stripAnalysisPackages,
} from "./mika-analysis";
export type { AnalysisFinding, AnalysisPackage } from "./mika-analysis";
export {
  analysisConfirmStorageKey,
  mikaChatItems,
  mikaSessionStorageKey,
  mikaSessionTitle,
  mikaUnavailableReason,
  toMikaChatItem,
} from "./mika-chat";
export type { MikaChatItem, MikaChatRole } from "./mika-chat";
export {
  createHandoffController,
  fixedHandoffTarget,
  handoffBlockerReason,
  handoffDispatchKey,
  handoffMarker,
  handoffMarkersIn,
  handoffNote,
  handlerLabelOf,
  hasHandoffMarker,
  issueShowsHandoff,
  stageHandlerRows,
} from "./handoff";
export type {
  FixedHandler,
  HandoffController,
  HandoffDeps,
  HandoffIssueSnapshot,
  HandoffMarker,
  HandoffOutcome,
  StageHandlerRow,
} from "./handoff";
export { useMikaChat } from "./use-mika-chat";
export type { MikaAgentRef, MikaChatContext, MikaChatModel } from "./use-mika-chat";
export {
  STAGE_VIEW_DEFS,
  returnTargetStages,
  returnTargetStepId,
  stageHandlerOf,
  stageViewStates,
  viewOfStep,
  viewStepIds,
} from "./stage-view";
export type {
  StageBadgeStatus,
  StageHandlerKind,
  StageHandlerView,
  StageStepMap,
  StageViewDef,
  StageViewId,
  StageViewInput,
  StageViewState,
} from "./stage-view";
export {
  PRODUCT_SUMMARY_LIMIT,
  buildStageProducts,
  chatProductFeed,
  groupProductsByTask,
  kindOfAttachment,
  productCardHasFullText,
  productCardSummary,
  productCommentText,
  productsOfStage,
  pullRequestStateLabel,
  stageTaskLabel,
} from "./stage-products";
export type {
  BuildStageProductsInput,
  ProductArtifactInput,
  ProductAttachmentInput,
  ProductCommentInput,
  ProductKind,
  ProductPullRequestInput,
  ProductSource,
  StageProduct,
  StageTask,
} from "./stage-products";

// MULT-148: explicit workflow status → fixed seven-stage workbench mapping
// and stage artifact aggregation.
export {
  CHANNEL_WORKFLOWS,
  GATE_CHECKLISTS,
  LIFECYCLE_STATUS_KEYS,
  LIGHTWEIGHT_CHANNEL_WORKFLOW,
  LIGHTWEIGHT_CHANNEL_WORKFLOW_NAME,
  STANDARD_CHANNEL_WORKFLOW,
  STANDARD_CHANNEL_WORKFLOW_NAME,
  WORKBENCH_STAGES,
  WORKBENCH_STAGE_BY_STATUS_KEY,
  isLifecycleStatusKey,
  mapChannelWorkflows,
  mapWorkflowToStages,
  parseInstructionChecklist,
  returnTargetStatusKey,
  returnTargetsBefore,
  stageMappingRows,
  stageOfStatusKey,
  workbenchStageDef,
} from "../workflow-stages";
export type {
  ChannelWorkflowConfig,
  GateChecklistDef,
  NormalizedHandlerKind,
  StageGateView,
  StageMapOptions,
  StageMappingRow,
  StageReturnTarget,
  StageStepView,
  StageView,
  WorkbenchStageDef,
  WorkbenchStageId,
  WorkflowChannel,
  WorkflowLike,
  WorkflowStageMap,
  WorkflowStepLike,
} from "../workflow-stages";
export {
  STAGE_BY_DOC_CATEGORY,
  aggregateStageArtifacts,
  artifactsOfStage,
  classifyComment,
  parseStageDocHeader,
} from "../stage-artifacts";
export type {
  ArtifactKind,
  CommentClassification,
  StageArtifact,
  StageArtifactGroup,
  StageArtifactInput,
  StageArtifactSummary,
  StageAttachmentInput,
  StageCommentInput,
  StageDocHeader,
  StageDocInput,
  StagePullRequestInput,
  StageReturnInput,
  StageSubIssueInput,
} from "../stage-artifacts";
