// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Collaboration, CollaborationIssue, CollaborationRun } from "@multica/core/collaboration";
import {
  NO_REQUESTER,
  OVERFLOW_NODE_ID,
  RESTRICTED_ISSUE_ID,
  RESTRICTED_NODE_ID,
  agentNodeId,
  buildSquadFlowModel,
  flowLit,
  indexCollaboration,
  issueNodeId,
  memberNodeId,
  outcomeNodeId,
  runFlowState,
  type FlowNode,
  type FlowRosterMember,
} from "./boards-model";

const SQUAD = "squad-1";
let clock = 0;

const issue = (id: string, over: Partial<CollaborationIssue> = {}): CollaborationIssue => ({
  id,
  identifier: `MUL-${id}`,
  title: `Issue ${id}`,
  status: "in_progress",
  status_category: "in_progress",
  assignee_type: "squad",
  assignee_id: SQUAD,
  parent_issue_id: null,
  root_issue_id: id,
  creator_type: "member",
  creator_id: "jazzed",
  requester_id: null,
  blocked_by: [],
  blocked_count: 0,
  created_at: "2026-11-30T09:00:00Z",
  updated_at: "2026-11-30T10:00:00Z",
  ...over,
});

/** Runs are created in call order, a minute apart. */
const run = (id: string, agent: string, on: string, status: string, over: Partial<CollaborationRun> = {}): CollaborationRun => ({
  id,
  agent_id: agent,
  squad_id: SQUAD,
  runtime_id: "runtime-1",
  issue_id: on,
  status,
  restricted: false,
  is_leader_task: false,
  sources: [],
  trigger_author_type: null,
  trigger_author_id: null,
  retry_of_task_id: null,
  rerun_of_task_id: null,
  originator_user_id: null,
  accountable_user_id: null,
  created_at: new Date(Date.UTC(2026, 10, 30, 10, clock++)).toISOString(),
  started_at: null,
  completed_at: null,
  failure_reason: null,
  tool_calls: 0,
  last_tool: null,
  last_tool_seq: 0,
  ...over,
});

/** Caused by a run of each of these agents; the last one wrote the trigger comment. */
const from = (...agents: string[]): Pick<CollaborationRun, "sources"> => ({
  sources: agents.map((id, index) => ({
    task_id: `${id}-run`,
    agent_id: id,
    via: index === agents.length - 1 ? "trigger" : "coalesced",
    comment_id: null,
  })),
});

/** A run on an issue the viewer may not see: no issue, no people. */
const restricted = (id: string, agent: string, status: string, over: Partial<CollaborationRun> = {}) =>
  run(id, agent, "", status, { restricted: true, runtime_id: "", ...over });

const agent = (id: string): FlowRosterMember => ({ type: "agent", id, role: "", presence: "idle" });
const ROSTER: FlowRosterMember[] = [agent("lead"), agent("dev"), agent("qa"), { type: "member", id: "mia", role: "", presence: null }];

const lead = agentNodeId(SQUAD, "lead");
const dev = agentNodeId(SQUAD, "dev");
const qa = agentNodeId(SQUAD, "qa");

function build(
  issues: CollaborationIssue[],
  runs: CollaborationRun[],
  maxIssues = 8,
  requester: string | null = null,
  members: FlowRosterMember[] = ROSTER,
) {
  const snapshot: Collaboration = { window_hours: 24, generated_at: "", issues, runs, unattached: [], truncated: false };
  const index = indexCollaboration(snapshot);
  const model = buildSquadFlowModel(index, { squadId: SQUAD, leaderId: "lead", members: [...members], maxIssues, requester });
  const node = <K extends FlowNode["kind"]>(id: string, kind: K) => {
    const found = model.nodes.find((candidate) => candidate.id === id);
    if (!found || found.kind !== kind) throw new Error(`no ${kind} node ${id}`);
    return found as Extract<FlowNode, { kind: K }>;
  };
  const edge = (a: string, b: string) => model.edges.find((candidate) => candidate.from === a && candidate.to === b);
  return { index, model, node, edge };
}

