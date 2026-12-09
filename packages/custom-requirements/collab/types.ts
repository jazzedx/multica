/**
 * The collaboration workbench's own vocabulary. A step is one numbered box of
 * the chain on top of the page; a gate step is a human checkpoint; a handler
 * is who (or which squad) owns a work step.
 *
 * The runtime half (`CollabSnapshot`) holds only facts read back from the
 * platform. Nothing here is derived on the server, and nothing is guessed:
 * a step with no fact behind it stays "idle".
 */

export type CollabHandlerKind = "member" | "agent" | "squad";

export interface CollabHandlerRef {
  kind: CollabHandlerKind;
  id: string;
  name: string;
}

export type CollabStartMode = "todo" | "backlog";

export type CollabStepKind = "work" | "gate";

export interface CollabStepConfig {
  id: string;
  kind: CollabStepKind;
  title: string;
  summary: string;
  /** Who owns the step. Null until a human configures it. */
  handler: CollabHandlerRef | null;
  /** The step that must finish before this one may start. */
  after: string | null;
  /** What the step hands on, in the page's own words. */
  artifactLabel: string | null;
  /** Only meaningful for agent and squad handlers. */
  startMode: CollabStartMode;
}

export interface CollabFlowConfig {
  steps: CollabStepConfig[];
}

export type CollabStatus =
  | "idle"
  | "pending"
  | "queued"
  | "running"
  | "waiting_human"
  | "failed"
  | "returned"
  | "done";

export type CollabRunState = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface CollabRunFact {
  id: string;
  state: CollabRunState;
  actorName: string;
  /** The agent that ran, so a member node can tell its own runs from the squad's. */
  actorId: string;
  createdAt: string;
  durationSec: number | null;
  error?: string | null;
}

export type CollabTaskState = "backlog" | "todo" | "in_progress" | "blocked" | "done" | "cancelled";

export interface CollabTaskFact {
  id: string;
  identifier: string;
  title: string;
  state: CollabTaskState;
  assigneeId: string | null;
  assigneeName: string | null;
  href: string | null;
}

export interface CollabArtifactFact {
  id: string;
  stepId: string;
  title: string;
  href: string | null;
}

export type CollabGateDecision = "approve" | "return";

export interface CollabGateFact {
  stepId: string;
  decision: CollabGateDecision | null;
  note: string;
  at: string | null;
  actor: string | null;
}

/** One real handoff between two members of a squad. */
export interface CollabHandoffFact {
  id: string;
  fromId: string;
  toId: string;
  label: string;
  at: string | null;
}

export interface CollabStepRuntime {
  stepId: string;
  status: CollabStatus;
  runs: CollabRunFact[];
  tasks: CollabTaskFact[];
  /** True once a dispatch for this step was recorded on the root issue. */
  dispatched: boolean;
}

export interface CollabSnapshot {
  steps: Record<string, CollabStepRuntime>;
  artifacts: CollabArtifactFact[];
  gates: Record<string, CollabGateFact>;
  handoffs: CollabHandoffFact[];
}

export interface CollabDirectoryEntry {
  id: string;
  name: string;
  /** The product-defined agent this is (e.g. `mika`); absent for ordinary agents. */
  systemKey?: string;
}

export interface CollabSquadEntry {
  id: string;
  name: string;
  leaderId: string;
  members: { kind: "member" | "agent"; id: string; role: string }[];
}

/** The workspace's existing agents, people and squads; never created or edited here. */
export interface CollabDirectory {
  agents: CollabDirectoryEntry[];
  members: CollabDirectoryEntry[];
  squads: CollabSquadEntry[];
}

export type CollabNodeKind = "member" | "agent" | "leader" | "gate" | "artifact" | "task";

export interface CollabNode {
  id: string;
  kind: CollabNodeKind;
  label: string;
  /** The line under the label: current task, role or product. */
  detail: string;
  status: CollabStatus;
  /** The chain steps this node takes part in, in chain order. */
  stepIds: string[];
  x: number;
  y: number;
  actorId?: string;
  href?: string | null;
  squadId?: string | null;
  role?: string | null;
}

export type CollabEdgeKind = "flow" | "handoff" | "link" | "return" | "produce" | "task";

export interface CollabEdge {
  id: string;
  from: string;
  to: string;
  kind: CollabEdgeKind;
  /** True only on the path that is running or queued right now. */
  active: boolean;
  label: string | null;
}

export type CollabSelection =
  | { kind: "step"; id: string }
  | { kind: "actor"; id: string }
  | { kind: "artifact"; id: string }
  | { kind: "task"; id: string };

export type CollabDensity = "overview" | "detail";

export type CollabPanel =
  | "overview"
  | "step_config"
  | "gate_form"
  | "artifact"
  | "task"
  | "actor";

/** The dispatch command, field for field as the pipeline contract names it. */
export interface DispatchCommand {
  parent_issue_id: string;
  source_step: string;
  title: string;
  instructions: string;
  target: { kind: CollabHandlerKind; id: string };
  stage: number;
  start_mode: CollabStartMode;
  expected_outputs: string[];
  dispatch_key: string;
}

export type DispatchResult =
  | { accepted: true; dispatch_key: string; child_issue_id: string | null }
  | {
      accepted: false;
      dispatch_key: string;
      code: "rejected" | "stale_step" | "invalid_target" | "unavailable" | "uncertain";
      message: string;
    };

/**
 * The one seam between the workbench and real dispatch. The page only ever
 * calls `dispatch`; whether it reaches the platform adapter is decided by the
 * binding passed in, never by the components.
 */
export interface DispatchPort {
  dispatch(command: DispatchCommand): Promise<DispatchResult>;
}

/** A port for a workspace where the dispatch adapter is not bound yet. */
export function unavailableDispatchPort(reason: string): DispatchPort {
  return {
    async dispatch(command) {
      return { accepted: false, dispatch_key: command.dispatch_key, code: "unavailable", message: reason };
    },
  };
}
