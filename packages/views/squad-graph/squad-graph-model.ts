// Turns a squad's graph snapshot into what the run graph draws: four fixed
// columns (intake, leader, members, outcomes) and the edges between them.
// Pure, so the picture can be tested without a browser.

import type { SquadGraph, SquadGraphIssue, SquadGraphRun } from "@multica/core/squads";

/**
 * How a node or an edge reads at a glance. `idle` is a node with nothing in
 * flight and nothing wrong; edges are never idle.
 */
export type SquadFlowState = "running" | "queued" | "failed" | "done" | "idle";

export type SquadOutcomeKey = "review" | "done" | "attention";

export interface SquadGraphMemberInput {
  type: "agent" | "member";
  id: string;
  name: string;
  role: string;
  /** The members-status bucket (working, idle, offline, ...); null for people. */
  presence: string | null;
}

interface NodeBase {
  /** Unique across kinds, e.g. `issue:<uuid>`. */
  id: string;
  /** 0 intake, 1 leader, 2 members, 3 outcomes. */
  column: 0 | 1 | 2 | 3;
  state: SquadFlowState;
}

export interface SquadIssueNode extends NodeBase {
  kind: "issue";
  issue: SquadGraphIssue;
  runs: SquadGraphRun[];
  /** Held back by a blocker that is not finished. */
  waiting: boolean;
  /** Who asked for it: a member id, or `NO_REQUESTER`. */
  requester: string;
}

export interface SquadActorNode extends NodeBase {
  kind: "actor";
  actor: SquadGraphMemberInput;
  leader: boolean;
  /** Newest first. Empty for people. */
  runs: SquadGraphRun[];
  /** The run the node describes: the newest running one, else the newest queued. */
  current: SquadGraphRun | null;
  running: number;
  queued: number;
}

export interface SquadOutcomeNode extends NodeBase {
  kind: "outcome";
  outcome: SquadOutcomeKey;
  issues: SquadGraphIssue[];
}

/**
 * Stands in for the issues the viewer may not see. Their runs keep their
 * place in the chain; what they are about is not known here.
 */
export interface SquadRestrictedNode extends NodeBase {
  kind: "restricted";
  /** Newest first. */
  runs: SquadGraphRun[];
}

/** Stands in for the intake issues past the cap. */
export interface SquadOverflowNode extends NodeBase {
  kind: "overflow";
  hidden: number;
}

export type SquadGraphNode =
  | SquadIssueNode
  | SquadRestrictedNode
  | SquadActorNode
  | SquadOutcomeNode
  | SquadOverflowNode;

export type SquadEdgeKind =
  /** An issue reached an agent without another squad agent in between. */
  | "assign"
  /** One squad agent's run caused another's. */
  | "handoff"
  /** Where the work an agent last touched ended up. */
  | "outcome"
  /** An issue waits for another. Runs from the blocker to the one waiting. */
  | "blocker";

export interface SquadGraphEdge {
  id: string;
  from: string;
  to: string;
  kind: SquadEdgeKind;
  state: Exclude<SquadFlowState, "idle">;
  /**
   * The issues whose work travels along the edge; a blocker edge names both
   * ends. Several issues between the same two nodes share one edge. Work the
   * viewer may not see travels as `RESTRICTED_ISSUE_ID`.
   */
  issues: string[];
}

/** One entry of the requester filter. */
export interface SquadGraphRequester {
  /** A member id, or `NO_REQUESTER`. */
  id: string;
  /** Open issues of theirs, drawn or folded away. */
  issues: number;
}

export interface SquadGraphModel {
  nodes: SquadGraphNode[];
  edges: SquadGraphEdge[];
  /** Runs in flight across the squad. */
  running: number;
  /** Who the open issues were asked for by, busiest first. */
  requesters: SquadGraphRequester[];
  /** Requester of every issue on the graph, closed ones included. */
  requesterByIssue: Map<string, string>;
  /** Every issue in the snapshot, for naming the one a run belongs to. */
  issueById: Map<string, SquadGraphIssue>;
}

