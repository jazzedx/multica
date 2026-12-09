import type { AgentTask, IssueStatusCategory } from "@multica/core/types";

/**
 * Public contract of the configurable human-agent requirement flow (MULT-31).
 *
 * Everything here is data: a flow configuration says who takes a step, a
 * dispatch command says what to hand to whom, and run facts say what the
 * platform reports. Nothing in this module calls the platform. The only way
 * work starts is an explicit `DispatchCommand` through a `DispatchAdapter`, so
 * editing a configuration never dispatches anything.
 *
 * Field names of the dispatch types follow the contract's own spelling
 * (`parent_issue_id`, `source_step`, …); they are not platform JSON.
 */

// ---------------------------------------------------------------------------
// Handlers

export type HandlerKind = "member" | "agent" | "squad";

export const HANDLER_KINDS: readonly HandlerKind[] = ["member", "agent", "squad"];

/**
 * Who takes a step or receives a dispatch. `id` is the workspace member row id
 * (the UUID of `mention://member/<id>`), the agent id, or the squad id. A
 * squad never runs as a group: only its leader is started.
 */
export interface HandlerRef {
  kind: HandlerKind;
  id: string;
}

/** `member:<id>` / `agent:<id>` / `squad:<id>`: a stable key for maps and markers. */
export function handlerKey(ref: HandlerRef): string {
  return `${ref.kind}:${ref.id}`;
}

export function isHandlerRef(value: unknown): value is HandlerRef {
  if (!value || typeof value !== "object") return false;
  const { kind, id } = value as Record<string, unknown>;
  return (
    typeof kind === "string" &&
    (HANDLER_KINDS as readonly string[]).includes(kind) &&
    typeof id === "string" &&
    id.trim() !== ""
  );
}

// ---------------------------------------------------------------------------
// Flow configuration

/** Roles of the default Squad template; a step names the role that takes it. */
export type SquadRole = "leader" | "prd" | "designer" | "member";

export const SQUAD_ROLES: readonly SquadRole[] = ["leader", "prd", "designer", "member"];

export interface FlowStep {
  /** Stable id; the defaults reuse the MULT-28 stage ids so old markers still read. */
  id: string;
  /** 1-based place in the main chain, without gaps. */
  order: number;
  title: string;
  summary: string;
  /** Who takes the step; null until the user picks someone. */
  handler: HandlerRef | null;
  /** The Squad role this step belongs to, for the collaboration graph. */
  role: SquadRole | null;
  /** What the step must deliver before anyone can accept it. */
  expectedOutputs: string[];
  /**
   * Optional helper agents. They never own the step and are never started by
   * entering it; a person dispatches each helper task on its own.
   */
  assistants: HandlerRef[];
}

export interface GateRule {
  id: string;
  title: string;
  summary: string;
  /** The step this gate follows in the main chain. */
  afterStep: string;
  /** Steps that may be dispatched only once the gate is approved. */
  unlocks: string[];
}

export interface FlowConfig {
  steps: FlowStep[];
  gates: GateRule[];
}

// ---------------------------------------------------------------------------
// Default Squad template

export interface SquadTemplateSlot {
  role: SquadRole;
  title: string;
  summary: string;
  /** Name of the existing agent this slot binds to; null binds the requester. */
  agentName: string | null;
}

export interface SquadTemplate {
  id: string;
  name: string;
  slots: SquadTemplateSlot[];
}

export interface SquadBinding {
  roles: Partial<Record<SquadRole, HandlerRef>>;
  /**
   * An existing, unarchived squad that already has the bound leader and both
   * agent roles as members; null when the workspace has none. Nothing is
   * created or reconfigured to make one.
   */
  squad: HandlerRef | null;
  /** Whether that squad also holds the bound human member. */
  humanInSquad: boolean;
  /** Roles the workspace could not bind, in template order. */
  unbound: SquadRole[];
}

/** A flow bound to one workspace: the configuration plus its Squad template. */
export interface CollabSetup {
  config: FlowConfig;
  squad: SquadBinding;
  /** Human-readable reasons for every step left without a handler. */
  issues: string[];
}

// ---------------------------------------------------------------------------
// Dispatch

export type StartMode = "now" | "backlog";

export const START_MODES: readonly StartMode[] = ["now", "backlog"];

export interface DispatchInstructions {
  /** Inputs: materials, upstream products, doc mentions. */
  inputs: string;
  scope: string;
  /** The one optional section. */
  constraints: string;
  acceptance: string;
}

