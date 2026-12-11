import type { AgentPresenceDetail } from "@multica/core/agents";
import type {
  AgentTask,
  IssueWorkflow,
  IssueWorkflowStep,
  SquadMemberStatus,
  TimelineEntry,
} from "@multica/core/types";
import type { TaskMessagePayload } from "@multica/core/types/events";
import { DEV_PIPELINE_COLUMNS } from "../stage-model";

/**
 * The collaboration canvas: who actually worked on one issue, and how the work
 * moved between them.
 *
 * Nothing here is a fixed topology. The nodes are derived from the runs the
 * issue really recorded plus the handler of the column it currently sits on;
 * a column nobody touched draws nothing, and an executor that never ran is
 * absent. The canvas only draws what the platform stored.
 */

export type CanvasNodeKind = "agent" | "squad" | "member";

/** What a participant is doing on this issue, read from its own runs. */
export type CanvasRunState =
  | "running"
  | "queued"
  | "failed"
  | "cancelled"
  | "completed"
  | /** A person whose column the issue is parked on. */
    "waiting"
  | /** Handed the issue, nothing started yet. */
    "idle";

/**
 * The squad's real-time judgement of a member, or workspace presence when the
 * agent is in no squad. Independent of this issue: it says whether the
 * executor is alive, not whether it is working here.
 */
export type CanvasLiveState =
  | "working"
  | "queued"
  | "idle"
  | "offline"
  | "unstable"
  | "archived";

export interface CanvasNode {
  /** Stable key: `<kind>:<id>`, so a selection survives a refetch. */
  id: string;
  kind: CanvasNodeKind;
  refId: string;
  /** The column this participant last served on this issue. */
  columnKey: string;
  /** The most recent run of this participant on this issue, when it has one. */
  latestTaskId: string | null;
  /** The squad the latest run belonged to, when it was a squad run. */
  squadId: string | null;
  /** True when the latest run was the squad leader's. */
  isLeader: boolean;
  runState: CanvasRunState;
  liveState: CanvasLiveState | null;
  /** The issue sits on this participant's column right now. */
  current: boolean;
}

export interface CanvasLane {
  statusKey: string;
  nodes: CanvasNode[];
}

/**
 * A handoff between two columns that both have a participant on the canvas.
 * `handoff` is the main chain; `rework` only exists when the issue really went
 * back, so its `count` and `lastAt` come from the recorded status changes.
 */
export interface CanvasEdge {
  id: string;
  kind: "handoff" | "rework";
  fromStatusKey: string;
  toStatusKey: string;
  count: number;
  lastAt: string | null;
}

export interface CanvasGraph {
  lanes: CanvasLane[];
  edges: CanvasEdge[];
}

export interface CanvasSource {
  workflow: IssueWorkflow;
  /** The column the issue sits on right now. */
  statusKey: string;
  /** Every run the issue recorded. */
  runs: readonly AgentTask[];
  /** The issue's own timeline, oldest first as the server returns it. */
  timeline: readonly TimelineEntry[];
  /** Squad member status snapshots, by squad id. */
  squadStatus: ReadonlyMap<string, readonly SquadMemberStatus[]>;
  /** Workspace presence, by agent id. */
  presence: ReadonlyMap<string, AgentPresenceDetail>;
}

const PIPELINE_COLUMNS: ReadonlySet<string> = new Set(DEV_PIPELINE_COLUMNS);

/**
 * Epoch milliseconds of a wire timestamp; 0 when there is none to read.
 *
 * Timestamps are compared as numbers, never as text: Go's `time.Time` JSON
 * omits an all-zero fraction, so `…:00Z` and `…:00.500Z` are the same second
 * in two spellings, and the one that is later in time sorts first as text.
 */
function timeMs(value: string | null | undefined): number {
  const parsed = Date.parse(value ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Run states that mean the work has not finished yet. */
const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "dispatched",
  "waiting_local_directory",
  "deferred",
  "running",
]);

/** The workflow's pipeline columns, in the order the workflow lists them. */
function pipelineColumns(workflow: IssueWorkflow): IssueWorkflowStep[] {
  return workflow.steps.filter((step) => PIPELINE_COLUMNS.has(step.status_key));
}

/** True when a column's handler is the executor that produced a run. */
function columnRunsOn(step: IssueWorkflowStep, run: AgentTask): boolean {
  if (step.handler.type === "squad") return !!run.squad_id && step.handler.id === run.squad_id;
  if (step.handler.type === "agent") return !run.squad_id && step.handler.id === run.agent_id;
  return false;
}

/** Every column the issue was moved to, oldest first. */
function columnChanges(timeline: readonly TimelineEntry[]): { at: string; status: string }[] {
  return timeline
    .filter((entry) => entry.type === "activity" && entry.action === "status_changed")
    .flatMap((entry) => {
      const to = entry.details?.to;
      return typeof to === "string" ? [{ at: entry.created_at, status: to }] : [];
    })
    .sort((a, b) => timeMs(a.at) - timeMs(b.at));
}

