// Turns a collaboration snapshot into what the workspace boards and a squad's
// run graph draw. One reading of a snapshot: an issue's state, its requester
// and where it ended up are decided here once, so the pictures cannot
// disagree. Pure, so each picture can be tested without a browser.

import type { Collaboration, CollaborationIssue, CollaborationRun } from "@multica/core/collaboration";

/**
 * How a node or an edge reads at a glance. `idle` is a node with nothing in
 * flight and nothing wrong; edges are never idle.
 */
export type FlowState = "running" | "queued" | "failed" | "done" | "idle";
export type OutcomeKey = "review" | "done" | "attention";

/** The squad of work an agent did outside any squad. */
export const NO_SQUAD = "none";
/** The requester of work nobody asked for in person, such as an autopilot's. */
export const NO_REQUESTER = "none";

const RUNNING = new Set(["running", "dispatched"]);
const QUEUED = new Set(["queued", "deferred", "waiting_local_directory"]);

/** A run status the client has never heard of reads as finished: neutral. */
export function runFlowState(status: string): Exclude<FlowState, "idle"> {
  if (RUNNING.has(status)) return "running";
  if (QUEUED.has(status)) return "queued";
  if (status === "failed") return "failed";
  return "done";
}

/**
 * Who asked for an issue. The server names them, from the issue itself and
 * its whole history; where it names nobody, the member who created the issue
 * stands in. The window's runs are not asked: an answer that changes with the
 * time range is not an answer.
 */
function issueRequester(issue: Pick<CollaborationIssue, "requester_id" | "creator_type" | "creator_id">): string {
  if (issue.requester_id) return issue.requester_id;
  return issue.creator_type === "member" && issue.creator_id ? issue.creator_id : NO_REQUESTER;
}

/**
 * A sub-issue an agent filed was asked for by whoever asked for the issue
 * above it, not by nobody. Fills in every issue that reads as `NO_REQUESTER`
 * from its nearest ancestor that has a person, as far as the ancestors are
 * among `issues`.
 */
function inheritRequesters(
  issues: Iterable<Pick<CollaborationIssue, "id" | "parent_issue_id">>,
  requesterByIssue: Map<string, string>,
): void {
  const parentOf = new Map<string, string | null>();
  for (const issue of issues) parentOf.set(issue.id, issue.parent_issue_id);
  for (const [id, first] of parentOf) {
    if (requesterByIssue.get(id) !== NO_REQUESTER) continue;
    let parent = first;
    for (let hops = 0; parent && hops < 20; hops += 1) {
      const asked = requesterByIssue.get(parent);
      if (asked && asked !== NO_REQUESTER) {
        requesterByIssue.set(id, asked);
        break;
      }
      parent = parentOf.get(parent) ?? null;
    }
  }
}

const STATE_RANK: Record<FlowState, number> = { running: 0, queued: 1, failed: 2, idle: 3, done: 4 };

/** Newest first, as the server orders runs: by creation, then by id. */
const newestFirst = (a: CollaborationRun, b: CollaborationRun) =>
  a.created_at !== b.created_at ? (a.created_at < b.created_at ? 1 : -1) : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;

const isInFlight = (run: CollaborationRun) => {
  const state = runFlowState(run.status);
  return state === "running" || state === "queued";
};

/** The snapshot, indexed and read once. */
export interface CollaborationIndex {
  snapshot: Collaboration;
  issueById: Map<string, CollaborationIssue>;
  runById: Map<string, CollaborationRun>;
  /** Newest first. Restricted runs belong to no issue here. */
  runsByIssue: Map<string, CollaborationRun[]>;
  /** A member id, or `NO_REQUESTER`, for every issue in the snapshot. */
  requesterByIssue: Map<string, string>;
  /** How an issue reads: `done` once closed, else what its runs say. */
  stateByIssue: Map<string, FlowState>;
  /** Where an issue ended up, for the ones that left the agents' hands or need someone. */
  outcomeByIssue: Map<string, OutcomeKey>;
  /**
   * The failed runs nothing has made good: no other run on the issue was
   * started after the failure, and the issue is still open. A failure that a
   * retry, a rerun or another agent picked up is history, whatever became of
   * the issue since.
   */
  standingFailures: Set<string>;
  /** Board stats duration bands from the server when present. */
  issueDurationsById: Map<string, IssueDurationSegments>;
  /** Per-status durations from the server when present; empty on older servers. */
  issueStagesById: Map<string, IssueStageEntry[]>;
}

export type IssueStageSpan = {
  startedAt: string;
  endedAt: string;
  durationMs: number;
  inProgress: boolean;
};

export type IssueStageEntry = {
  statusKey: string;
  enteredAt: string;
  leftAt: string | null;
  durationMs: number;
  agentMs: number;
  humanMs: number;
  runtimeMs: number;
  queueMs: number;
  visits: number;
  inProgress: boolean;
  /** Each visit's calendar interval; empty on an older server. */
  spans: IssueStageSpan[];
};

export type IssueDurationSegments = {
  agentMs: number;
  humanMs: number;
  runtimeMs: number;
  queueMs: number;
};

