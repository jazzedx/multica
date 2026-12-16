import type {
  CollabGraph,
  CollabSnapshot,
  FlowConfig,
  HandlerRef,
  StepRunStatus,
} from "./contract";
import type { SquadHandoffFact } from "../dispatch/facts";

/**
 * What the workbench adds around the contract (MULT-31) and the dispatch
 * adapter (MULT-32): the workspace directory the page names things by, the
 * run facts the adapter collected, and the drawing vocabulary of the network.
 *
 * There is no second flow, status or dispatch model here. A step is a
 * `FlowStep`, a gate a `GateRule`, a status a `StepRunStatus`, and the only
 * way work starts is a `DispatchCommand` through the adapter.
 */

/** The workspace's existing agents, people and squads; never created or edited here. */
export interface WorkbenchDirectory {
  agents: { id: string; name: string; system_key?: string }[];
  /** `id` is the member row; `userId` is what a workflow's member handler stores. */
  members: { id: string; name: string; userId?: string }[];
  squads: {
    id: string;
    name: string;
    leaderId: string;
    members: { kind: "member" | "agent"; id: string; role: string }[];
  }[];
}

/** Where a person opens a dispatched sub-task. */
export interface WorkbenchTaskLink {
  identifier: string;
  href: string | null;
}

/**
 * One uploaded file on the root requirement issue. `href` is the durable
 * download URL the server hands out for markdown bodies, so the same record
 * serves both the page's link and the dispatched task's instructions.
 */
export interface StepMaterial {
  id: string;
  title: string;
  href: string;
}

/** The contract's snapshot, plus what the adapter read that the contract leaves out. */
export interface WorkbenchSnapshot extends CollabSnapshot {
  /** Real handoffs inside a squad: a leader run, then a member run. */
  handoffs: readonly SquadHandoffFact[];
  /** Sub-task links by dispatch_key; a record the page cannot open is simply absent. */
  taskLinks: Readonly<Record<string, WorkbenchTaskLink>>;
  /** The href of a product document, or null when the page cannot link it. */
  docHref: (docId: string | undefined) => string | null;
}

export type WorkbenchDensity = "overview" | "detail";

export type WorkbenchSelection =
  /** A chain item: a step or a gate, by id. */
  | { kind: "step"; id: string }
  /** The squad leader, by agent id. */
  | { kind: "leader"; id: string }
  | { kind: "artifact"; id: string }
  /** A dispatched sub-task, by dispatch_key. */
  | { kind: "task"; id: string };

export type WorkbenchPanel = "overview" | "step_config" | "gate_form" | "artifact" | "task" | "actor";

export type NetworkNodeKind = "member" | "agent" | "leader" | "gate" | "artifact" | "task";

/** One drawn node: a contract node given a name, a place and a link. */
export interface NetworkNode {
  id: string;
  kind: NetworkNodeKind;
  label: string;
  /** The line under the label: the current task, role or product. */
  detail: string;
  status: StepRunStatus;
  /** The chain steps this node takes part in, in chain order. */
  stepIds: string[];
  x: number;
  y: number;
  /** The id of the contract node this node stands for. */
  ref: string;
  handler?: HandlerRef | null;
  /** The platform id of the agent or member behind the node. */
  actorId?: string;
  href?: string | null;
  squadId?: string | null;
  role?: string | null;
}

export type NetworkEdgeKind = "flow" | "handoff" | "link" | "return" | "produce" | "task";

export interface NetworkEdge {
  id: string;
  from: string;
  to: string;
  kind: NetworkEdgeKind;
  /** True only on the path that is running or queued right now. */
  active: boolean;
  /** True on a return whose rework is still open. */
  open?: boolean;
}

export type Network = {
  nodes: NetworkNode[];
  edges: NetworkEdge[];
  width: number;
  height: number;
};

export interface NetworkOptions {
  /** Squads whose sub-tasks are laid out. */
  expandedSquads: readonly string[];
  /**
   * `wide` lays the network out across columns for a desktop; `stacked` puts
   * the same nodes one under another so a phone reads it without scrolling
   * sideways.
   */
  layout?: "wide" | "stacked";
}

/** The same step (or gate) as the contract chain item names it. */
export function chainNodeId(kind: "step" | "gate", id: string): string {
  return `${kind}:${id}`;
}

/** The config and graph the network is laid out from. */
export type NetworkSource = {
  config: FlowConfig;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
};