/** The column the issue was on at a moment, or null before its first change. */
function statusAt(changes: readonly { at: string; status: string }[], at: string): string | null {
  let status: string | null = null;
  for (const change of changes) {
    if (timeMs(change.at) > timeMs(at)) break;
    status = change.status;
  }
  return status;
}

/**
 * The column a run belongs to. A run records no status of its own, so the
 * column is the one the issue sat on when the run was created — read from the
 * recorded status changes — as long as that column's handler started it. A run
 * the timeline cannot place falls back to the first column that names its
 * executor; one no column names is not drawn at all.
 */
function columnOfRun(
  run: AgentTask,
  columns: readonly IssueWorkflowStep[],
  changes: readonly { at: string; status: string }[],
): string | null {
  const status = statusAt(changes, run.created_at);
  const step = status ? columns.find((candidate) => candidate.status_key === status) : undefined;
  if (step && columnRunsOn(step, run)) return step.status_key;
  return columns.find((candidate) => columnRunsOn(candidate, run))?.status_key ?? null;
}

function nodeId(kind: CanvasNodeKind, refId: string): string {
  return `${kind}:${refId}`;
}

function newestFirst(runs: readonly AgentTask[]): AgentTask[] {
  return [...runs].sort((a, b) => timeMs(b.created_at) - timeMs(a.created_at));
}

function runStateOf(runs: readonly AgentTask[], kind: CanvasNodeKind): CanvasRunState {
  if (kind === "member") return "waiting";
  if (runs.length === 0) return "idle";
  if (runs.some((run) => run.status === "running")) return "running";
  if (runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status))) return "queued";
  const latest = newestFirst(runs)[0];
  if (!latest) return "idle";
  if (latest.status === "failed") return "failed";
  if (latest.status === "cancelled") return "cancelled";
  if (latest.status === "completed") return "completed";
  return "idle";
}

function liveStateOf(
  node: CanvasNode,
  source: Pick<CanvasSource, "squadStatus" | "presence">,
): CanvasLiveState | null {
  if (node.kind !== "agent") return null;
  if (node.squadId) {
    const member = source.squadStatus
      .get(node.squadId)
      ?.find((row) => row.member_type === "agent" && row.member_id === node.refId);
    if (member?.status) return member.status;
  }
  const presence = source.presence.get(node.refId);
  if (!presence) return null;
  if (presence.availability === "archived") return "archived";
  if (presence.availability === "unstable") return "unstable";
  if (presence.availability === "offline") return "offline";
  if (presence.workload === "working") return "working";
  if (presence.workload === "queued") return "queued";
  return "idle";
}

/** The main chain: neighbouring participants, in the order the columns run. */
function handoffEdges(lanes: readonly CanvasLane[]): CanvasEdge[] {
  const edges: CanvasEdge[] = [];
  for (let index = 1; index < lanes.length; index += 1) {
    const from = lanes[index - 1];
    const to = lanes[index];
    if (!from || !to) continue;
    edges.push({
      id: `handoff:${from.statusKey}>${to.statusKey}`,
      kind: "handoff",
      fromStatusKey: from.statusKey,
      toStatusKey: to.statusKey,
      count: 0,
      lastAt: null,
    });
  }
  return edges;
}

/**
 * The returns the issue really made: a recorded status change that sent it to
 * the `back_status_key` of the column it was on. A change the workflow does not
 * name as a way back is not a rework, and nothing is inferred from the graph.
 *
 * The gate that sent the work back keeps its edge even when nobody on it is on
 * the canvas — a person moves an issue by changing its column, not by running —
 * but a return is only drawn when the column it goes back to has a participant
 * to receive it.
 */
function reworkEdges(
  timeline: readonly TimelineEntry[],
  columns: readonly IssueWorkflowStep[],
  laneKeys: ReadonlySet<string>,
): CanvasEdge[] {
  const moves = new Map<string, CanvasEdge>();
  for (const entry of timeline) {
    if (entry.type !== "activity" || entry.action !== "status_changed") continue;
    const from = entry.details?.from;
    const to = entry.details?.to;
    if (typeof from !== "string" || typeof to !== "string") continue;
    const step = columns.find((candidate) => candidate.status_key === from);
    if (!step?.back_status_key || step.back_status_key !== to) continue;
    if (!laneKeys.has(to)) continue;
    const id = `rework:${from}>${to}`;
    const existing = moves.get(id);
    if (existing) {
      existing.count += 1;
      if (existing.lastAt === null || timeMs(entry.created_at) > timeMs(existing.lastAt)) {
        existing.lastAt = entry.created_at;
      }
      continue;
    }
    moves.set(id, {
      id,
      kind: "rework",
      fromStatusKey: from,
      toStatusKey: to,
      count: 1,
      lastAt: entry.created_at,
    });
  }
  return [...moves.values()];
}