describe("runFlowState", () => {
  it.each([
    ["running", "running"],
    ["dispatched", "running"],
    ["queued", "queued"],
    ["deferred", "queued"],
    ["waiting_local_directory", "queued"],
    ["failed", "failed"],
    ["completed", "done"],
    ["cancelled", "done"],
    ["paused_by_admin", "done"],
  ])("reads %s as %s", (status, state) => {
    expect(runFlowState(status)).toBe(state);
  });
});

describe("buildSquadFlowModel", () => {
  it("draws the hand-off chain from the issue through the leader to a member", () => {
    const { model, node, edge } = build(
      [issue("1")],
      [
        run("r1", "lead", "1", "completed", { is_leader_task: true }),
        run("r2", "dev", "1", "running", { ...from("lead"), last_tool: "bash" }),
      ],
    );

    expect(model.columns).toEqual(["issues", "leader", "members", "outcomes"]);
    expect(edge(issueNodeId("1"), lead)).toMatchObject({ kind: "assign", state: "done", issues: ["1"] });
    expect(edge(lead, dev)).toMatchObject({ kind: "handoff", state: "running" });
    // The member's run came through the leader, so the issue does not point at the member too.
    expect(edge(issueNodeId("1"), dev)).toBeUndefined();

    expect(node(issueNodeId("1"), "issue").state).toBe("running");
    expect(node(lead, "agent")).toMatchObject({ leader: true, column: 1, state: "idle" });
    expect(node(dev, "agent")).toMatchObject({ leader: false, column: 2, state: "running", running: 1 });
    expect(node(dev, "agent").current?.id).toBe("r2");
    // The roster's word on an agent rides along, for what it says while idle.
    expect(node(dev, "agent").roster).toEqual({ role: "", presence: "idle" });
    expect(node(memberNodeId("mia"), "member")).toMatchObject({ column: 2, state: "idle" });
    expect(model.running).toBe(1);
  });

  it("folds hand-offs between the same two agents into one edge that shows the liveliest state", () => {
    const { edge } = build(
      [issue("1"), issue("2")],
      [
        run("r1", "dev", "1", "completed", from("lead")),
        run("r2", "dev", "2", "queued", from("lead")),
        run("r3", "dev", "2", "failed", from("lead")),
      ],
    );
    expect(edge(lead, dev)).toMatchObject({ state: "queued", issues: ["1", "2"], handoffs: 3 });
  });

  it("draws a report back to the leader and a hand-off between members", () => {
    const { edge } = build(
      [issue("1")],
      [
        run("r1", "lead", "1", "completed", from("dev")),
        run("r2", "qa", "1", "queued", from("dev")),
      ],
    );
    expect(edge(dev, lead)?.kind).toBe("handoff");
    expect(edge(dev, qa)?.state).toBe("queued");
  });

  it("treats a run caused by an agent that is not on the picture as coming from the issue", () => {
    const { edge } = build([issue("1")], [run("r1", "dev", "1", "running", from("stranger"))]);
    expect(edge(issueNodeId("1"), dev)?.kind).toBe("assign");
  });

  // A queued run that absorbed a second comment answers both; when a person
  // wrote the newest one, the agents' hand-offs are still what brought it here.
  it("draws a hand-off from every agent whose run a coalesced run answers", () => {
    const { edge } = build([issue("1")], [run("r1", "dev", "1", "queued", from("lead", "qa"))]);
    expect(edge(lead, dev)).toMatchObject({ kind: "handoff", state: "queued" });
    expect(edge(qa, dev)).toMatchObject({ kind: "handoff", state: "queued" });
    expect(edge(issueNodeId("1"), dev)).toBeUndefined();
  });

  it("does not draw an agent's retry of its own run as a hand-off", () => {
    const { model, edge } = build([issue("1")], [run("r1", "dev", "1", "running", from("dev"))]);
    expect(edge(issueNodeId("1"), dev)?.kind).toBe("assign");
    expect(model.edges).toHaveLength(1);
  });

  it("counts a hand-off once, however many comments named it and however often the run was retried", () => {
    const source = { task_id: "r1", agent_id: "lead", comment_id: null };
    const { edge } = build(
      [issue("1")],
      [
        run("r1", "lead", "1", "completed"),
        run("r2", "dev", "1", "failed", { sources: [{ ...source, via: "coalesced" }, { ...source, via: "trigger" }] }),
        run("r3", "dev", "1", "completed", { retry_of_task_id: "r2", sources: [{ ...source, via: "trigger" }] }),
      ],
    );
    // The retry made the failure good, so the edge no longer reads as failed.
    expect(edge(lead, dev)).toMatchObject({ kind: "handoff", handoffs: 1, state: "done" });
  });

  it("marks an issue whose newest run failed and sends it to the attention outcome", () => {
    const { node, edge } = build(
      [issue("1")],
      [run("r1", "dev", "1", "completed"), run("r2", "qa", "1", "failed")],
    );
    expect(node(issueNodeId("1"), "issue").state).toBe("failed");
    expect(node(outcomeNodeId("attention"), "outcome").issues.map((entry) => entry.id)).toEqual(["1"]);
    expect(edge(qa, outcomeNodeId("attention"))).toMatchObject({ kind: "outcome", state: "failed" });
    expect(node(qa, "agent").state).toBe("failed");
  });

  // Two agents ran the issue side by side: the one started first failed last.
  it("draws the attention outcome from the failure still standing, not from the last run created", () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 12, minute)).toISOString();
    const { node, edge } = build(
      [issue("1")],
      [
        run("r1", "dev", "1", "failed", { ...from("lead"), created_at: at(2), completed_at: at(30) }),
        run("r2", "qa", "1", "completed", { ...from("lead"), created_at: at(3), completed_at: at(10) }),
      ],
    );
    expect(node(issueNodeId("1"), "issue").state).toBe("failed");
    expect(node(dev, "agent").state).toBe("failed");
    expect(node(qa, "agent").state).toBe("idle");
    expect(edge(dev, outcomeNodeId("attention"))).toMatchObject({ kind: "outcome", state: "failed", issues: ["1"] });
    expect(edge(qa, outcomeNodeId("attention"))).toBeUndefined();
  });

  // Nothing failed here: the issue's own status asks for someone.
  it("draws the attention outcome of a blocked issue from the run that last touched it", () => {
    const { edge } = build(
      [issue("1", { status_category: "blocked" })],
      [run("r1", "dev", "1", "completed"), run("r2", "qa", "1", "completed")],
    );
    expect(edge(qa, outcomeNodeId("attention"))).toMatchObject({ kind: "outcome", state: "failed" });
    expect(edge(dev, outcomeNodeId("attention"))).toBeUndefined();
  });

  it("stops reading a failure as one once another run picked the issue up", () => {
    const { node, edge } = build(
      [issue("1")],
      [run("r1", "qa", "1", "failed"), run("r2", "dev", "1", "completed")],
    );
    expect(node(issueNodeId("1"), "issue").state).toBe("idle");
    expect(node(outcomeNodeId("attention"), "outcome").issues).toEqual([]);
    expect(node(qa, "agent").state).toBe("idle");
    expect(edge(issueNodeId("1"), qa)?.state).toBe("done");
  });

  it("shows a run in flight on its edge even when a newer one finished", () => {
    const { edge } = build(
      [issue("1")],
      [run("r1", "dev", "1", "running", from("lead")), run("r2", "dev", "1", "completed", from("lead"))],
    );
    expect(edge(lead, dev)?.state).toBe("running");
  });

  it("moves finished and review-ready issues out of the intake", () => {
    const { model, node, edge } = build(
      [
        issue("1", { status_category: "done" }),
        issue("2", { status_category: "in_review" }),
        issue("3", { status_category: "in_review" }),
        issue("4", { status_category: "cancelled" }),
      ],
      [run("r1", "dev", "1", "completed"), run("r2", "dev", "2", "completed"), run("r3", "qa", "3", "running")],
    );
    const intake = model.nodes.filter((entry) => entry.kind === "issue").map((entry) => entry.id);
    // Still being worked on, so it stays where the work is.
    expect(intake).toEqual([issueNodeId("3")]);
    expect(node(outcomeNodeId("done"), "outcome")).toMatchObject({ state: "done" });
    expect(node(outcomeNodeId("review"), "outcome").issues.map((entry) => entry.id)).toEqual(["2"]);
    expect(node(outcomeNodeId("attention"), "outcome")).toMatchObject({ state: "idle", issues: [] });
    expect(edge(dev, outcomeNodeId("done"))?.state).toBe("done");
    expect(edge(dev, outcomeNodeId("review"))?.state).toBe("queued");
  });

  // A squad's snapshot holds the whole tree of every issue its runs touched.
  it("draws only what a run touched or what is assigned to the squad, not the rest of a tree", () => {
    const elsewhere = { assignee_type: "member", assignee_id: "mia" };
    const { model, node } = build(
      [
        issue("top", elsewhere),
        issue("ran", { ...elsewhere, parent_issue_id: "top", root_issue_id: "top" }),
        issue("sibling", { ...elsewhere, parent_issue_id: "top", root_issue_id: "top", status_category: "blocked" }),
        issue("other-squad", { assignee_id: "squad-2", parent_issue_id: "top", root_issue_id: "top" }),
        issue("backlog"),
        // Finished before the window: nothing ran on it here.
        issue("old", { status_category: "done" }),
      ],
      [run("r1", "dev", "ran", "completed")],
    );
    expect(model.nodes.filter((entry) => entry.kind === "issue").map((entry) => entry.id)).toEqual([
      issueNodeId("ran"),
      issueNodeId("backlog"),
    ]);
    expect(node(outcomeNodeId("attention"), "outcome").issues).toEqual([]);
    expect(node(outcomeNodeId("done"), "outcome").issues).toEqual([]);
  });

  it("shows an issue held by a blocker as waiting, with an edge from what it waits for", () => {
    const { node, edge } = build(
      [issue("1"), issue("2", { blocked_by: ["1"], blocked_count: 1 }), issue("3", { blocked_by: ["gone"], blocked_count: 1 })],
      [],
    );
    expect(node(issueNodeId("2"), "issue")).toMatchObject({ state: "queued", waiting: true });
    expect(edge(issueNodeId("1"), issueNodeId("2"))).toMatchObject({ kind: "blocker", state: "queued", issues: ["1", "2"] });
    expect(node(issueNodeId("3"), "issue").waiting).toBe(true);
    expect(node(issueNodeId("1"), "issue").state).toBe("idle");
  });

  it("keeps the busiest issues and folds the rest into one node", () => {
    const { model, node } = build(
      [issue("1"), issue("2"), issue("3"), issue("4")],
      [run("r1", "dev", "4", "running"), run("r2", "dev", "3", "queued"), run("r3", "dev", "1", "running")],
      3,
    );
    const intake = model.nodes.filter((entry) => entry.column === 0).map((entry) => entry.id);
    expect(intake).toEqual([issueNodeId("1"), issueNodeId("4"), OVERFLOW_NODE_ID]);
    expect(node(OVERFLOW_NODE_ID, "overflow").hidden).toBe(2);
    // An edge to a folded issue has no node to start from.
    expect(model.edges.some((entry) => entry.from === issueNodeId("3"))).toBe(false);
  });

  it("gives the leader a node even when the roster does not list it", () => {
    const { model } = build([], [], 8, null, [agent("dev")]);
    expect(model.nodes.find((entry) => entry.id === lead)).toMatchObject({ leader: true, column: 1 });
  });
});