/** The one shape every dispatch uses, whoever builds it: page, leader or step entry. */
export interface DispatchCommand {
  parent_issue_id: string;
  /** The step the root issue is in when the command is raised. */
  source_step: string;
  title: string;
  instructions: DispatchInstructions;
  target: HandlerRef;
  /** Ordered barrier group among the parent's sub-issues, >= 1. */
  stage: number;
  /** `now` creates the sub-issue as todo, `backlog` parks it. */
  start_mode: StartMode;
  expected_outputs: string[];
  /** Unique per parent issue; the same intent must produce the same key. */
  dispatch_key: string;
}

/**
 * What the adapter must do for an accepted plan. It describes a sub-issue to
 * create and whether creating it starts a run — never a run's result.
 */
export interface DispatchEffect {
  issueStatus: "todo" | "backlog";
  assignee: HandlerRef;
  /** True only for an agent or squad target started now; a member never starts a run. */
  startsRun: boolean;
  runner: "agent" | "squad_leader" | null;
}

export type DispatchErrorCode =
  | "invalid_command"
  | "unknown_step"
  | "stale_step"
  | "gate_locked"
  | "invalid_target"
  | "duplicate_dispatch_key"
  | "outcome_unknown"
  | "permission_denied";

export interface DispatchError {
  code: DispatchErrorCode;
  /** The offending field of the command, for `invalid_command`. */
  field?: string;
  /** The record that already holds the key, for `duplicate_dispatch_key` and `outcome_unknown`. */
  existing?: DispatchRecord;
  message: string;
}

export type DispatchPlan =
  | { ok: true; command: DispatchCommand; effect: DispatchEffect; record: DispatchRecord }
  | { ok: false; error: DispatchError };

export type DispatchRecordStatus = "accepted" | "created" | "unknown";

/** The saved parent + child + dispatch_key association of one dispatch. */
export interface DispatchRecord {
  dispatch_key: string;
  parent_issue_id: string;
  child_issue_id: string | null;
  source_step: string;
  target: HandlerRef;
  stage: number;
  start_mode: StartMode;
  /**
   * `accepted`: the command was taken up, no child issue known yet.
   * `created`: the child issue exists.
   * `unknown`: the call's outcome is unclear — reconcile before any retry.
   */
  status: DispatchRecordStatus;
}

export type DispatchLedgerEntry = Omit<DispatchRecord, "child_issue_id" | "status">;

/**
 * The dispatch records of the client, keyed by parent issue + dispatch_key.
 * Pure and in-memory; an adapter rehydrates it from the records it persisted
 * and keeps it for as long as the page is open.
 */
export interface DispatchLedger {
  lookup(parentIssueId: string, dispatchKey: string): DispatchRecord | undefined;
  /** Takes the key as `accepted`; throws when the parent already holds it. */
  reserve(entry: DispatchLedgerEntry): DispatchRecord;
  settle(
    parentIssueId: string,
    dispatchKey: string,
    status: "created" | "unknown",
    childIssueId?: string,
  ): DispatchRecord;
  list(parentIssueId: string): DispatchRecord[];
}

/** What the planner checks a command against, all read from the platform first. */
export interface DispatchContext {
  config: FlowConfig;
  /** The step the root issue is in right now; null before the flow starts. */
  currentStep: string | null;
  approvedGates: readonly string[];
  directory: TargetDirectory;
  ledger: DispatchLedger;
}

/**
 * What a dispatch came to. `accepted` and `created` are the only success
 * shapes: neither says anything about how the work itself is going.
 */
export type DispatchResult =
  | { status: "accepted"; record: DispatchRecord }
  | { status: "created"; record: DispatchRecord }
  | { status: "rejected"; error: DispatchError }
  | { status: "unknown"; record: DispatchRecord };

/**
 * The seam the page talks to. `dispatch` validates against what the platform
 * holds right now (the root issue's step, the ledger, the targets) and then
 * performs at most one plan; `reconcile` only reads, to settle an `unknown`.
 */
export interface DispatchAdapter {
  dispatch(command: DispatchCommand): Promise<DispatchResult>;
  reconcile(parentIssueId: string, dispatchKey: string): Promise<DispatchResult>;
}

// ---------------------------------------------------------------------------
// What the planner checks targets against

export interface TargetAgentLike {
  id: string;
  name?: string;
  archived_at?: string | null;
  system_key?: string;
  /** False exactly when the agent has no runtime; absent on older backends. */
  runtime_bound?: boolean;
}

export interface TargetMemberLike {
  id: string;
}

