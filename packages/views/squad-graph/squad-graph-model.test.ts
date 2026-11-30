// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SquadGraph, SquadGraphIssue, SquadGraphRun } from "@multica/core/squads";
import {
  OVERFLOW_NODE_ID,
  RESTRICTED_ISSUE_ID,
  RESTRICTED_NODE_ID,
  actorNodeId,
  buildSquadGraphModel,
  issueNodeId,
  outcomeNodeId,
  runFlowState,
  NO_REQUESTER,
  squadGraphLit,
  type SquadGraphMemberInput,
  type SquadGraphNode,
} from "./squad-graph-model";

let clock = 0;

const issue = (id: string, over: Partial<SquadGraphIssue> = {}): SquadGraphIssue => ({
  id,
  identifier: `MUL-${id}`,
  title: `Issue ${id}`,
  status: "in_progress",
  status_category: "in_progress",
  assignee_type: "squad",
  assignee_id: "squad-1",
  parent_issue_id: null,
  creator_type: "member",
  creator_id: "jazzed",
  assigned_to_squad: true,
  blocked_by: [],
  blocked_count: 0,
  updated_at: "2026-11-30T10:00:00Z",
  ...over,
});

/** Runs are created in call order, a minute apart. */
const run = (id: string, agent: string, on: string, status: string, over: Partial<SquadGraphRun> = {}): SquadGraphRun => ({
  id,
  agent_id: agent,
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
const from = (...agents: string[]): Pick<SquadGraphRun, "sources"> => ({
  sources: agents.map((id, index) => ({
    task_id: `${id}-run`,
    agent_id: id,
    via: index === agents.length - 1 ? "trigger" : "coalesced",
    comment_id: null,
  })),
});

/** A run on an issue the viewer may not see: no issue, no people. */
const restricted = (id: string, agent: string, status: string, over: Partial<SquadGraphRun> = {}) =>
  run(id, agent, "", status, { restricted: true, runtime_id: "", ...over });

const agent = (id: string): SquadGraphMemberInput => ({ type: "agent", id, name: id, role: "", presence: "idle" });
const ROSTER = [agent("lead"), agent("dev"), agent("qa"), { type: "member", id: "mia", name: "Mia", role: "", presence: null } as const];

function build(issues: SquadGraphIssue[], runs: SquadGraphRun[], maxIssues = 8, requester: string | null = null) {
  const graph: SquadGraph = { squad_id: "squad-1", window_hours: 24, generated_at: "", issues, runs, truncated: false };
  const model = buildSquadGraphModel({ graph, leaderId: "lead", members: [...ROSTER], maxIssues, requester });
  const node = <K extends SquadGraphNode["kind"]>(id: string, kind: K) => {
    const found = model.nodes.find((candidate) => candidate.id === id);
    if (!found || found.kind !== kind) throw new Error(`no ${kind} node ${id}`);
    return found as Extract<SquadGraphNode, { kind: K }>;
  };
  const edge = (from: string, to: string) => model.edges.find((candidate) => candidate.from === from && candidate.to === to);
  return { model, node, edge };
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

describe("buildSquadGraphModel", () => {
  it("draws the hand-off chain from the issue through the leader to a member", () => {
    const { model, node, edge } = build(
      [issue("1")],
      [
        run("r1", "lead", "1", "completed", { is_leader_task: true }),
        run("r2", "dev", "1", "running", { ...from("lead"), last_tool: "bash" }),
      ],
    );

    expect(edge(issueNodeId("1"), actorNodeId("agent", "lead"))).toMatchObject({ kind: "assign", state: "done", issues: ["1"] });
    expect(edge(actorNodeId("agent", "lead"), actorNodeId("agent", "dev"))).toMatchObject({ kind: "handoff", state: "running" });
    // The member's run came through the leader, so the issue does not point at the member too.
    expect(edge(issueNodeId("1"), actorNodeId("agent", "dev"))).toBeUndefined();

    expect(node(issueNodeId("1"), "issue").state).toBe("running");
    expect(node(actorNodeId("agent", "lead"), "actor")).toMatchObject({ leader: true, column: 1, state: "idle" });
    expect(node(actorNodeId("agent", "dev"), "actor")).toMatchObject({ leader: false, column: 2, state: "running", running: 1 });
    expect(node(actorNodeId("agent", "dev"), "actor").current?.id).toBe("r2");
    expect(node(actorNodeId("member", "mia"), "actor")).toMatchObject({ column: 2, state: "idle", runs: [] });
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
    expect(edge(actorNodeId("agent", "lead"), actorNodeId("agent", "dev"))).toMatchObject({ state: "queued", issues: ["1", "2"] });
  });

  it("draws a report back to the leader and a hand-off between members", () => {
    const { edge } = build(
      [issue("1")],
      [
        run("r1", "lead", "1", "completed", from("dev")),
        run("r2", "qa", "1", "queued", from("dev")),
      ],
    );
    expect(edge(actorNodeId("agent", "dev"), actorNodeId("agent", "lead"))?.kind).toBe("handoff");
    expect(edge(actorNodeId("agent", "dev"), actorNodeId("agent", "qa"))?.state).toBe("queued");
  });

  it("treats a run caused by an agent outside the squad as coming from the issue", () => {
    const { edge } = build([issue("1")], [run("r1", "dev", "1", "running", from("stranger"))]);
    expect(edge(issueNodeId("1"), actorNodeId("agent", "dev"))?.kind).toBe("assign");
  });

  // A queued run that absorbed a second comment answers both; when a person
  // wrote the newest one, the agents' hand-offs are still what brought it here.
  it("draws a hand-off from every agent whose run a coalesced run answers", () => {
    const { edge } = build([issue("1")], [run("r1", "dev", "1", "queued", from("lead", "qa"))]);
    expect(edge(actorNodeId("agent", "lead"), actorNodeId("agent", "dev"))).toMatchObject({ kind: "handoff", state: "queued" });
    expect(edge(actorNodeId("agent", "qa"), actorNodeId("agent", "dev"))).toMatchObject({ kind: "handoff", state: "queued" });
    expect(edge(issueNodeId("1"), actorNodeId("agent", "dev"))).toBeUndefined();
  });

  it("does not draw an agent's retry of its own run as a hand-off", () => {
    const { model, edge } = build([issue("1")], [run("r1", "dev", "1", "running", from("dev"))]);
    expect(edge(issueNodeId("1"), actorNodeId("agent", "dev"))?.kind).toBe("assign");
    expect(model.edges).toHaveLength(1);
  });

  it("marks an issue whose newest run failed and sends it to the attention outcome", () => {
    const { node, edge } = build(
      [issue("1")],
      [run("r1", "dev", "1", "completed"), run("r2", "qa", "1", "failed")],
    );
    expect(node(issueNodeId("1"), "issue").state).toBe("failed");
    expect(node(outcomeNodeId("attention"), "outcome").issues.map((entry) => entry.id)).toEqual(["1"]);
    expect(edge(actorNodeId("agent", "qa"), outcomeNodeId("attention"))).toMatchObject({ kind: "outcome", state: "failed" });
    expect(node(actorNodeId("agent", "qa"), "actor").state).toBe("failed");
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
    expect(edge(actorNodeId("agent", "dev"), outcomeNodeId("done"))?.state).toBe("done");
    expect(edge(actorNodeId("agent", "dev"), outcomeNodeId("review"))?.state).toBe("queued");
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
    const graph: SquadGraph = { squad_id: "squad-1", window_hours: 24, generated_at: "", issues: [], runs: [], truncated: false };
    const model = buildSquadGraphModel({ graph, leaderId: "lead", members: [agent("dev")], maxIssues: 8 });
    expect(model.nodes.find((entry) => entry.id === actorNodeId("agent", "lead"))).toMatchObject({ leader: true, column: 1 });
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
    const { model, node, edge } = scene();
    const hidden = node(RESTRICTED_NODE_ID, "restricted");
    expect(hidden).toMatchObject({ column: 0, state: "running" });
    // Only the squad's own agents: a stranger's run has no node to reach.
    expect(hidden.runs.map((entry) => entry.id)).toEqual(["r3", "r2"]);
    expect(edge(RESTRICTED_NODE_ID, actorNodeId("agent", "lead"))).toMatchObject({ kind: "assign", issues: [RESTRICTED_ISSUE_ID] });
    expect(edge(actorNodeId("agent", "lead"), actorNodeId("agent", "dev"))).toMatchObject({
      kind: "handoff",
      state: "running",
      issues: [RESTRICTED_ISSUE_ID],
    });
    // The agent is busy whether or not the viewer may know with what.
    expect(node(actorNodeId("agent", "dev"), "actor")).toMatchObject({ state: "running", running: 1 });
    // Nobody is named as having asked for it.
    expect(model.requesters).toEqual([{ id: "jazzed", issues: 1 }]);
    expect(model.requesterByIssue.has(RESTRICTED_ISSUE_ID)).toBe(false);
  });

  it("lights the chain behind the restricted node when it is selected", () => {
    const { model } = scene();
    const lit = squadGraphLit(model, { selected: RESTRICTED_NODE_ID });
    expect([...lit.nodes].sort()).toEqual([RESTRICTED_NODE_ID, actorNodeId("agent", "lead"), actorNodeId("agent", "dev")].sort());
    expect(lit.edges.has(`${issueNodeId("1")}>${actorNodeId("agent", "lead")}`)).toBe(false);
  });

  it("draws no restricted node when every run is visible", () => {
    const { model } = build([issue("1")], [run("r1", "lead", "1", "running")]);
    expect(model.nodes.some((entry) => entry.kind === "restricted")).toBe(false);
  });
});

describe("requesters", () => {
  it("names who asked for an issue: whoever answers for the run its chain starts at, else the member who created it", () => {
    const { model, node } = build(
      [issue("1"), issue("2"), issue("3", { creator_type: "agent", creator_id: "lead" }), issue("4", { status_category: "done" })],
      [
        run("r1", "lead", "1", "completed", { originator_user_id: "lin", accountable_user_id: "lin" }),
        run("r2", "dev", "1", "running", { ...from("lead"), originator_user_id: "chen", accountable_user_id: "chen" }),
        run("r3", "dev", "4", "completed", { originator_user_id: "lin" }),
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
    expect(model.requesterByIssue.get("4")).toBe("lin");
  });

  // A queued run that absorbs a comment takes the commenter's name, so only
  // the run a chain starts at says who asked.
  it("does not let a later run in the chain rename the requester", () => {
    const { node } = build(
      [issue("1", { creator_id: "lin" }), issue("2", { creator_id: "lin" })],
      [
        // The chain's first run is older than the snapshot.
        run("r1", "dev", "1", "queued", { ...from("lead"), originator_user_id: "chen", accountable_user_id: "chen" }),
        // An automation started this one; a person's comment came later.
        run("r2", "lead", "2", "completed"),
        run("r3", "dev", "2", "queued", { ...from("lead"), originator_user_id: "chen", accountable_user_id: "chen" }),
      ],
    );
    expect(node(issueNodeId("1"), "issue").requester).toBe("lin");
    expect(node(issueNodeId("2"), "issue").requester).toBe("lin");
  });

  it("prefers the accountable person of the first run", () => {
    const { node } = build([issue("1")], [run("r1", "lead", "1", "running", { originator_user_id: null, accountable_user_id: "mia" })]);
    expect(node(issueNodeId("1"), "issue").requester).toBe("mia");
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

describe("squadGraphLit", () => {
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
  const lead = actorNodeId("agent", "lead");
  const dev = actorNodeId("agent", "dev");
  const qa = actorNodeId("agent", "qa");

  it("lights everything when nothing is picked", () => {
    const { model } = scene();
    const lit = squadGraphLit(model, {});
    expect(lit.nodes.size).toBe(model.nodes.length);
    expect(lit.edges.size).toBe(model.edges.length);
  });

  it("lights the whole chain of a selected issue, not the other issues sharing its agents", () => {
    const { model } = scene();
    const lit = squadGraphLit(model, { selected: issueNodeId("1") });
    expect([...lit.nodes].sort()).toEqual([issueNodeId("1"), lead, dev, qa].sort());
    expect([...lit.edges].sort()).toEqual([`${issueNodeId("1")}>${lead}`, `${lead}>${dev}`, `${dev}>${qa}`].sort());
  });

  it("lights what is one edge away from a selected agent", () => {
    const { model } = scene();
    const lit = squadGraphLit(model, { selected: qa });
    expect([...lit.nodes].sort()).toEqual([dev, qa].sort());
  });

  it("keeps a requester's issues and the agents their work reached", () => {
    const { model } = scene();
    const lit = squadGraphLit(model, { requester: "lin" });
    // Issue 3 has no edge yet and still belongs to lin; qa only worked for jazzed.
    expect([...lit.nodes].sort()).toEqual([issueNodeId("2"), issueNodeId("3"), lead, dev].sort());
    expect(lit.edges.has(`${dev}>${qa}`)).toBe(false);
  });

  it("narrows a selected agent to the picked requester's work", () => {
    const { model } = scene();
    const lit = squadGraphLit(model, { selected: dev, requester: "jazzed" });
    expect([...lit.nodes].sort()).toEqual([lead, dev, qa].sort());
  });
});