// The snapshot holds every run that was for the squad, whoever ran it: an
// agent that has since left the roster, or one a member handed work to.
describe("agents that ran for the squad without being on its roster", () => {
  const reviewer = agentNodeId(SQUAD, "reviewer");
  const departed = agentNodeId(SQUAD, "departed");

  it("gives each a node after the roster, so no run is without one", () => {
    const { model, node, edge } = build(
      [issue("1"), issue("2")],
      [
        run("r1", "lead", "1", "completed"),
        run("r2", "reviewer", "1", "completed", from("lead")),
        run("r3", "departed", "2", "running"),
      ],
    );
    // By id after the roster, people included: a stable place.
    expect(model.nodes.filter((entry) => entry.column === 2).map((entry) => entry.id)).toEqual([
      dev,
      qa,
      memberNodeId("mia"),
      departed,
      reviewer,
    ]);
    expect(node(reviewer, "agent")).toMatchObject({ guest: true, roster: null, leader: false, state: "idle" });
    expect(node(reviewer, "agent").runs.map((entry) => entry.id)).toEqual(["r2"]);
    expect(node(dev, "agent")).toMatchObject({ guest: false, roster: { role: "", presence: "idle" } });
    expect(node(lead, "agent").guest).toBe(false);

    // The issue that reads as running has someone running it.
    expect(node(issueNodeId("2"), "issue").state).toBe("running");
    expect(node(departed, "agent")).toMatchObject({ state: "running", running: 1 });
    expect(edge(issueNodeId("2"), departed)).toMatchObject({ kind: "assign", state: "running" });
    expect(edge(lead, reviewer)).toMatchObject({ kind: "handoff", handoffs: 1 });
    expect(model.running).toBe(model.nodes.reduce((sum, entry) => sum + (entry.kind === "agent" ? entry.running : 0), 0));
  });

  it("draws their hand-offs to the roster, and the outcome of work they were the last to touch", () => {
    const { node, edge } = build(
      [issue("1", { status_category: "done" }), issue("2")],
      [
        run("r1", "dev", "1", "completed"),
        run("r2", "reviewer", "1", "completed", from("dev")),
        run("r3", "departed", "2", "failed"),
        run("r4", "qa", "1", "completed", from("reviewer")),
        run("r5", "reviewer", "1", "completed", from("qa")),
      ],
    );
    expect(edge(dev, reviewer)?.kind).toBe("handoff");
    expect(edge(reviewer, qa)?.kind).toBe("handoff");
    expect(edge(reviewer, outcomeNodeId("done"))).toMatchObject({ kind: "outcome", state: "done" });
    expect(edge(qa, outcomeNodeId("done"))).toBeUndefined();
    // A failure nobody on the roster picked up is on the agent that failed.
    expect(node(departed, "agent").state).toBe("failed");
    expect(edge(departed, outcomeNodeId("attention"))).toMatchObject({ kind: "outcome", state: "failed" });
  });
});