export function buildCanvasGraph(source: CanvasSource): CanvasGraph {
  const columns = pipelineColumns(source.workflow);
  const changes = columnChanges(source.timeline);
  const nodes = new Map<string, CanvasNode>();
  const order: string[] = [];
  const runsByNode = new Map<string, AgentTask[]>();

  // Newest run first: the first run seen for a participant is its latest, and
  // the column that run belongs to is where the canvas draws it. Older runs
  // still count towards its state, but never move it.
  for (const run of newestFirst(source.runs)) {
    if (run.agent_id === "") continue;
    const columnKey = columnOfRun(run, columns, changes);
    if (!columnKey) continue;
    const id = nodeId("agent", run.agent_id);
    runsByNode.set(id, [...(runsByNode.get(id) ?? []), run]);
    if (nodes.has(id)) continue;
    nodes.set(id, {
      id,
      kind: "agent",
      refId: run.agent_id,
      columnKey,
      latestTaskId: run.id,
      squadId: run.squad_id ?? null,
      isLeader: run.is_leader_task === true,
      runState: "idle",
      liveState: null,
      current: false,
    });
    order.push(id);
  }

  // Whoever the current column hands the issue to is on the canvas even before
  // it has run: that is the handoff the issue is waiting on. A handler the
  // column already shows — the same agent, or a member of the same squad —
  // gets no second node.
  const current = columns.find((step) => step.status_key === source.statusKey);
  const handler = current?.handler;
  if (
    current &&
    handler?.id &&
    (handler.type === "agent" || handler.type === "squad" || handler.type === "member")
  ) {
    const inColumn = [...nodes.values()].filter(
      (node) => node.columnKey === current.status_key,
    );
    const covered =
      handler.type === "squad"
        ? inColumn.some((node) => node.squadId === handler.id)
        : inColumn.some((node) => node.kind === handler.type && node.refId === handler.id);
    const id = nodeId(handler.type, handler.id);
    if (!covered && !nodes.has(id)) {
      nodes.set(id, {
        id,
        kind: handler.type,
        refId: handler.id,
        columnKey: current.status_key,
        latestTaskId: null,
        squadId: handler.type === "squad" ? handler.id : null,
        isLeader: false,
        runState: "idle",
        liveState: null,
        current: false,
      });
      order.push(id);
    }
  }

  for (const node of nodes.values()) {
    node.runState = runStateOf(runsByNode.get(node.id) ?? [], node.kind);
    node.liveState = liveStateOf(node, source);
    node.current = node.columnKey === source.statusKey;
  }

  const lanes: CanvasLane[] = [];
  for (const step of columns) {
    const laneNodes = order
      .map((id) => nodes.get(id))
      .filter((node): node is CanvasNode => node !== undefined && node.columnKey === step.status_key);
    if (laneNodes.length > 0) lanes.push({ statusKey: step.status_key, nodes: laneNodes });
  }

  const laneKeys = new Set(lanes.map((lane) => lane.statusKey));
  return {
    lanes,
    edges: [...handoffEdges(lanes), ...reworkEdges(source.timeline, columns, laneKeys)],
  };
}

/** What a participant last said it was doing, as the platform recorded it. */
export interface CanvasAction {
  text: string;
  at: string | null;
  /** `run` is the newest message of its latest run, `comment` its newest comment. */
  source: "run" | "comment";
}

/**
 * The current action of one node, read from real records only: the newest
 * readable message of its latest run, else its newest comment on the issue.
 * Nothing is generated — a participant that left no text has no action, and
 * the caller says so rather than inventing one.
 */
export function latestCanvasAction(input: {
  node: CanvasNode;
  messages: readonly TaskMessagePayload[];
  timeline: readonly TimelineEntry[];
}): CanvasAction | null {
  const { node } = input;
  if (node.latestTaskId) {
    const newest = input.messages
      .filter(
        (message) =>
          message.task_id === node.latestTaskId &&
          message.details_hidden !== true &&
          (message.content ?? "").trim() !== "",
      )
      .sort((a, b) => b.seq - a.seq)[0];
    if (newest) {
      return {
        text: (newest.content ?? "").trim(),
        at: newest.created_at ?? null,
        source: "run",
      };
    }
  }

  // A squad node stands for the column's handoff, not for a speaker.
  if (node.kind === "squad") return null;

  const authored = input.timeline
    .filter(
      (entry) =>
        entry.type === "comment" &&
        entry.actor_type === node.kind &&
        entry.actor_id === node.refId &&
        !entry.deleted_at &&
        (entry.content ?? "").trim() !== "",
    )
    .sort((a, b) => timeMs(b.created_at) - timeMs(a.created_at))[0];
  if (!authored) return null;
  return {
    text: (authored.content ?? "").trim(),
    at: authored.created_at,
    source: "comment",
  };
}