export function indexCollaboration(snapshot: Collaboration): CollaborationIndex {
  const issueById = new Map(snapshot.issues.map((issue) => [issue.id, issue]));
  const runById = new Map(snapshot.runs.map((run) => [run.id, run]));
  const runsByIssue = new Map<string, CollaborationRun[]>();
  for (const run of [...snapshot.runs].sort(newestFirst)) {
    if (run.restricted || !issueById.has(run.issue_id)) continue;
    (runsByIssue.get(run.issue_id) ?? runsByIssue.set(run.issue_id, []).get(run.issue_id)!).push(run);
  }

  const requesterByIssue = new Map<string, string>();
  for (const issue of snapshot.issues) requesterByIssue.set(issue.id, issueRequester(issue));
  inheritRequesters(snapshot.issues, requesterByIssue);

  const standingFailures = new Set<string>();
  for (const [issueId, runs] of runsByIssue) {
    const category = issueById.get(issueId)!.status_category;
    if (category === "done" || category === "cancelled") continue;
    for (const run of runs) {
      if (runFlowState(run.status) !== "failed") continue;
      const failedAt = run.completed_at ?? run.created_at;
      if (!runs.some((other) => other.id !== run.id && other.created_at >= failedAt)) standingFailures.add(run.id);
    }
  }

  const stateByIssue = new Map<string, FlowState>();
  const outcomeByIssue = new Map<string, OutcomeKey>();
  for (const issue of snapshot.issues) {
    if (issue.status_category === "cancelled") continue;
    const runs = runsByIssue.get(issue.id) ?? [];
    if (issue.status_category === "done") {
      stateByIssue.set(issue.id, "done");
      outcomeByIssue.set(issue.id, "done");
      continue;
    }
    // Work the agents own: something ran on it in the window, or it is
    // assigned to an agent or a squad. An issue that is here only as part of
    // a tree, in a person's hands, is neither waiting on the agents nor
    // theirs to be blamed for.
    const agentsOwn = runs.length > 0 || issue.assignee_type === "agent" || issue.assignee_type === "squad";
    // An issue that only waits for review has left the agents' hands, unless
    // a run is still going.
    if (issue.status_category === "in_review" && !runs.some(isInFlight)) {
      stateByIssue.set(issue.id, "done");
      if (agentsOwn) outcomeByIssue.set(issue.id, "review");
      continue;
    }
    const states = runs.map((run) => runFlowState(run.status));
    const state: FlowState = states.includes("running")
      ? "running"
      : states.includes("queued")
        ? "queued"
        : agentsOwn && (runs.some((run) => standingFailures.has(run.id)) || issue.status_category === "blocked")
          ? "failed"
          : issue.blocked_count > 0
            ? "queued"
            : "idle";
    stateByIssue.set(issue.id, state);
    if (state === "failed") outcomeByIssue.set(issue.id, "attention");
  }

  const issueDurationsById = new Map<string, IssueDurationSegments>();
  for (const [issueId, bands] of Object.entries(snapshot.issue_durations ?? {})) {
    issueDurationsById.set(issueId, {
      agentMs: bands.agent_ms,
      humanMs: bands.human_ms,
      runtimeMs: bands.runtime_ms,
      queueMs: bands.queue_ms,
    });
  }

  const issueStagesById = new Map<string, IssueStageEntry[]>();
  for (const [issueId, stages] of Object.entries(snapshot.issue_stages ?? {})) {
    issueStagesById.set(
      issueId,
      stages.map((stage) => ({
        statusKey: stage.status_key,
        enteredAt: stage.entered_at,
        leftAt: stage.left_at,
        durationMs: stage.duration_ms,
        agentMs: stage.agent_ms,
        humanMs: stage.human_ms,
        runtimeMs: stage.runtime_ms,
        queueMs: stage.queue_ms,
        visits: stage.visits,
        inProgress: stage.in_progress,
        spans: (stage.spans ?? []).map((span) => ({
          startedAt: span.started_at,
          endedAt: span.ended_at,
          durationMs: span.duration_ms,
          inProgress: span.in_progress,
        })),
      })),
    );
  }

  return {
    snapshot,
    issueById,
    runById,
    runsByIssue,
    requesterByIssue,
    stateByIssue,
    outcomeByIssue,
    standingFailures,
    issueDurationsById,
    issueStagesById,
  };
}

/** The squad a run was for. */
const squadOf = (run: CollaborationRun) => run.squad_id ?? NO_SQUAD;

/**
 * The squad an upstream run was for. The upstream itself says, when it is in
 * the snapshot; when it is older, the source carries its squad. Only an older
 * server that names neither leaves the downstream run's squad to stand in.
 */
function sourceSquad(index: CollaborationIndex, run: CollaborationRun, source: CollaborationRun["sources"][number]): string {
  const upstream = index.runById.get(source.task_id);
  if (upstream) return squadOf(upstream);
  if (source.squad_id !== undefined) return source.squad_id ?? NO_SQUAD;
  return squadOf(run);
}

/**
 * The hand-offs behind a run, one per worker that handed it over, where
 * `laneOf` says which worker a squad's agent is drawn as, or null for an
 * agent the picture has no worker for. A run can name the same upstream more
 * than once (every comment folded into it while it waited names its own), and
 * that is still one hand-off. An automatic retry or a person's rerun repeats
 * the run before it, not the hand-off: when that run is on hand it has
 * already been counted, so `counted` is false.
 */
function handoffsOf(
  index: CollaborationIndex,
  run: CollaborationRun,
  laneOf: (squadId: string, agentId: string) => string | null,
): { lanes: string[]; counted: boolean } {
  const lanes: string[] = [];
  for (const source of run.sources) {
    if (source.agent_id === run.agent_id) continue;
    const lane = laneOf(sourceSquad(index, run, source), source.agent_id);
    if (lane !== null && !lanes.includes(lane)) lanes.push(lane);
  }
  const repeats = run.retry_of_task_id ?? run.rerun_of_task_id;
  return { lanes, counted: !(repeats && index.runById.has(repeats)) };
}

const agentLane = (squadId: string, agentId: string) => `${squadId}:${agentId}`;

/** How many times work changed hands to get this run going. */
function handoffCount(index: CollaborationIndex, run: CollaborationRun): number {
  const { lanes, counted } = handoffsOf(index, run, agentLane);
  return counted ? lanes.length : 0;
}

/** The issues that need someone: the ones the attention outcome stands for. */
export function attentionIssues(index: CollaborationIndex): CollaborationIssue[] {
  const issues: CollaborationIssue[] = [];
  for (const [id, outcome] of index.outcomeByIssue) if (outcome === "attention") issues.push(index.issueById.get(id)!);
  return issues;
}

/** The numbers every board shows above its picture. */
export interface BoardSummary {
  running: number;
  queued: number;
  /** Open issues whose latest run failed, or that are blocked: `attentionIssues`. */
  attention: number;
  /** Times work passed from one agent to another. */
  handoffs: number;
  /** Agents with a run on an issue in the window. */
  agents: number;
  /** Runs that belong to no issue, which no board draws. */
  unattached: number;
  unattachedInFlight: number;
  unattachedFailed: number;
}