describe("restricted runs", () => {
  const scene = () =>
    build(
      [issue("1")],
      [
        run("r1", "lead", "1", "completed"),
        restricted("r2", "lead", "completed"),
        restricted("r3", "dev", "running", from("lead")),
        restricted("r4", "stranger", "running"),
      ],
    );

  it("stands one untitled node in for every issue the viewer may not see", () => {
    const { index, model, node, edge } = scene();
    const hidden = node(RESTRICTED_NODE_ID, "restricted");
    expect(hidden).toMatchObject({ column: 0, state: "running" });
    // Every run that was for the squad, a guest's included.
    expect(hidden.runs.map((entry) => entry.id)).toEqual(["r4", "r3", "r2"]);
    expect(node(agentNodeId(SQUAD, "stranger"), "agent")).toMatchObject({ guest: true, state: "running" });
    expect(edge(RESTRICTED_NODE_ID, agentNodeId(SQUAD, "stranger"))).toMatchObject({ kind: "assign", state: "running" });
    expect(model.running).toBe(2);
    expect(edge(RESTRICTED_NODE_ID, lead)).toMatchObject({ kind: "assign", issues: [RESTRICTED_ISSUE_ID] });
    expect(edge(lead, dev)).toMatchObject({
      kind: "handoff",
      state: "running",
      issues: [RESTRICTED_ISSUE_ID],
    });
    // The agent is busy whether or not the viewer may know with what.
    expect(node(dev, "agent")).toMatchObject({ state: "running", running: 1 });
    // Nobody is named as having asked for it.
    expect(model.requesters).toEqual([{ id: "jazzed", issues: 1 }]);
    expect(index.requesterByIssue.has(RESTRICTED_ISSUE_ID)).toBe(false);
  });

  it("lights the chain behind the restricted node when it is selected", () => {
    const { index, model } = scene();
    const lit = flowLit(model, index, RESTRICTED_NODE_ID);
    expect([...lit.nodes].sort()).toEqual([RESTRICTED_NODE_ID, lead, dev, agentNodeId(SQUAD, "stranger")].sort());
    expect(lit.edges.has(`${issueNodeId("1")}>${lead}`)).toBe(false);
  });

  it("draws no restricted node when every run is visible", () => {
    const { model } = build([issue("1")], [run("r1", "lead", "1", "running")]);
    expect(model.nodes.some((entry) => entry.kind === "restricted")).toBe(false);
  });
});