/** The requester of work nobody asked for in person, such as an autopilot's. */
export const NO_REQUESTER = "none";

const RUNNING = new Set(["running", "dispatched"]);
const QUEUED = new Set(["queued", "deferred", "waiting_local_directory"]);

/** A run status the client has never heard of reads as finished: neutral. */
export function runFlowState(status: string): Exclude<SquadFlowState, "idle"> {
  if (RUNNING.has(status)) return "running";
  if (QUEUED.has(status)) return "queued";
  if (status === "failed") return "failed";
  return "done";
}

const STATE_RANK: Record<SquadFlowState, number> = { running: 0, queued: 1, failed: 2, idle: 3, done: 4 };

export const issueNodeId = (id: string) => `issue:${id}`;
export const actorNodeId = (type: "agent" | "member", id: string) => `${type}:${id}`;
export const outcomeNodeId = (key: SquadOutcomeKey) => `outcome:${key}`;
export const OVERFLOW_NODE_ID = "overflow:issues";
export const RESTRICTED_NODE_ID = "restricted:issues";
/** What a restricted run's issue is called on an edge; no real issue has it. */
export const RESTRICTED_ISSUE_ID = "restricted";

/** The issue a run counts under: its own, or the shared restricted one. */
export const runIssueId = (run: SquadGraphRun) => (run.restricted ? RESTRICTED_ISSUE_ID : run.issue_id);

const newestFirst = (a: SquadGraphRun, b: SquadGraphRun) =>
  a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0;

/**
 * Who asked for the issue: the person accountable for the run its chain
 * starts at, the earliest run no other run caused. Later runs are not asked,
 * because a queued run that absorbs a comment takes the commenter's name.
 * When that root is older than the snapshot or names nobody, the member who
 * created the issue stands in.
 */
function issueRequester(issue: SquadGraphIssue, newestFirstRuns: SquadGraphRun[]): string {
  for (let index = newestFirstRuns.length - 1; index >= 0; index -= 1) {
    const run = newestFirstRuns[index]!;
    if (run.sources.length > 0) continue;
    const person = run.accountable_user_id ?? run.originator_user_id;
    if (person) return person;
    break;
  }
  return issue.creator_type === "member" && issue.creator_id ? issue.creator_id : NO_REQUESTER;
}

