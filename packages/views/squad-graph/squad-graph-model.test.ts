// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SquadGraph, SquadGraphIssue, SquadGraphRun } from "@multica/core/squads";
import {
  OVERFLOW_NODE_ID,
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
  is_leader_task: false,
  upstream_task_id: null,
  upstream_agent_id: null,
  trigger_author_type: null,
  trigger_author_id: null,
  retry_of_task_id: null,
  rerun_of_task_id: null,
  originator_user_id: null,
  created_at: new Date(Date.UTC(2026, 10, 30, 10, clock++)).toISOString(),
  started_at: null,
  completed_at: null,
  failure_reason: null,
  tool_calls: 0,
  last_tool: null,
  last_tool_seq: 0,
  ...over,
});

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
        run("r2", "dev", "1", "running", { upstream_task_id: "r1", upstream_agent_id: "lead", last_tool: "bash" }),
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
        run("r1", "dev", "1", "completed", { upstream_agent_id: "lead" }),
        run("r2", "dev", "2", "queued", { upstream_agent_id: "lead" }),
        run("r3", "dev", "2", "failed", { upstream_agent_id: "lead" }),
      ],
    );
    expect(edge(actorNodeId("agent", "lead"), actorNodeId("agent", "dev"))).toMatchObject({ state: "queued", issues: ["1", "2"] });
  });

  it("draws a report back to the leader and a hand-off between members", () => {
    const { edge } = build(
      [issue("1")],
      [
        run("r1", "lead", "1", "completed", { upstream_agent_id: "dev" }),
        run("r2", "qa", "1", "queued", { upstream_agent_id: "dev" }),
      ],
    );
    expect(edge(actorNodeId("agent", "dev"), actorNodeId("agent", "lead"))?.kind).toBe("handoff");
    expect(edge(actorNodeId("agent", "dev"), actorNodeId("agent", "qa"))?.state).toBe("queued");
  });

  it("treats a run caused by an agent outside the squad as coming from the issue", () => {
    const { edge } = build([issue("1")], [run("r1", "dev", "1", "running", { upstream_agent_id: "stranger" })]);
    expect(edge(issueNodeId("1"), actorNodeId("agent", "dev"))?.kind).toBe("assign");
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

describe("requesters", () => {
  it("names who asked for an issue: the first run's originator, else the member who created it", () => {
    const { model, node } = build(
      [issue("1"), issue("2"), issue("3", { creator_type: "agent", creator_id: "lead" }), issue("4", { status_category: "done" })],
      [
        run("r1", "lead", "1", "completed", { originator_user_id: "lin" }),
        run("r2", "dev", "1", "running", { upstream_agent_id: "lead", originator_user_id: "chen" }),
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
        run("r2", "dev", "1", "running", { upstream_agent_id: "lead" }),
        run("r3", "qa", "1", "queued", { upstream_agent_id: "dev" }),
        run("r4", "lead", "2", "completed"),
        run("r5", "dev", "2", "queued", { upstream_agent_id: "lead" }),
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