export function summarizeCollaboration(index: CollaborationIndex): BoardSummary {
  let running = 0;
  let queued = 0;
  let handoffs = 0;
  const agents = new Set<string>();
  for (const run of index.snapshot.runs) {
    const state = runFlowState(run.status);
    if (state === "running") running += 1;
    else if (state === "queued") queued += 1;
    agents.add(run.agent_id);
    handoffs += handoffCount(index, run);
  }
  const sum = (pick: (row: Collaboration["unattached"][number]) => number) =>
    index.snapshot.unattached.reduce((total, row) => total + pick(row), 0);
  return {
    running,
    queued,
    attention: attentionIssues(index).length,
    handoffs,
    agents: agents.size,
    unattached: sum((row) => row.runs),
    unattachedInFlight: sum((row) => row.in_flight),
    unattachedFailed: sum((row) => row.failed),
  };
}

// ---------------------------------------------------------------------------
// The flow pictures: where work came from, who did it, where it ended up.

export type FlowColumnKey = "requesters" | "issues" | "agents" | "squads" | "leader" | "members" | "outcomes";

interface FlowNodeBase {
  /** Unique across kinds, e.g. `agent:<squad>:<uuid>`. */
  id: string;
  /** Which of the model's `columns` the node stands in. */
  column: number;
  /** The squad a worker is drawn under on the agents board; null elsewhere. */
  group: string | null;
  state: FlowState;
}

export interface FlowRequesterNode extends FlowNodeBase {
  kind: "requester";
  /** A member id, or `NO_REQUESTER`. */
  requester: string;
  /** Every issue of theirs a run touched in the window, handed on or not. */
  issues: CollaborationIssue[];
}

/** An open issue in a squad's intake. */
export interface FlowIssueNode extends FlowNodeBase {
  kind: "issue";
  issue: CollaborationIssue;
  /** Newest first. */
  runs: CollaborationRun[];
  /** Held back by a blocker that is not finished. */
  waiting: boolean;
  /** Who asked for it: a member id, or `NO_REQUESTER`. */
  requester: string;
}

/**
 * Stands in for the issues the viewer may not see. Their runs keep their
 * place in the chain; what they are about is not known here.
 */
export interface FlowRestrictedNode extends FlowNodeBase {
  kind: "restricted";
  /** Newest first. */
  runs: CollaborationRun[];
}

/** Stands in for the intake issues past the cap. */
export interface FlowOverflowNode extends FlowNodeBase {
  kind: "overflow";
  hidden: number;
}

/** An agent as it worked for one squad, or outside any. */
export interface FlowAgentNode extends FlowNodeBase {
  kind: "agent";
  agentId: string;
  /** A squad id, or `NO_SQUAD`. */
  squadId: string;
  /** The squad's leader; where the squad is not known, an agent that ran as one. */
  leader: boolean;
  /** Newest first. Empty for an agent that is here only as an upstream, or only as a squad's member. */
  runs: CollaborationRun[];
  /** The newest running run, else the newest queued one. */
  current: CollaborationRun | null;
  running: number;
  queued: number;
  /**
   * What the squad's roster says of the agent, on that squad's own graph;
   * null for a guest, and on the workspace boards, which know an agent only
   * by its runs.
   */
  roster: Pick<FlowRosterMember, "role" | "presence"> | null;
  /**
   * On a squad's own graph: ran for the squad without being on its roster,
   * as an agent that has left it or one a member handed work to.
   */
  guest: boolean;
}

/** A person on a squad's roster. People have no runs. */
export interface FlowMemberNode extends FlowNodeBase {
  kind: "member";
  memberId: string;
  role: string;
}

/** A squad, or `NO_SQUAD` for the work agents did outside any. */
export interface FlowSquadNode extends FlowNodeBase {
  kind: "squad";
  squadId: string;
  /** Newest first. */
  runs: CollaborationRun[];
  agents: string[];
  running: number;
  queued: number;
  failedRuns: number;
  /** Issues its runs touched that are still in the agents' hands. */
  open: number;
  /**
   * Of the issues its runs touched, the ones that need someone. A count, not
   * a verdict: the node reads as failed only for the ones whose outcome is
   * drawn from a run of its own.
   */
  attention: number;
  /** Hand-offs between two of its own agents, which the squads board does not draw. */
  internalHandoffs: number;
}

export interface FlowOutcomeNode extends FlowNodeBase {
  kind: "outcome";
  outcome: OutcomeKey;
  issues: CollaborationIssue[];
}

export type FlowNode =
  | FlowRequesterNode
  | FlowIssueNode
  | FlowRestrictedNode
  | FlowOverflowNode
  | FlowAgentNode
  | FlowMemberNode
  | FlowSquadNode
  | FlowOutcomeNode;

export type FlowEdgeKind =
  /** An issue reached a worker without another worker in between. */
  | "assign"
  /** One worker's run caused another's. */
  | "handoff"
  /** Where the work a worker last touched ended up. */
  | "outcome"
  /** An issue waits for another. Runs from the blocker to the one waiting. */
  | "blocker";

export interface FlowEdge {
  id: string;
  from: string;
  to: string;
  kind: FlowEdgeKind;
  /**
   * How the work on the edge is going now: a run in flight shows whatever
   * finished after it, else per issue the newest run that travelled it. A
   * failure a later run made good reads as done.
   */
  state: Exclude<FlowState, "idle">;
  /**
   * The issues whose work travels along the edge; a blocker edge names both
   * ends. Work the viewer may not see travels as `RESTRICTED_ISSUE_ID`.
   */
  issues: string[];
  /** Hand-offs behind the edge. */
  handoffs: number;
}

export type FlowBoardKind = "agents" | "squads";