export function buildSquadGraphModel({
  graph,
  leaderId,
  members,
  maxIssues,
  requester = null,
}: {
  graph: SquadGraph;
  leaderId: string;
  members: SquadGraphMemberInput[];
  /** Intake issues drawn before the rest fold into one "more" node. */
  maxIssues: number;
  /** When folding, this requester's issues are the last to go. */
  requester?: string | null;
}): SquadGraphModel {
  const runsByIssue = new Map<string, SquadGraphRun[]>();
  const runsByAgent = new Map<string, SquadGraphRun[]>();
  for (const run of [...graph.runs].sort(newestFirst)) {
    const issue = runIssueId(run);
    (runsByIssue.get(issue) ?? runsByIssue.set(issue, []).get(issue)!).push(run);
    (runsByAgent.get(run.agent_id) ?? runsByAgent.set(run.agent_id, []).get(run.agent_id)!).push(run);
  }
  const inFlight = (runs: SquadGraphRun[]) =>
    runs.some((run) => {
      const state = runFlowState(run.status);
      return state === "running" || state === "queued";
    });

  // The leader always has a node, on the roster or not.
  const roster = members.some((member) => member.type === "agent" && member.id === leaderId)
    ? members
    : [{ type: "agent" as const, id: leaderId, name: "", role: "", presence: null }, ...members];
  const squadAgents = new Set(roster.filter((member) => member.type === "agent").map((member) => member.id));

  // Intake: open issues. One that only waits for review has left the squad's
  // hands, so it moves to the outcomes unless a run is still going.
  const outcomes: Record<SquadOutcomeKey, SquadGraphIssue[]> = { review: [], done: [], attention: [] };
  const intake: SquadIssueNode[] = [];
  const requesterByIssue = new Map<string, string>();
  for (const issue of graph.issues) {
    const runs = runsByIssue.get(issue.id) ?? [];
    if (issue.status_category === "cancelled") continue;
    const asker = issueRequester(issue, runs);
    requesterByIssue.set(issue.id, asker);
    if (issue.status_category === "done") {
      outcomes.done.push(issue);
      continue;
    }
    if (issue.status_category === "in_review" && !inFlight(runs)) {
      outcomes.review.push(issue);
      continue;
    }
    const states = runs.map((run) => runFlowState(run.status));
    const waiting = issue.blocked_count > 0;
    const state: SquadFlowState = states.includes("running")
      ? "running"
      : states.includes("queued")
        ? "queued"
        : states[0] === "failed" || issue.status_category === "blocked"
          ? "failed"
          : waiting
            ? "queued"
            : "idle";
    if (state === "failed") outcomes.attention.push(issue);
    intake.push({ id: issueNodeId(issue.id), kind: "issue", column: 0, state, issue, runs, waiting, requester: asker });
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

  const restrictedRuns = (runsByIssue.get(RESTRICTED_ISSUE_ID) ?? []).filter((run) => squadAgents.has(run.agent_id));
  if (restrictedRuns.length > 0) shownIssues.add(RESTRICTED_ISSUE_ID);

  const openByRequester = new Map<string, number>();
  for (const node of intake) openByRequester.set(node.requester, (openByRequester.get(node.requester) ?? 0) + 1);
  const requesters = [...openByRequester]
    .map(([id, issues]) => ({ id, issues }))
    .sort((a, b) => b.issues - a.issues || (a.id < b.id ? -1 : 1));

  const actors: SquadActorNode[] = roster.map((actor) => {
    const runs = actor.type === "agent" ? (runsByAgent.get(actor.id) ?? []) : [];
    const running = runs.filter((run) => runFlowState(run.status) === "running");
    const queued = runs.filter((run) => runFlowState(run.status) === "queued");
    const state: SquadFlowState = running.length
      ? "running"
      : queued.length
        ? "queued"
        : runs[0]?.status === "failed"
          ? "failed"
          : "idle";
    const leader = actor.type === "agent" && actor.id === leaderId;
    return {
      id: actorNodeId(actor.type, actor.id),
      kind: "actor",
      column: leader ? 1 : 2,
      state,
      actor,
      leader,
      runs,
      current: running[0] ?? queued[0] ?? null,
      running: running.length,
      queued: queued.length,
    };
  });

  const edges = new Map<string, SquadGraphEdge>();
  const link = (from: string, to: string, kind: SquadEdgeKind, state: SquadGraphEdge["state"], ...issues: string[]) => {
    const id = `${from}>${to}`;
    const edge = edges.get(id);
    if (!edge) {
      edges.set(id, { id, from, to, kind, state, issues });
      return;
    }
    for (const issue of issues) if (!edge.issues.includes(issue)) edge.issues.push(issue);
    if (STATE_RANK[state] < STATE_RANK[edge.state]) edge.state = state;
  };

  for (const run of graph.runs) {
    if (!squadAgents.has(run.agent_id)) continue;
    const state = runFlowState(run.status);
    const to = actorNodeId("agent", run.agent_id);
    const issue = runIssueId(run);
    // One hand-off per squad agent whose run caused this one. A run can have
    // several: every comment folded into it while it waited names its own.
    let handed = false;
    for (const source of run.sources) {
      if (source.agent_id === run.agent_id || !squadAgents.has(source.agent_id)) continue;
      link(actorNodeId("agent", source.agent_id), to, "handoff", state, issue);
      handed = true;
    }
    if (!handed && shownIssues.has(issue)) {
      link(run.restricted ? RESTRICTED_NODE_ID : issueNodeId(issue), to, "assign", state, issue);
    }
  }

  for (const node of shown) {
    for (const blocker of node.issue.blocked_by) {
      if (shownIssues.has(blocker)) link(issueNodeId(blocker), node.id, "blocker", "queued", blocker, node.issue.id);
    }
  }

  const outcomeState: Record<SquadOutcomeKey, SquadGraphEdge["state"]> = { review: "queued", done: "done", attention: "failed" };
  for (const key of ["review", "done", "attention"] as const) {
    for (const issue of outcomes[key]) {
      const last = runsByIssue.get(issue.id)?.[0];
      if (last && squadAgents.has(last.agent_id)) {
        link(actorNodeId("agent", last.agent_id), outcomeNodeId(key), "outcome", outcomeState[key], issue.id);
      }
    }
  }

  const nodes: SquadGraphNode[] = [...shown];
  if (restrictedRuns.length > 0) {
    const states = restrictedRuns.map((run) => runFlowState(run.status));
    nodes.push({
      id: RESTRICTED_NODE_ID,
      kind: "restricted",
      column: 0,
      state: states.includes("running") ? "running" : states.includes("queued") ? "queued" : states[0] === "failed" ? "failed" : "done",
      runs: restrictedRuns,
    });
  }
  if (shown.length < intake.length) {
    nodes.push({ id: OVERFLOW_NODE_ID, kind: "overflow", column: 0, state: "idle", hidden: intake.length - shown.length });
  }
  // Leader first, then the roster in its own order.
  nodes.push(...actors.filter((actor) => actor.leader), ...actors.filter((actor) => !actor.leader));
  for (const key of ["review", "done", "attention"] as const) {
    nodes.push({
      id: outcomeNodeId(key),
      kind: "outcome",
      column: 3,
      state: outcomes[key].length === 0 ? "idle" : outcomeState[key],
      outcome: key,
      issues: outcomes[key],
    });
  }

  return {
    nodes,
    edges: [...edges.values()],
    running: graph.runs.filter((run) => runFlowState(run.status) === "running").length,
    requesters,
    requesterByIssue,
    issueById: new Map(graph.issues.map((issue) => [issue.id, issue])),
  };
}

export interface SquadGraphFocus {
  /** The selected node's id. */
  selected?: string | null;
  /** A requester id from `model.requesters`. */
  requester?: string | null;
}

/**
 * What stays lit under a selection and a requester filter; the rest dims.
 * A selected issue lights its whole chain (every edge its work travelled),
 * as does the restricted node for the work behind it; any other node lights
 * what is one edge away. The filter keeps only edges
 * carrying that requester's issues. With neither, everything is lit.
 */
export function squadGraphLit(
  model: SquadGraphModel,
  { selected = null, requester = null }: SquadGraphFocus,
): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  if (!selected && !requester) {
    for (const node of model.nodes) nodes.add(node.id);
    for (const edge of model.edges) edges.add(edge.id);
    return { nodes, edges };
  }

  const picked = model.nodes.find((node) => node.id === selected);
  const pickedIssue = picked?.kind === "issue" ? picked.issue.id : picked?.kind === "restricted" ? RESTRICTED_ISSUE_ID : null;
  if (picked) nodes.add(picked.id);
  for (const edge of model.edges) {
    if (requester && !edge.issues.some((issue) => model.requesterByIssue.get(issue) === requester)) continue;
    if (pickedIssue ? !edge.issues.includes(pickedIssue) : picked && edge.from !== picked.id && edge.to !== picked.id) continue;
    edges.add(edge.id);
    nodes.add(edge.from);
    nodes.add(edge.to);
  }
  // Under the filter alone, an issue nobody has picked up yet is still theirs.
  if (!picked) {
    for (const node of model.nodes) {
      if (node.kind === "issue" && node.requester === requester) nodes.add(node.id);
    }
  }
  return { nodes, edges };
}