describe("requesters", () => {
  it("names who asked for an issue: whoever the server names, else the member who created it", () => {
    const { index, model, node } = build(
      [
        issue("1", { requester_id: "lin" }),
        issue("2"),
        issue("3", { creator_type: "agent", creator_id: "lead" }),
        issue("4", { status_category: "done", requester_id: "lin" }),
      ],
      [
        run("r1", "lead", "1", "completed"),
        // Whoever is behind a run in the window is not asked.
        run("r2", "dev", "2", "running", { originator_user_id: "chen", accountable_user_id: "chen" }),
        run("r3", "dev", "4", "completed"),
      ],
    );
    expect(node(issueNodeId("1"), "issue").requester).toBe("lin");
    expect(node(issueNodeId("2"), "issue").requester).toBe("jazzed");
    expect(node(issueNodeId("3"), "issue").requester).toBe(NO_REQUESTER);
    // Open issues only: the finished one is lin's but no longer waiting on the squad.
    expect(model.requesters).toEqual([
      { id: "jazzed", issues: 1 },
      { id: "lin", issues: 1 },
      { id: NO_REQUESTER, issues: 1 },
    ]);
    expect(index.requesterByIssue.get("4")).toBe("lin");
  });

  it("gives a sub-issue an agent filed to whoever asked for the issue above it, when that issue is in the snapshot", () => {
    const filed = { creator_type: "agent", creator_id: "lead" };
    const { node } = build(
      [
        issue("1", { requester_id: "lin" }),
        issue("2", { ...filed, parent_issue_id: "1" }),
        issue("3", { ...filed, parent_issue_id: "2" }),
        // Its parent is not in the snapshot: nobody to inherit from.
        issue("4", { ...filed, parent_issue_id: "elsewhere" }),
      ],
      [run("r1", "lead", "1", "completed")],
    );
    expect(node(issueNodeId("2"), "issue").requester).toBe("lin");
    expect(node(issueNodeId("3"), "issue").requester).toBe("lin");
    expect(node(issueNodeId("4"), "issue").requester).toBe(NO_REQUESTER);
  });

  // A queued run that absorbs a comment takes the commenter's name, so no run
  // in the window says who asked.
  it("does not let a run in the window rename the requester", () => {
    const { node } = build(
      [issue("1", { creator_id: "lin" }), issue("2", { creator_id: "lin" })],
      [
        run("r1", "dev", "1", "queued", { ...from("lead"), originator_user_id: "chen", accountable_user_id: "chen" }),
        run("r2", "lead", "2", "completed"),
        run("r3", "dev", "2", "queued", { ...from("lead"), originator_user_id: "chen", accountable_user_id: "chen" }),
      ],
    );
    expect(node(issueNodeId("1"), "issue").requester).toBe("lin");
    expect(node(issueNodeId("2"), "issue").requester).toBe("lin");
  });

  it("prefers the server's requester to the creator, and neither is the first run's accountable person", () => {
    const first = { originator_user_id: null, accountable_user_id: "mia" };
    const named = build([issue("1", { requester_id: "ann" })], [run("r1", "lead", "1", "running", first)]);
    expect(named.node(issueNodeId("1"), "issue").requester).toBe("ann");
    const unnamed = build([issue("1")], [run("r1", "lead", "1", "running", first)]);
    expect(unnamed.node(issueNodeId("1"), "issue").requester).toBe("jazzed");
  });

  it("folds other people's issues away before the picked requester's", () => {
    const issues = [issue("1"), issue("2"), issue("3", { creator_id: "lin" }), issue("4", { creator_id: "lin" })];
    const runs = [run("r1", "dev", "1", "running"), run("r2", "dev", "2", "running")];
    const drawn = (requester: string | null) =>
      build(issues, runs, 3, requester)
        .model.nodes.filter((entry) => entry.column === 0)
        .map((entry) => entry.id);

    expect(drawn(null)).toEqual([issueNodeId("1"), issueNodeId("2"), OVERFLOW_NODE_ID]);
    expect(drawn("lin")).toEqual([issueNodeId("3"), issueNodeId("4"), OVERFLOW_NODE_ID]);
  });
});