export interface FlowModel {
  /** What each column holds, left to right. */
  columns: FlowColumnKey[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** The squads the worker column is grouped under, in order; empty where it is not grouped. */
  groups: string[];
}

export const requesterNodeId = (requester: string) => `requester:${requester}`;
export const issueNodeId = (issueId: string) => `issue:${issueId}`;
export const agentNodeId = (squadId: string, agentId: string) => `agent:${squadId}:${agentId}`;
export const memberNodeId = (memberId: string) => `member:${memberId}`;
export const squadNodeId = (squadId: string) => `squad:${squadId}`;
export const outcomeNodeId = (key: OutcomeKey) => `outcome:${key}`;
export const RESTRICTED_NODE_ID = "restricted:issues";
export const OVERFLOW_NODE_ID = "overflow:issues";
/** What a restricted run's issue is called on an edge; no real issue has it. */
export const RESTRICTED_ISSUE_ID = "restricted";

const OUTCOME_KEYS = ["review", "done", "attention"] as const;
const OUTCOME_STATE: Record<OutcomeKey, FlowEdge["state"]> = { review: "queued", done: "done", attention: "failed" };

const worstState = (states: FlowState[]): FlowState =>
  states.reduce<FlowState>((worst, state) => (STATE_RANK[state] < STATE_RANK[worst] ? state : worst), "done");

/**
 * How a run reads on the picture. A failed run reads as failed only while
 * nothing has made it good; after that it is history.
 */
function settledState(index: CollaborationIndex, run: CollaborationRun): Exclude<FlowState, "idle"> {
  const state = runFlowState(run.status);
  if (state !== "failed" || run.restricted) return state;
  return index.standingFailures.has(run.id) ? "failed" : "done";
}

/** How a worker reads from its runs, newest first. */
function workerStats(index: CollaborationIndex, runs: CollaborationRun[]) {
  const running = runs.filter((run) => runFlowState(run.status) === "running");
  const queued = runs.filter((run) => runFlowState(run.status) === "queued");
  const state: FlowState = running.length
    ? "running"
    : queued.length
      ? "queued"
      : runs[0] && settledState(index, runs[0]) === "failed"
        ? "failed"
        : "idle";
  return { running, queued, state };
}

/**
 * Whether an outcome reports an issue. Review and attention are the agents'
 * open business whether or not a run touched them in the window; done is
 * reported only for work that ran.
 */
const reportsOutcome = (index: CollaborationIndex, issueId: string, key: OutcomeKey) =>
  key !== "done" || index.runsByIssue.has(issueId);

/**
 * The run an issue's outcome is drawn from: the newest one, except that an
 * issue that needs someone points back at the failure still standing, which
 * need not be the last run created when several agents ran it side by side.
 */
function outcomeRun(index: CollaborationIndex, issueId: string, key: OutcomeKey): CollaborationRun | undefined {
  const runs = index.runsByIssue.get(issueId) ?? [];
  return (key === "attention" ? runs.find((run) => index.standingFailures.has(run.id)) : undefined) ?? runs[0];
}

/**
 * Gathers a picture's edges. Several issues between the same two nodes share
 * one edge.
 */
function edgeBook(index: CollaborationIndex) {
  // An edge work travels remembers every run still going on it and, per
  // issue, the newest finished run that travelled it; its state is read from
  // those once every run has been seen.
  const edges = new Map<string, FlowEdge & { live: FlowState[]; newest: Map<string, CollaborationRun>; fixed: boolean }>();
  const open = (from: string, to: string, kind: FlowEdgeKind, issues: string[]) => {
    const id = `${from}>${to}`;
    const edge =
      edges.get(id) ??
      edges
        .set(id, { id, from, to, kind, state: "done", issues: [], handoffs: 0, live: [], newest: new Map(), fixed: false })
        .get(id)!;
    for (const issue of issues) if (!edge.issues.includes(issue)) edge.issues.push(issue);
    return edge;
  };
  return {
    /** `run` carried `issue` from one node to the other. */
    travel(from: string, to: string, kind: FlowEdgeKind, issue: string, run: CollaborationRun, handoffs = 0) {
      const edge = open(from, to, kind, [issue]);
      edge.handoffs += handoffs;
      // A run still going always shows, however many newer ones finished.
      if (isInFlight(run)) {
        edge.live.push(runFlowState(run.status));
        return;
      }
      const seen = edge.newest.get(issue);
      if (!seen || newestFirst(run, seen) < 0) edge.newest.set(issue, run);
    },
    /** A standing fact that no single run carries: where work ended up, what waits for what. */
    fix(from: string, to: string, kind: FlowEdgeKind, state: FlowEdge["state"], ...issues: string[]) {
      const edge = open(from, to, kind, issues);
      edge.state = state;
      edge.fixed = true;
    },
    edges(): FlowEdge[] {
      return [...edges.values()].map(({ live, newest, fixed, ...edge }) => {
        if (fixed) return edge;
        const worst = worstState([...live, ...[...newest.values()].map((run) => settledState(index, run))]);
        return { ...edge, state: worst === "idle" ? "done" : worst };
      });
    },
  };
}

/**
 * The agents board and the squads board are the same picture at two grains:
 * requesters on the left, the workers in the middle, the outcomes on the
 * right. `kind` picks whether a worker is an agent in a squad or a whole
 * squad. A hand-off inside one squad is an edge on the agents board and
 * nothing on the squads board.
 */
export function buildFlowModel(
  index: CollaborationIndex,
  kind: FlowBoardKind,
  {
    nameOf = (_type, id) => id,
    leaderOf = () => null,
  }: {
    /** Names to order agents and squads by; ids order what has no name. */
    nameOf?: (type: "agent" | "squad", id: string) => string;
    /** A squad's leader, or null when the squad is not known. */
    leaderOf?: (squadId: string) => string | null;
  } = {},
): FlowModel {
  const { snapshot } = index;
  const workerOf = (squadId: string, agentId: string) =>
    kind === "agents" ? agentNodeId(squadId, agentId) : squadNodeId(squadId);

  // Every worker with a run, and every upstream a run names that is older
  // than the snapshot: the hand-off is real even when its source has left.
  const lanes = new Map<string, { squadId: string; agentId: string; runs: CollaborationRun[] }>();
  const lane = (squadId: string, agentId: string) => {
    const id = workerOf(squadId, agentId);
    return lanes.get(id) ?? lanes.set(id, { squadId, agentId, runs: [] }).get(id)!;
  };
  for (const run of [...snapshot.runs].sort(newestFirst)) {
    lane(squadOf(run), run.agent_id).runs.push(run);
    for (const source of run.sources) {
      if (source.agent_id !== run.agent_id) lane(sourceSquad(index, run, source), source.agent_id);
    }
  }

  const book = edgeBook(index);
  const requesterIssues = new Map<string, Set<string>>();
  const internalHandoffs = new Map<string, number>();
  for (const run of snapshot.runs) {
    const to = workerOf(squadOf(run), run.agent_id);
    const issue = run.restricted ? RESTRICTED_ISSUE_ID : run.issue_id;
    // A cancelled issue has no state: it is nobody's open business, and the
    // task board does not list it either.
    const requester =
      run.restricted || !index.stateByIssue.has(run.issue_id) ? undefined : index.requesterByIssue.get(run.issue_id);
    if (requester !== undefined) {
      (requesterIssues.get(requester) ?? requesterIssues.set(requester, new Set()).get(requester)!).add(run.issue_id);
    }
    const { lanes: upstreams, counted } = handoffsOf(index, run, workerOf);
    for (const from of upstreams) {
      if (from !== to) book.travel(from, to, "handoff", issue, run, counted ? 1 : 0);
    }
    // Hand-offs between two agents of one squad fold into its node here.
    if (kind === "squads" && counted) {
      const within = handoffsOf(index, run, agentLane).lanes.filter(
        (upstream) => upstream.startsWith(`${squadOf(run)}:`),
      ).length;
      if (within > 0) internalHandoffs.set(to, (internalHandoffs.get(to) ?? 0) + within);
    }
    // A run another agent handed over is not also the requester's.
    const handed = run.sources.some((source) => source.agent_id !== run.agent_id);
    if (!handed && requester !== undefined) book.travel(requesterNodeId(requester), to, "assign", issue, run);
  }

  // An issue is always on its outcome's node; a line to it needs a run to
  // start from.
  const outcomes: Record<OutcomeKey, CollaborationIssue[]> = { review: [], done: [], attention: [] };
  for (const [issueId, key] of index.outcomeByIssue) {
    if (!reportsOutcome(index, issueId, key)) continue;
    outcomes[key].push(index.issueById.get(issueId)!);
    const last = outcomeRun(index, issueId, key);
    if (last) book.fix(workerOf(squadOf(last), last.agent_id), outcomeNodeId(key), "outcome", OUTCOME_STATE[key], issueId);
  }

  const byName = (type: "agent" | "squad") => (a: string, b: string) => {
    const left = nameOf(type, a);
    const right = nameOf(type, b);
    return left < right ? -1 : left > right ? 1 : a < b ? -1 : a > b ? 1 : 0;
  };
  // Squads by name; the work outside any squad comes last.
  const squadIds = [...new Set([...lanes.values()].map((entry) => entry.squadId))].sort((a, b) =>
    a === NO_SQUAD ? 1 : b === NO_SQUAD ? -1 : byName("squad")(a, b),
  );

  const nodes: FlowNode[] = [];
  const requesters = [...requesterIssues].map(([requester, issues]): FlowRequesterNode => {
    const list = [...issues].map((id) => index.issueById.get(id)!);
    const worst = worstState(list.map((issue) => index.stateByIssue.get(issue.id) ?? "done"));
    return {
      id: requesterNodeId(requester),
      kind: "requester",
      column: 0,
      group: null,
      state: worst === "done" ? "idle" : worst,
      requester,
      issues: list,
    };
  });
  // Busiest first; automation after the people.
  requesters.sort(
    (a, b) =>
      Number(a.requester === NO_REQUESTER) - Number(b.requester === NO_REQUESTER) ||
      b.issues.length - a.issues.length ||
      (a.requester < b.requester ? -1 : 1),
  );
  nodes.push(...requesters);

  if (kind === "agents") {
    for (const squadId of squadIds) {
      const leaderId = leaderOf(squadId);
      const agents = [...lanes.values()]
        .filter((entry) => entry.squadId === squadId)
        .map((entry): FlowAgentNode => {
          const { running, queued, state } = workerStats(index, entry.runs);
          return {
            id: agentNodeId(squadId, entry.agentId),
            kind: "agent",
            column: 1,
            group: squadId,
            state,
            agentId: entry.agentId,
            squadId,
            leader: leaderId === null ? entry.runs.some((run) => run.is_leader_task) : leaderId === entry.agentId,
            runs: entry.runs,
            current: running[0] ?? queued[0] ?? null,
            running: running.length,
            queued: queued.length,
            roster: null,
            guest: false,
          };
        });
      // The leader first, then by name: a stable order, so a node does not
      // jump when its run starts or ends.
      agents.sort((a, b) => Number(b.leader) - Number(a.leader) || byName("agent")(a.agentId, b.agentId));
      nodes.push(...agents);
    }
  } else {
    for (const squadId of squadIds) {
      const entry = lanes.get(squadNodeId(squadId))!;
      const { running, queued, state } = workerStats(index, entry.runs);
      const touched = new Set(entry.runs.filter((run) => !run.restricted).map((run) => run.issue_id));
      let open = 0;
      let attention = 0;
      // Trouble is this squad's when the run the outcome is drawn from was its own.
      let mine = 0;
      for (const issueId of touched) {
        const outcome = index.outcomeByIssue.get(issueId);
        if (outcome === "attention") {
          attention += 1;
          const last = outcomeRun(index, issueId, "attention");
          if (last && squadOf(last) === squadId) mine += 1;
        }
        if (index.stateByIssue.has(issueId) && outcome !== "done" && outcome !== "review") open += 1;
      }
      nodes.push({
        id: squadNodeId(squadId),
        kind: "squad",
        column: 1,
        group: null,
        state: state === "idle" && mine > 0 ? "failed" : state,
        squadId,
        runs: entry.runs,
        agents: [...new Set(entry.runs.map((run) => run.agent_id))].sort(byName("agent")),
        running: running.length,
        queued: queued.length,
        failedRuns: entry.runs.filter((run) => runFlowState(run.status) === "failed").length,
        open,
        attention,
        internalHandoffs: internalHandoffs.get(squadNodeId(squadId)) ?? 0,
      });
    }
  }

  nodes.push(...outcomeNodes(outcomes, 2));

  return {
    columns: ["requesters", kind, "outcomes"],
    nodes,
    edges: book.edges(),
    groups: kind === "agents" ? squadIds : [],
  };
}

const outcomeNodes = (outcomes: Record<OutcomeKey, CollaborationIssue[]>, column: number) =>
  OUTCOME_KEYS.map(
    (key): FlowOutcomeNode => ({
      id: outcomeNodeId(key),
      kind: "outcome",
      column,
      group: null,
      state: outcomes[key].length === 0 ? "idle" : OUTCOME_STATE[key],
      outcome: key,
      issues: outcomes[key],
    }),
  );

// ---------------------------------------------------------------------------
// One squad's run graph: its intake, its leader, its members, the outcomes.

/** A squad member as the squad page knows it. */
export interface FlowRosterMember {
  type: "agent" | "member";
  id: string;
  role: string;
  /** The members-status bucket (working, idle, offline, ...); null for people. */
  presence: string | null;
}

/** One entry of the requester filter. */
export interface FlowRequesterCount {
  /** A member id, or `NO_REQUESTER`. */
  id: string;
  /** Open issues of theirs, drawn or folded away. */
  issues: number;
}

export interface SquadFlowModel extends FlowModel {
  /** Runs in flight across the squad. */
  running: number;
  /** Who the open issues were asked for by, busiest first. */
  requesters: FlowRequesterCount[];
}

/**
 * A squad's own picture of a snapshot scoped to it: the open issues that are
 * its business on the left, then the leader, the members the work was handed
 * to, and the outcomes. The roster is drawn as given, idle agents and people
 * included, so the squad is on the picture before anything runs. Every run in
 * the snapshot was for the squad, so an agent that is not on the roster still
 * has a node: no run is left without one.
 */
export function buildSquadFlowModel(
  index: CollaborationIndex,
  {
    squadId,
    leaderId,
    members,
    maxIssues,
    requester = null,
  }: {
    squadId: string;
    leaderId: string;
    members: FlowRosterMember[];
    /** Intake issues drawn before the rest fold into one "more" node. */
    maxIssues: number;
    /** When folding, this requester's issues are the last to go. */
    requester?: string | null;
  },
): SquadFlowModel {
  const { snapshot } = index;
  // The leader always has a node, on the roster or not.
  const roster = members.some((member) => member.type === "agent" && member.id === leaderId)
    ? members
    : [{ type: "agent" as const, id: leaderId, role: "", presence: null }, ...members];
  const listed = new Set(roster.filter((member) => member.type === "agent").map((member) => member.id));
  // By id, so a guest keeps its place as its runs come and go.
  const guests = [...new Set(snapshot.runs.map((run) => run.agent_id))].filter((id) => !listed.has(id)).sort();
  const squadAgents = new Set([...listed, ...guests]);
  const worker = (agentId: string) => agentNodeId(squadId, agentId);

  // The squad's business is what a run in the snapshot touched and what is
  // assigned to it. The snapshot holds whole trees, so the rest of an issue's
  // tree is there too, and is not drawn.
  const outcomes: Record<OutcomeKey, CollaborationIssue[]> = { review: [], done: [], attention: [] };
  const intake: FlowIssueNode[] = [];
  for (const issue of snapshot.issues) {
    const state = index.stateByIssue.get(issue.id);
    if (state === undefined) continue;
    const runs = index.runsByIssue.get(issue.id) ?? [];
    if (runs.length === 0 && !(issue.assignee_type === "squad" && issue.assignee_id === squadId)) continue;
    const outcome = index.outcomeByIssue.get(issue.id);
    if (outcome && reportsOutcome(index, issue.id, outcome)) outcomes[outcome].push(issue);
    // Finished or handed to a reviewer, the issue has left the squad's hands;
    // one that needs someone is still in them.
    if (outcome === "done" || outcome === "review") continue;
    intake.push({
      id: issueNodeId(issue.id),
      kind: "issue",
      column: 0,
      group: null,
      state,
      issue,
      runs,
      waiting: issue.blocked_count > 0,
      requester: index.requesterByIssue.get(issue.id) ?? NO_REQUESTER,
    });
  }
  intake.sort(
    (a, b) =>
      STATE_RANK[a.state] - STATE_RANK[b.state] ||
      (a.issue.updated_at < b.issue.updated_at ? 1 : a.issue.updated_at > b.issue.updated_at ? -1 : 0),
  );
  // Folding keeps the liveliest issues, and the picked requester's ahead of
  // anyone else's; what stays is drawn in the usual order either way.
  let shown = intake;
  if (intake.length > maxIssues) {
    const kept = new Set(
      [...intake]
        .sort((a, b) => Number(b.requester === requester) - Number(a.requester === requester))
        .slice(0, maxIssues - 1),
    );
    shown = intake.filter((node) => kept.has(node));
  }
  const shownIssues = new Set(shown.map((node) => node.issue.id));

  const newestRuns = [...snapshot.runs].sort(newestFirst);
  const restrictedRuns = newestRuns.filter((run) => run.restricted);
  if (restrictedRuns.length > 0) shownIssues.add(RESTRICTED_ISSUE_ID);

  const openByRequester = new Map<string, number>();
  for (const node of intake) openByRequester.set(node.requester, (openByRequester.get(node.requester) ?? 0) + 1);
  const requesters = [...openByRequester]
    .map(([id, issues]) => ({ id, issues }))
    .sort((a, b) => b.issues - a.issues || (a.id < b.id ? -1 : 1));

  const book = edgeBook(index);
  for (const run of snapshot.runs) {
    const to = worker(run.agent_id);
    const issue = run.restricted ? RESTRICTED_ISSUE_ID : run.issue_id;
    // Only agents on the picture hand over here; work caused by a run of
    // anyone else reaches the squad from its issue.
    const { lanes: upstreams, counted } = handoffsOf(index, run, (_squad, agentId) =>
      squadAgents.has(agentId) ? worker(agentId) : null,
    );
    for (const from of upstreams) book.travel(from, to, "handoff", issue, run, counted ? 1 : 0);
    // An issue folded away has no node to start from.
    if (upstreams.length === 0 && shownIssues.has(issue)) {
      book.travel(run.restricted ? RESTRICTED_NODE_ID : issueNodeId(issue), to, "assign", issue, run);
    }
  }
  for (const node of shown) {
    for (const blocker of node.issue.blocked_by) {
      if (shownIssues.has(blocker)) book.fix(issueNodeId(blocker), node.id, "blocker", "queued", blocker, node.issue.id);
    }
  }
  for (const key of OUTCOME_KEYS) {
    for (const issue of outcomes[key]) {
      const last = outcomeRun(index, issue.id, key);
      if (last) book.fix(worker(last.agent_id), outcomeNodeId(key), "outcome", OUTCOME_STATE[key], issue.id);
    }
  }

  const nodes: FlowNode[] = [...shown];
  if (restrictedRuns.length > 0) {
    const states = restrictedRuns.map((run) => runFlowState(run.status));
    nodes.push({
      id: RESTRICTED_NODE_ID,
      kind: "restricted",
      column: 0,
      group: null,
      state: states.includes("running") ? "running" : states.includes("queued") ? "queued" : states[0] === "failed" ? "failed" : "done",
      runs: restrictedRuns,
    });
  }
  if (shown.length < intake.length) {
    nodes.push({
      id: OVERFLOW_NODE_ID,
      kind: "overflow",
      column: 0,
      group: null,
      state: "idle",
      hidden: intake.length - shown.length,
    });
  }
  const agentNode = (agentId: string, listing: FlowAgentNode["roster"]): FlowAgentNode => {
    const runs = newestRuns.filter((run) => run.agent_id === agentId);
    const { running, queued, state } = workerStats(index, runs);
    const leader = agentId === leaderId;
    return {
      id: worker(agentId),
      kind: "agent",
      column: leader ? 1 : 2,
      group: null,
      state,
      agentId,
      squadId,
      leader,
      runs,
      current: running[0] ?? queued[0] ?? null,
      running: running.length,
      queued: queued.length,
      roster: listing,
      guest: listing === null,
    };
  };
  const actors = roster.map((member): FlowAgentNode | FlowMemberNode =>
    member.type === "member"
      ? { id: memberNodeId(member.id), kind: "member", column: 2, group: null, state: "idle", memberId: member.id, role: member.role }
      : agentNode(member.id, { role: member.role, presence: member.presence }),
  );
  // Leader first, then the roster in its own order, then the guests.
  nodes.push(
    ...actors.filter((actor) => actor.column === 1),
    ...actors.filter((actor) => actor.column !== 1),
    ...guests.map((agentId) => agentNode(agentId, null)),
  );
  nodes.push(...outcomeNodes(outcomes, 3));

  return {
    columns: ["issues", "leader", "members", "outcomes"],
    nodes,
    edges: book.edges(),
    groups: [],
    running: snapshot.runs.filter((run) => runFlowState(run.status) === "running").length,
    requesters,
  };
}

/**
 * What stays lit under a pick and a requester filter; the rest dims. A worker
 * lights the edges that touch it and the nodes at their other ends. An issue
 * lights every edge its work travelled, as do the restricted node for the
 * work behind it, a requester for their issues and an outcome for the issues
 * behind it: the whole path from where the work came from to where it ended
 * up, not one hop of it. The filter keeps only edges carrying that
 * requester's issues. With neither, everything is lit.
 */
export function flowLit(
  model: FlowModel,
  index: CollaborationIndex,
  picked: string | null,
  requester: string | null = null,
): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  const node = picked ? model.nodes.find((candidate) => candidate.id === picked) : undefined;
  if (!node && !requester) {
    for (const candidate of model.nodes) nodes.add(candidate.id);
    for (const edge of model.edges) edges.add(edge.id);
    return { nodes, edges };
  }
  // A cancelled issue has no state and is nobody's open business: the lines
  // it travelled are not lit for whoever asked for it.
  const askedBy = (asker: string) => (issue: string) =>
    index.stateByIssue.has(issue) && index.requesterByIssue.get(issue) === asker;
  // The issues whose whole path the pick lights; null for a pick that lights
  // only what touches it.
  let path: ((issue: string) => boolean) | null = null;
  if (node?.kind === "requester") path = askedBy(node.requester);
  else if (node?.kind === "issue") path = (issue) => issue === node.issue.id;
  else if (node?.kind === "restricted") path = (issue) => issue === RESTRICTED_ISSUE_ID;
  else if (node?.kind === "outcome") {
    const behind = new Set(node.issues.map((issue) => issue.id));
    path = (issue) => behind.has(issue);
  }
  const filter = requester ? askedBy(requester) : null;