export interface TargetSquadLike {
  id: string;
  leader_id: string;
  archived_at?: string | null;
  /** Full membership; absent when it has not been loaded, which matches no squad. */
  members?: readonly { member_type: string; member_id: string }[];
}

export interface TargetDirectory {
  members: readonly TargetMemberLike[];
  agents: readonly TargetAgentLike[];
  squads: readonly TargetSquadLike[];
}

// ---------------------------------------------------------------------------
// Run state

/** The one status vocabulary the collaboration graph draws. */
export type RunStatus =
  /** Created in the backlog, waiting for a person to start it. */
  | "unscheduled"
  /** todo, waiting for its dependencies or its runtime. */
  | "queued"
  | "running"
  /** A person has to act: accept a result, approve a gate, or do the work. */
  | "waiting_human"
  | "failed"
  /** Business-complete: the sub-issue is done or closed, or the step was accepted. */
  | "completed";

export type StepRunStatus = RunStatus | "not_started";

export interface RunSnapshot {
  task_id: string;
  status: AgentTask["status"];
}

/** One dispatched sub-task as the platform reports it. */
export interface RunTaskFact {
  record: DispatchRecord;
  title: string;
  /** Key of the child issue's status (`todo`, `backlog`, …). */
  issueStatus: string | null;
  /** Category the platform resolved that status to. */
  issueCategory: IssueStatusCategory | null;
  /** The latest run on the child issue; null when it has none. */
  run: RunSnapshot | null;
  /** Who raised the dispatch: the squad leader, or null for the page / a person. */
  dispatchedBy: HandlerRef | null;
}

export interface ReturnFact {
  fromStep: string;
  toStep: string;
  /** True while the rework is still open. */
  open: boolean;
}

export interface StepArtifact {
  step: string;
  title: string;
  docId?: string;
}

/**
 * The run-time truth of one root issue. MULT-32 collects these from Issue,
 * Task Run, Squad Handoff, artifact and gate data; nothing here is derived
 * on the client's behalf.
 */
export interface RunFacts {
  /** The step the root issue is in; null before the flow starts. */
  currentStep: string | null;
  approvedGates: string[];
  /** Steps a person or the leader signed off beyond gate approval. */
  acceptedSteps: string[];
  tasks: RunTaskFact[];
  returns: ReturnFact[];
  artifacts: StepArtifact[];
}

// ---------------------------------------------------------------------------
// Graph projection

export type NodeKind = "member" | "agent" | "squad" | "leader" | "gate" | "artifact" | "task" | "unassigned";

export interface CollabNode {
  id: string;
  kind: NodeKind;
  label: string;
  status: StepRunStatus;
  /** The step a step, gate or artifact node belongs to. */
  step?: string;
  /** Who executes: the step's handler, the squad leader, or the task's target. */
  handler?: HandlerRef | null;
  /** Ids of the task nodes hanging under this node. */
  tasks?: string[];
  docId?: string;
}

export type EdgeKind = "flow" | "handoff" | "return";

export interface CollabEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  /** For a return edge: whether the rework is still open. */
  open?: boolean;
}

export interface FlowChainItem {
  /** 1-based place in the numbered main chain. */
  index: number;
  kind: "step" | "gate";
  id: string;
  title: string;
}

export interface CollabSnapshot {
  config: FlowConfig;
  squad: SquadBinding | null;
  /** Leader agent id by squad id, for the squads steps hand to (`Squad.leader_id`). */
  squadLeaders?: Readonly<Record<string, string>>;
  facts: RunFacts;
}

/** Everything the collaboration graph draws, as plain data. */
export interface CollabGraph {
  chain: FlowChainItem[];
  nodes: CollabNode[];
  edges: CollabEdge[];
  /** Node id of the step the root issue is in; null before the flow starts. */
  current: string | null;
}

// ---------------------------------------------------------------------------
// Constants

/** `Agent.system_key` of the built-in Chief of Staff; identity, never the display name. */
export const MIKA_SYSTEM_KEY = "mika";

/** The step id of each default step. */
export const DEFAULT_STEP_IDS = { research: "research", prd: "prd", uiDraft: "ui_draft" } as const;

/** The default human gate between 客户调研 and the two drafting steps. */
export const DEFAULT_GATE_ID = "materials";

/**
 * Contract limits, enforced before the platform is called. The key limit
 * keeps a key inside one record marker.
 */
export const DISPATCH_LIMITS = { title: 200, dispatchKey: 128 } as const;