describe("flowLit on a squad's graph", () => {
  // jazzed's issue 1 goes lead -> dev -> qa; lin's issue 2 goes lead -> dev; lin's issue 3 has no run yet.
  const scene = () =>
    build(
      [issue("1"), issue("2", { creator_id: "lin" }), issue("3", { creator_id: "lin" })],
      [
        run("r1", "lead", "1", "completed"),
        run("r2", "dev", "1", "running", from("lead")),
        run("r3", "qa", "1", "queued", from("dev")),
        run("r4", "lead", "2", "completed"),
        run("r5", "dev", "2", "queued", from("lead")),
      ],
    );

  it("lights everything when nothing is picked", () => {
    const { index, model } = scene();
    const lit = flowLit(model, index, null);
    expect(lit.nodes.size).toBe(model.nodes.length);
    expect(lit.edges.size).toBe(model.edges.length);
  });

  it("lights the whole chain of a selected issue, not the other issues sharing its agents", () => {
    const { index, model } = scene();
    const lit = flowLit(model, index, issueNodeId("1"));
    expect([...lit.nodes].sort()).toEqual([issueNodeId("1"), lead, dev, qa].sort());
    expect([...lit.edges].sort()).toEqual([`${issueNodeId("1")}>${lead}`, `${lead}>${dev}`, `${dev}>${qa}`].sort());
  });

  it("lights what is one edge away from a selected agent", () => {
    const { index, model } = scene();
    const lit = flowLit(model, index, qa);
    expect([...lit.nodes].sort()).toEqual([dev, qa].sort());
  });

  it("keeps a requester's issues and the agents their work reached", () => {
    const { index, model } = scene();
    const lit = flowLit(model, index, null, "lin");
    // Issue 3 has no edge yet and still belongs to lin; qa only worked for jazzed.
    expect([...lit.nodes].sort()).toEqual([issueNodeId("2"), issueNodeId("3"), lead, dev].sort());
    expect(lit.edges.has(`${dev}>${qa}`)).toBe(false);
  });

  it("narrows a selected agent to the picked requester's work", () => {
    const { index, model } = scene();
    const lit = flowLit(model, index, dev, "jazzed");
    expect([...lit.nodes].sort()).toEqual([lead, dev, qa].sort());
  });

  // A cancelled issue is nobody's open business, as on the requester chips.
  it("does not light the lines a requester's cancelled issue travelled", () => {
    const { index, model, edge } = build(
      [issue("2", { creator_id: "lin" }), issue("3", { creator_id: "lin", status_category: "cancelled" }), issue("4")],
      [
        run("r1", "lead", "2", "completed"),
        run("r2", "lead", "3", "completed"),
        run("r3", "qa", "3", "completed", from("lead")),
        run("r4", "dev", "4", "running"),
      ],
    );
    expect(edge(lead, qa)).toMatchObject({ issues: ["3"] });
    const lit = flowLit(model, index, null, "lin");
    expect([...lit.nodes].sort()).toEqual([issueNodeId("2"), lead].sort());
    expect(lit.edges.has(`${lead}>${qa}`)).toBe(false);
  });

  it("reads a pick that is folded away as no pick, under the filter or without it", () => {
    const { index, model } = scene();
    expect(flowLit(model, index, "issue:gone").nodes.size).toBe(model.nodes.length);
    expect(flowLit(model, index, "issue:gone", "lin").nodes).toEqual(flowLit(model, index, null, "lin").nodes);
  });
});