  if (node) nodes.add(node.id);
  for (const edge of model.edges) {
    if (filter && !edge.issues.some(filter)) continue;
    if (node && !(path ? edge.issues.some(path) : edge.from === node.id || edge.to === node.id)) continue;
    edges.add(edge.id);
    nodes.add(edge.from);
    nodes.add(edge.to);
  }
  // Under the filter alone, an issue nobody has picked up yet is still theirs.
  if (!node) {
    for (const candidate of model.nodes) {
      if (candidate.kind === "issue" && candidate.requester === requester) nodes.add(candidate.id);
    }
  }
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// The task board: each top-level issue and what it took to move it.

/** What a row most needs from the person reading the board, most pressing first. */
export type TaskStanding = "attention" | "review" | "running" | "queued" | "idle" | "backlog" | "done";

export interface TaskRow {
  /** The id of the row's top issue. */
  id: string;
  /** The top of the tree as the viewer sees it. */
  issue: CollaborationIssue;
  /** Every issue of the tree in the snapshot, the top one included. */
  issues: CollaborationIssue[];
  /** Issues under the top one, cancelled ones left out. */
  subIssues: number;
  subIssuesDone: number;
  /** Oldest first. */
  runs: CollaborationRun[];
  /** In order of first appearance. */
  agents: string[];
  handoffs: number;
  failedRuns: number;
  running: number;
  queued: number;
  /** Issues of the tree that need someone. */
  attention: number;
  /** Issues of the tree that wait for a person's review. */
  review: number;
  standing: TaskStanding;
  /** Time the agents spent running, queueing left out; a run still going counts up to the snapshot. */
  runMs: number;
  requester: string;
  /** When something last happened: the newest run's end or start, else the issue's update. */
  lastActivity: string;
}

const STANDING_RANK: Record<TaskStanding, number> = {
  attention: 0,
  review: 1,
  running: 2,
  queued: 3,
  idle: 4,
  backlog: 5,
  done: 6,
};

const runEnd = (run: CollaborationRun) => run.completed_at ?? run.started_at ?? run.created_at;

const time = (iso: string) => new Date(iso).getTime();

/** How long a run has actually run: from its start to its end, or to `now` while it is going. */
function runMillis(run: CollaborationRun, now: string): number {
  if (!run.started_at) return 0;
  const end = run.completed_at ?? (isInFlight(run) ? now : run.started_at);
  const span = time(end) - time(run.started_at);
  return Number.isFinite(span) && span > 0 ? span : 0;
}

export function buildTaskRows(index: CollaborationIndex): TaskRow[] {
  const now = index.snapshot.generated_at;
  // A tree is grouped under its topmost issue that is on hand, found by
  // walking up for as long as the parent is in the snapshot. That is the
  // server's root_issue_id whenever the root made it under the row cap.
  const topOf = (issue: CollaborationIssue) => {
    let top = issue;
    for (let hops = 0; hops < 20; hops += 1) {
      const parent = top.parent_issue_id ? index.issueById.get(top.parent_issue_id) : undefined;
      if (!parent) break;
      top = parent;
    }
    return top;
  };
  const groups = new Map<string, CollaborationIssue[]>();
  for (const issue of index.snapshot.issues) {
    const key = topOf(issue).id;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(issue);
  }

  const rows: TaskRow[] = [];
  for (const [id, issues] of groups) {
    const top = index.issueById.get(id)!;
    const live = issues.filter((issue) => issue.status_category !== "cancelled");
    const runs = live.flatMap((issue) => index.runsByIssue.get(issue.id) ?? []).sort((a, b) => -newestFirst(a, b));
    const attention = live.filter((issue) => index.outcomeByIssue.get(issue.id) === "attention").length;
    const review = live.filter((issue) => index.outcomeByIssue.get(issue.id) === "review").length;
    // A cancelled or finished issue is a row only while something under it
    // still runs, ran in the window, or waits on someone.
    const closed = top.status_category === "cancelled" || top.status_category === "done";
    if (closed && runs.length === 0 && attention === 0 && review === 0) continue;

    const subs = live.filter((issue) => issue.id !== top.id);
    const states = runs.map((run) => runFlowState(run.status));
    const running = states.filter((state) => state === "running").length;
    const queued = states.filter((state) => state === "queued").length;
    const standing: TaskStanding = attention
      ? "attention"
      : review
        ? "review"
        : running
          ? "running"
          : queued
            ? "queued"
            : top.status_category === "done"
              ? "done"
              : runs.length > 0
                ? "idle"
                : "backlog";
    const agents: string[] = [];
    for (const run of runs) if (!agents.includes(run.agent_id)) agents.push(run.agent_id);
    const newest = runs[runs.length - 1];
    rows.push({
      id,
      issue: top,
      issues,
      subIssues: subs.length,
      subIssuesDone: subs.filter((issue) => issue.status_category === "done").length,
      runs,
      agents,
      handoffs: runs.reduce((sum, run) => sum + handoffCount(index, run), 0),
      failedRuns: states.filter((entry) => entry === "failed").length,
      running,
      queued,
      attention,
      review,
      standing,
      runMs: runs.reduce((sum, run) => sum + runMillis(run, now), 0),
      requester: index.requesterByIssue.get(top.id) ?? NO_REQUESTER,
      lastActivity: newest ? runEnd(newest) : top.updated_at,
    });
  }
  // What waits on a person first, then what is moving, then what ran, then
  // the backlog no run touched in the window, then what is finished; newest first
  // within each, and by id so two rows never trade places for no reason.
  rows.sort(
    (a, b) =>
      STANDING_RANK[a.standing] - STANDING_RANK[b.standing] ||
      (a.lastActivity < b.lastActivity ? 1 : a.lastActivity > b.lastActivity ? -1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return rows;
}

export interface TimelineBar {
  run: CollaborationRun;
  /** The lane's index in `lanes`. */
  lane: number;
  /** Where the run was queued, as a fraction of the span. */
  queuedAt: number;
  /** Where it started running; equal to `end` for a run that never started. */
  start: number;
  /** Where it ended, or the span's end while it is going. */
  end: number;
  /** How long it has actually run, in milliseconds. */
  runMs: number;
  /** How long it waited before it started, in milliseconds. */
  waitMs: number;
  state: Exclude<FlowState, "idle">;
}

export interface TimelineLink {
  id: string;
  from: { x: number; lane: number };
  to: { x: number; lane: number };
  state: Exclude<FlowState, "idle">;
}

export interface TaskTimeline {
  /** Agents, in order of first appearance. */
  lanes: string[];
  bars: TimelineBar[];
  /** Hand-offs between runs of this task that are both on the timeline. */
  links: TimelineLink[];
  /** ISO times of the span's two ends. */
  from: string;
  to: string;
}

/**
 * One task's runs on a real time axis, one lane per agent. A run still going
 * ends at `now`. Time is not compressed: a gap is how long nothing ran. Each
 * run is a wait (queued until it started) and then the run itself, kept
 * apart so a run that waited three hours does not read as three hours of work.
 */
export function buildTaskTimeline(row: TaskRow, now: string): TaskTimeline | null {
  if (row.runs.length === 0) return null;
  const endOf = (run: CollaborationRun) => (isInFlight(run) ? now : (run.completed_at ?? run.started_at ?? run.created_at));
  const from = row.runs.reduce((min, run) => (time(run.created_at) < time(min) ? run.created_at : min), row.runs[0]!.created_at);
  const to = row.runs.reduce((max, run) => (time(endOf(run)) > time(max) ? endOf(run) : max), from);
  const span = Math.max(1, time(to) - time(from));
  const x = (iso: string) => {
    const at = (time(iso) - time(from)) / span;
    return Number.isFinite(at) ? Math.min(1, Math.max(0, at)) : 0;
  };

  const lanes = row.agents;
  const placed = new Map<string, TimelineBar>();
  const bars = row.runs.map((run): TimelineBar => {
    const queuedAt = x(run.created_at);
    const end = Math.max(queuedAt, x(endOf(run)));
    // A run that never started, still queued or ended in the queue, is all
    // wait: there is no work to draw a bar for.
    const started = run.started_at;
    const start = started ? Math.min(end, Math.max(queuedAt, x(started))) : end;
    const wait = time(started ?? endOf(run)) - time(run.created_at);
    const bar = {
      run,
      lane: lanes.indexOf(run.agent_id),
      queuedAt,
      start,
      end,
      runMs: runMillis(run, now),
      waitMs: Number.isFinite(wait) && wait > 0 ? wait : 0,
      state: runFlowState(run.status),
    };
    placed.set(run.id, bar);
    return bar;
  });

  const links: TimelineLink[] = [];
  for (const bar of bars) {
    const seen = new Set<string>();
    for (const source of bar.run.sources) {
      const upstream = placed.get(source.task_id);
      if (!upstream || upstream.run.agent_id === bar.run.agent_id || seen.has(upstream.run.id)) continue;
      seen.add(upstream.run.id);
      links.push({
        id: `${upstream.run.id}>${bar.run.id}`,
        from: { x: Math.min(upstream.end, bar.queuedAt), lane: upstream.lane },
        to: { x: bar.queuedAt, lane: bar.lane },
        state: bar.state,
      });
    }
  }
  return { lanes, bars, links, from, to };
}
