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
  COLLAB_SQUAD_NAME,
  COLLAB_WORKFLOW_DESCRIPTION,
  COLLAB_WORKFLOW_NAME,
  COLLAB_WORKFLOW_SEED,
  collabSetupFromWorkflow,
  collabWorkflowWrite,
  findCollabWorkflow,
  findDefaultSquad,
  flowFromWorkflow,
  handlerRefOf,
  isCollabWorkflow,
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
export { combineRunStatus, projectCollabGraph, runStatusFromTask, stepRunStatus } from "./projection";

// The collaboration workbench (MULT-33). It builds on the contract and the
// dispatch adapter above and exports only page-level pieces.
export { CollabWorkbench } from "./workbench";
export { CollabNetwork, StepChain } from "./graph";
export { ChatPanel, InputsAndPeople, SidePanel } from "./side-panel";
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

// The real workflow/Squad source (MULT-36): platform rows in, contract types
// out, and configuration writes back to the workflow row.
export {
  BUILT_IN_STATUS_KEYS,
  effectiveWorkflow,
  expectedOutputsFromInstructions,
  flowSourceDirectory,
  flowSourceTargets,
  pipelineSquadIds,
  pipelineWorkflowSteps,
  resolveRequirementFlowSource,
  resolveSquad,
  resolveWorkflowHandler,
  stepSummary,
  type FlowSourceAgentRow,
  type FlowSourceIssue,
  type FlowSourceIssueCode,
  type FlowSourceIssueRow,
  type FlowSourceMemberRow,
  type FlowSourceProjectRow,
  type FlowSourceSquad,
  type FlowSourceSquadMemberRow,
  type FlowSourceSquadMembers,
  type FlowSourceSquadRole,
  type FlowSourceStatusRow,
  type RequirementFlowSource,
  type SettledFlowSourceRows,
} from "./flow-source";
export { requirementFlowSourceKeys, useRequirementFlowSource } from "./flow-source-queries";
export {
  saveStepHandler,
  saveWorkflowHandoff,
  workflowHandlerFromRef,
  workflowStepsAfterHandoff,
  workflowWriteRequest,
  type WorkflowHandoffUpdate,
  type WorkflowWritePort,
} from "./flow-source-mutations";
