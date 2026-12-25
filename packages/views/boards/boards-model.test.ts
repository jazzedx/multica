// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Collaboration, CollaborationIssue, CollaborationRun } from "@multica/core/collaboration";
import {
  NO_REQUESTER,
  NO_SQUAD,
  agentNodeId,
  attentionIssues,
  buildFlowModel,
  buildTaskRows,
  buildTaskTimeline,
  flowLit,
  indexCollaboration,
  outcomeNodeId,
  requesterNodeId,
  squadNodeId,
  summarizeCollaboration,
  type FlowAgentNode,
  type FlowModel,
  type FlowSquadNode,
} from "./boards-model";

const issue = (id: string, over: Partial<CollaborationIssue> = {}): CollaborationIssue => ({
  id,
  identifier: id.toUpperCase(),
  title: id,
  status: "todo",
  status_category: "todo",
  assignee_type: null,
  assignee_id: null,
  parent_issue_id: null,
  root_issue_id: id,
  creator_type: "member",
  creator_id: "ann",
  requester_id: null,
  blocked_by: [],
  blocked_count: 0,
  created_at: "2026-12-01T09:00:00Z",
  updated_at: "2026-12-01T09:00:00Z",
  ...over,
});

let clock = 0;
const run = (id: string, agent: string, issueId: string, over: Partial<CollaborationRun> = {}): CollaborationRun => {
  clock += 1;
  const minute = String(clock).padStart(2, "0");
  return {
    id,
    agent_id: agent,
    squad_id: "dev",
    restricted: false,
    runtime_id: "runtime",
    issue_id: issueId,
    status: "completed",
    is_leader_task: false,
    sources: [],
    trigger_author_type: null,
    trigger_author_id: null,
    retry_of_task_id: null,
    rerun_of_task_id: null,
    originator_user_id: null,
    accountable_user_id: null,
    created_at: `2026-12-01T10:${minute}:00Z`,
    started_at: `2026-12-01T10:${minute}:10Z`,
    completed_at: `2026-12-01T10:${minute}:50Z`,
    failure_reason: null,
    tool_calls: 0,
    last_tool: null,
    last_tool_seq: 0,
    ...over,
  };
};

const from = (task: string, agent: string) => ({ task_id: task, agent_id: agent, via: "trigger", comment_id: null });

const snapshot = (issues: CollaborationIssue[], runs: CollaborationRun[], over: Partial<Collaboration> = {}): Collaboration => ({
  window_hours: 24,
  issue_durations: {},
  generated_at: "2026-12-01T11:00:00Z",
  issues,
  runs,
  unattached: [],
  truncated: false,
  ...over,
});

/**
 * One feature split in two, handed leader → developer → reviewer in the dev
 * squad, then across to the QA squad; a bug one agent took alone and failed.
 */
const story = () => {
  clock = 0;
  const issues = [
    issue("feat", { status_category: "in_progress" }),
    issue("api", { parent_issue_id: "feat", root_issue_id: "feat", status_category: "done" }),
    issue("ui", { parent_issue_id: "feat", root_issue_id: "feat", status_category: "in_progress" }),
    issue("docs", { parent_issue_id: "feat", root_issue_id: "feat", status_category: "cancelled" }),
    issue("bug", { creator_id: "bob" }),
  ];
  const runs = [
    run("r1", "lead", "feat", { is_leader_task: true, accountable_user_id: "ann" }),
    run("r2", "dev", "api", { sources: [from("r1", "lead")] }),
    run("r3", "rev", "api", { sources: [from("r2", "dev")] }),
    run("r4", "qa", "api", { squad_id: "qa", sources: [from("r3", "rev")] }),
    run("r5", "dev", "ui", { status: "running", completed_at: null, sources: [from("r1", "lead")] }),
    run("r6", "solo", "bug", { squad_id: null, status: "failed" }),
  ];
  return indexCollaboration(snapshot(issues, runs, { unattached: [{ agent_id: "solo", kind: "chat", runs: 4, in_flight: 1, failed: 0 }] }));
};

const edge = (model: FlowModel, a: string, b: string) => model.edges.find((entry) => entry.id === `${a}>${b}`);

describe("indexCollaboration", () => {
  it("reads each issue's state, requester and outcome once", () => {
    const index = story();
    expect(index.stateByIssue.get("ui")).toBe("running");
    expect(index.stateByIssue.get("api")).toBe("done");
    expect(index.outcomeByIssue.get("api")).toBe("done");
    // The latest run failed: it needs someone.
    expect(index.stateByIssue.get("bug")).toBe("failed");
    expect(index.outcomeByIssue.get("bug")).toBe("attention");
    // The person accountable for the chain's first run, else the creator.
    expect(index.requesterByIssue.get("feat")).toBe("ann");
    expect(index.requesterByIssue.get("bug")).toBe("bob");
    // A cancelled issue has no state: it is on no board.
    expect(index.stateByIssue.has("docs")).toBe(false);
  });

  it("takes the server's requester over anything the window's runs say", () => {
    const index = indexCollaboration(
      snapshot([issue("a", { requester_id: "zoe" })], [run("r", "dev", "a", { accountable_user_id: "bob" })]),
    );
    expect(index.requesterByIssue.get("a")).toBe("zoe");
  });

  it("does not let the window's runs name a requester the server did not", () => {
    // Nobody was behind the issue's first run; a member's comment started
    // today's. A shorter window must not make that member the requester.
    const index = indexCollaboration(
      snapshot(
        [issue("a", { creator_type: "agent", creator_id: "bot", requester_id: null })],
        [run("r", "dev", "a", { accountable_user_id: "zoe" })],
      ),
    );
    expect(index.requesterByIssue.get("a")).toBe(NO_REQUESTER);
  });

  it("keeps a failure standing until another run starts after it, whatever the issue's status", () => {
    const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00Z`;
    const failed = { status: "failed", created_at: at(1), started_at: at(1), completed_at: at(5) };
    // The leader hands one issue to two agents at once; one fails while the
    // other is still going.
    const parallel = indexCollaboration(
      snapshot(
        [issue("a")],
        [run("dev", "dev", "a", failed), run("rev", "rev", "a", { status: "running", created_at: at(2), started_at: at(2), completed_at: null })],
      ),
    );
    expect(parallel.standingFailures.has("dev")).toBe(true);
    // A retry started after the failure picks it up.
    const retried = indexCollaboration(
      snapshot([issue("a")], [run("dev", "dev", "a", failed), run("again", "dev", "a", { created_at: at(6), started_at: at(6), completed_at: at(9) })]),
    );
    expect(retried.standingFailures.size).toBe(0);
    expect(retried.outcomeByIssue.has("a")).toBe(false);
    // Blocking the issue later does not turn that old failure red again.
    const blockedLater = indexCollaboration(
      snapshot(
        [issue("a", { status_category: "blocked" })],
        [run("dev", "dev", "a", failed), run("again", "dev", "a", { created_at: at(6), started_at: at(6), completed_at: at(9) })],
      ),
    );
    expect(blockedLater.standingFailures.size).toBe(0);
    expect(blockedLater.outcomeByIssue.get("a")).toBe("attention");
  });

  it("leaves a blocked issue in a person's hands, with no run, off the agents' account", () => {
    const index = indexCollaboration(
      snapshot(
        [
          issue("mine", { status_category: "blocked", assignee_type: "member" }),
          issue("theirs", { status_category: "blocked", assignee_type: "agent" }),
          issue("waiting", { status_category: "in_review", assignee_type: "member" }),
        ],
        [],
      ),
    );
    expect(index.outcomeByIssue.has("mine")).toBe(false);
    expect(index.stateByIssue.get("mine")).toBe("idle");
    expect(index.outcomeByIssue.get("theirs")).toBe("attention");
    expect(index.outcomeByIssue.has("waiting")).toBe(false);
    expect(attentionIssues(index).map((entry) => entry.id)).toEqual(["theirs"]);
  });

  it("moves an issue that only waits for review out of the agents' hands", () => {
    const waiting = indexCollaboration(snapshot([issue("a", { status_category: "in_review" })], [run("r", "dev", "a")]));
    expect(waiting.outcomeByIssue.get("a")).toBe("review");
    const stillGoing = indexCollaboration(
      snapshot([issue("a", { status_category: "in_review" })], [run("r", "dev", "a", { status: "running" })]),
    );
    expect(stillGoing.outcomeByIssue.has("a")).toBe(false);
    expect(stillGoing.stateByIssue.get("a")).toBe("running");
  });

  it("reads a sub-issue an agent filed as asked for by whoever asked for the issue above it", () => {
    const index = indexCollaboration(
      snapshot(
        [
          issue("top", { creator_id: "ann" }),
          issue("mid", { parent_issue_id: "top", root_issue_id: "top", creator_type: "agent", creator_id: "bot" }),
          issue("leaf", { parent_issue_id: "mid", root_issue_id: "top", creator_type: "agent", creator_id: "bot" }),
        ],
        [],
      ),
    );
    expect(index.requesterByIssue.get("mid")).toBe("ann");
    expect(index.requesterByIssue.get("leaf")).toBe("ann");
  });

  it("reads an issue created by an agent, with nobody accountable, as automation", () => {
    const index = indexCollaboration(snapshot([issue("a", { creator_type: "agent", creator_id: "bot" })], [run("r", "dev", "a")]));
    expect(index.requesterByIssue.get("a")).toBe(NO_REQUESTER);
  });
});

describe("summarizeCollaboration", () => {
  it("counts the same things for every board", () => {
    expect(summarizeCollaboration(story())).toEqual({
      running: 1,
      queued: 0,
      attention: 1,
      handoffs: 4,
      agents: 5,
      unattached: 4,
      unattachedInFlight: 1,
      unattachedFailed: 0,
    });
  });

  it("counts a handoff once, however many comments named it and however often the run was retried", () => {
    const index = indexCollaboration(
      snapshot(
        [issue("a")],
        [
          run("r1", "lead", "a"),
          // Two comments of the leader's run folded into one run of the developer.
          run("r2", "dev", "a", { status: "failed", sources: [from("r1", "lead"), { ...from("r1", "lead"), via: "coalesced" }] }),
          // The automatic retry carries the same upstream.
          run("r3", "dev", "a", { status: "failed", retry_of_task_id: "r2", sources: [from("r1", "lead")] }),
          // So does a rerun someone asked for.
          run("r4", "dev", "a", { rerun_of_task_id: "r3", sources: [from("r1", "lead")] }),
        ],
      ),
    );
    expect(summarizeCollaboration(index).handoffs).toBe(1);
    const model = buildFlowModel(index, "agents");
    expect(edge(model, agentNodeId("dev", "lead"), agentNodeId("dev", "dev"))).toMatchObject({ handoffs: 1, state: "done" });
    expect(buildTaskRows(index)[0]).toMatchObject({ handoffs: 1, failedRuns: 2 });
  });

  it("says the same number for attention as the node that lists the issues", () => {
    const index = indexCollaboration(
      snapshot(
        [issue("ran", { status_category: "blocked" }), issue("never", { status_category: "blocked", assignee_type: "squad" })],
        [run("r", "dev", "ran")],
      ),
    );
    const node = buildFlowModel(index, "agents").nodes.find((entry) => entry.id === outcomeNodeId("attention"))!;
    expect(node.kind === "outcome" && node.issues.map((entry) => entry.id).sort()).toEqual(["never", "ran"]);
    expect(summarizeCollaboration(index).attention).toBe(2);
  });
});

describe("buildFlowModel: agents", () => {
  it("draws each agent under the squad it worked for, the leader first", () => {
    const model = buildFlowModel(story(), "agents");
    expect(model.groups).toEqual(["dev", "qa", NO_SQUAD]);
    const agents = model.nodes.filter((node): node is FlowAgentNode => node.kind === "agent");
    expect(agents.map((node) => node.id)).toEqual([
      agentNodeId("dev", "lead"),
      agentNodeId("dev", "dev"),
      agentNodeId("dev", "rev"),
      agentNodeId("qa", "qa"),
      agentNodeId(NO_SQUAD, "solo"),
    ]);
    expect(agents[0]).toMatchObject({ leader: true, state: "idle" });
    expect(agents[1]).toMatchObject({ running: 1, state: "running", current: { id: "r5" } });
    expect(agents[4]).toMatchObject({ state: "failed" });
  });

  it("links who asked, who handed to whom, and where the work ended up", () => {
    const model = buildFlowModel(story(), "agents");
    expect(edge(model, requesterNodeId("ann"), agentNodeId("dev", "lead"))).toMatchObject({ kind: "assign", issues: ["feat"] });
    // Two issues travelled leader → developer; the one still running wins the state.
    expect(edge(model, agentNodeId("dev", "lead"), agentNodeId("dev", "dev"))).toMatchObject({
      kind: "handoff",
      state: "running",
      issues: ["api", "ui"],
      handoffs: 2,
    });
    expect(edge(model, agentNodeId("dev", "rev"), agentNodeId("qa", "qa"))).toMatchObject({ kind: "handoff", handoffs: 1 });
    expect(edge(model, agentNodeId("qa", "qa"), outcomeNodeId("done"))).toMatchObject({ kind: "outcome", issues: ["api"] });
    expect(edge(model, agentNodeId(NO_SQUAD, "solo"), outcomeNodeId("attention"))).toMatchObject({ state: "failed" });
    // A run another agent handed over is not also the requester's.
    expect(edge(model, requesterNodeId("ann"), agentNodeId("dev", "dev"))).toBeUndefined();
  });

  it("keeps an upstream that is older than the snapshot, in the squad it ran for", () => {
    const upstream = (squad: string | null | undefined) =>
      indexCollaboration(
        snapshot([issue("a")], [run("r2", "qa", "a", { squad_id: "qa", sources: [{ ...from("gone", "rev"), squad_id: squad }] })]),
      );
    // The source says the reviewer ran for the dev squad.
    const named = buildFlowModel(upstream("dev"), "agents");
    expect(named.nodes.find((node) => node.id === agentNodeId("dev", "rev"))).toMatchObject({ runs: [], state: "idle" });
    expect(edge(named, agentNodeId("dev", "rev"), agentNodeId("qa", "qa"))).toMatchObject({ kind: "handoff", handoffs: 1 });
    expect(edge(buildFlowModel(upstream("dev"), "squads"), squadNodeId("dev"), squadNodeId("qa"))).toMatchObject({ handoffs: 1 });
    // Null is outside any squad; only a server that says nothing leaves the
    // downstream run's squad to stand in.
    expect(buildFlowModel(upstream(null), "agents").nodes.some((node) => node.id === agentNodeId(NO_SQUAD, "rev"))).toBe(true);
    expect(buildFlowModel(upstream(undefined), "agents").nodes.some((node) => node.id === agentNodeId("qa", "rev"))).toBe(true);
  });

  it("stops reading a failure as one once a later run made it good", () => {
    const index = indexCollaboration(
      snapshot(
        [issue("a", { status_category: "done" })],
        [run("r1", "lead", "a"), run("r2", "dev", "a", { status: "failed", sources: [from("r1", "lead")] }), run("r3", "rev", "a", { sources: [from("r1", "lead")] })],
      ),
    );
    const model = buildFlowModel(index, "agents");
    // The developer's newest run failed, and the issue is done: it is history.
    expect(model.nodes.find((node) => node.id === agentNodeId("dev", "dev"))).toMatchObject({ state: "idle" });
    expect(edge(model, agentNodeId("dev", "lead"), agentNodeId("dev", "dev"))).toMatchObject({ state: "done" });
    // The count of failed runs is still there to be read.
    expect(buildTaskRows(index)[0]).toMatchObject({ failedRuns: 1, standing: "done" });
  });

  it("shows a failure nothing picked up, on its agent and its edge, while another agent still runs the issue", () => {
    const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00Z`;
    const index = indexCollaboration(
      snapshot(
        [issue("a")],
        [
          run("r1", "lead", "a", { created_at: at(0), started_at: at(0), completed_at: at(1) }),
          run("dev", "dev", "a", { status: "failed", created_at: at(1), started_at: at(1), completed_at: at(5), sources: [from("r1", "lead")] }),
          run("rev", "rev", "a", { status: "running", created_at: at(2), started_at: at(2), completed_at: null, sources: [from("r1", "lead")] }),
        ],
      ),
    );
    const model = buildFlowModel(index, "agents");
    expect(model.nodes.find((node) => node.id === agentNodeId("dev", "dev"))).toMatchObject({ state: "failed" });
    expect(edge(model, agentNodeId("dev", "lead"), agentNodeId("dev", "dev"))).toMatchObject({ state: "failed" });
    expect(edge(model, agentNodeId("dev", "lead"), agentNodeId("dev", "rev"))).toMatchObject({ state: "running" });
  });

  // Two agents ran the issue side by side: the one started first failed last.
  it("draws the attention outcome from the failure still standing, not from the last run created", () => {
    const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00Z`;
    const index = indexCollaboration(
      snapshot(
        [issue("a")],
        [
          run("slow", "dev", "a", { status: "failed", created_at: at(2), started_at: at(2), completed_at: at(30) }),
          run("quick", "rev", "a", { created_at: at(3), started_at: at(3), completed_at: at(10) }),
        ],
      ),
    );
    expect(index.outcomeByIssue.get("a")).toBe("attention");
    const model = buildFlowModel(index, "agents");
    expect(edge(model, agentNodeId("dev", "dev"), outcomeNodeId("attention"))).toMatchObject({ kind: "outcome", state: "failed" });
    expect(edge(model, agentNodeId("dev", "rev"), outcomeNodeId("attention"))).toBeUndefined();
  });

  it("keeps an edge running for an older run still going, however many newer ones finished", () => {
    // One comment woke two agents of the squad: the later run is done, the
    // earlier one is still going.
    const index = indexCollaboration(
      snapshot(
        [issue("a")],
        [run("slow", "dev", "a", { status: "running", completed_at: null }), run("quick", "rev", "a")],
      ),
    );
    expect(edge(buildFlowModel(index, "squads"), requesterNodeId("ann"), squadNodeId("dev"))).toMatchObject({ state: "running" });
  });

  it("leaves a cancelled issue off its requester's node", () => {
    const index = indexCollaboration(
      snapshot([issue("gone", { status_category: "cancelled" }), issue("kept")], [run("r1", "dev", "gone"), run("r2", "dev", "kept")]),
    );
    const model = buildFlowModel(index, "agents");
    const requester = model.nodes.find((node) => node.id === requesterNodeId("ann"))!;
    expect(requester.kind === "requester" && requester.issues.map((entry) => entry.id)).toEqual(["kept"]);
    expect(edge(model, requesterNodeId("ann"), agentNodeId("dev", "dev"))).toMatchObject({ issues: ["kept"] });
  });

  it("does not light the lines a cancelled issue travelled for whoever asked for it", () => {
    const index = indexCollaboration(
      snapshot(
        [issue("gone", { status_category: "cancelled" }), issue("kept")],
        [run("r1", "lead", "kept"), run("r2", "lead", "gone"), run("r3", "rev", "gone", { sources: [from("r2", "lead")] })],
      ),
    );
    const model = buildFlowModel(index, "agents");
    const handed = edge(model, agentNodeId("dev", "lead"), agentNodeId("dev", "rev"))!;
    expect(handed.issues).toEqual(["gone"]);
    const lit = flowLit(model, index, requesterNodeId("ann"));
    expect(lit.edges.has(handed.id)).toBe(false);
    expect(lit.nodes.has(agentNodeId("dev", "rev"))).toBe(false);
    expect(lit.nodes.has(agentNodeId("dev", "lead"))).toBe(true);
  });

  it("takes the leader from the squad when it is known, however long ago the leader ran", () => {
    const index = indexCollaboration(snapshot([issue("a")], [run("r", "amy", "a"), run("r2", "bob", "a")]));
    const inferred = buildFlowModel(index, "agents");
    expect(inferred.nodes.filter((node) => node.kind === "agent" && node.leader)).toEqual([]);
    const known = buildFlowModel(index, "agents", { leaderOf: () => "bob" });
    const agents = known.nodes.filter((node): node is FlowAgentNode => node.kind === "agent");
    expect(agents.map((node) => [node.agentId, node.leader])).toEqual([
      ["bob", true],
      ["amy", false],
    ]);
  });

  it("lights a requester's node for trouble on an issue that was handed on", () => {
    const index = indexCollaboration(
      snapshot(
        [issue("top"), issue("sub", { parent_issue_id: "top", root_issue_id: "top", creator_type: "agent", creator_id: "bot" })],
        [run("r1", "lead", "top"), run("r2", "dev", "sub", { status: "failed", sources: [from("r1", "lead")] })],
      ),
    );
    const requester = buildFlowModel(index, "agents").nodes.find((node) => node.id === requesterNodeId("ann"))!;
    expect(requester).toMatchObject({ state: "failed" });
    expect(requester.kind === "requester" && requester.issues.map((entry) => entry.id)).toEqual(["top", "sub"]);
  });

  it("keeps a restricted run in its agent's count and off every issue", () => {
    // Its issue id is a visible issue's, to prove the flag is what keeps it off.
    const index = indexCollaboration(
      snapshot(
        [issue("a", { creator_id: "ann" })],
        [
          run("r1", "lead", "a", { restricted: true, status: "failed" }),
          run("r2", "dev", "a", { restricted: true, status: "running", sources: [from("r1", "lead")] }),
        ],
      ),
    );
    expect(index.runsByIssue.has("a")).toBe(false);
    expect(index.stateByIssue.get("a")).toBe("idle");
    const model = buildFlowModel(index, "agents");
    expect(model.nodes.find((node) => node.id === agentNodeId("dev", "dev"))).toMatchObject({ running: 1 });
    // The handoff is drawn, named for no issue; nobody is shown asking for it.
    expect(model.edges).toHaveLength(1);
    expect(model.edges[0]).toMatchObject({ kind: "handoff", issues: ["restricted"] });
    expect(model.nodes.some((node) => node.kind === "requester")).toBe(false);
  });

  it("orders agents by name when names are known", () => {
    const names: Record<string, string> = { dev: "Zed", rev: "Amy", lead: "Lee" };
    const model = buildFlowModel(story(), "agents", { nameOf: (_type, id) => names[id] ?? id });
    const inDev = model.nodes.filter((node): node is FlowAgentNode => node.kind === "agent" && node.squadId === "dev");
    expect(inDev.map((node) => node.agentId)).toEqual(["lead", "rev", "dev"]);
  });
});

describe("buildFlowModel: squads", () => {
  it("folds each squad's agents into one node and keeps only the hand-offs between squads", () => {
    const model = buildFlowModel(story(), "squads");
    expect(model.groups).toEqual([]);
    const squads = model.nodes.filter((node): node is FlowSquadNode => node.kind === "squad");
    expect(squads.map((node) => node.squadId)).toEqual(["dev", "qa", NO_SQUAD]);
    expect(squads[0]).toMatchObject({
      agents: ["dev", "lead", "rev"],
      running: 1,
      state: "running",
      // The feature and its open sub-issue; the finished one is not in hand.
      open: 2,
      attention: 0,
      failedRuns: 0,
      // Leader to developer twice, developer to reviewer once.
      internalHandoffs: 3,
    });
    expect(squads[2]).toMatchObject({ squadId: NO_SQUAD, attention: 1, failedRuns: 1, state: "failed" });

    expect(squads[0]!.runs).toHaveLength(4);

    expect(edge(model, squadNodeId("dev"), squadNodeId("qa"))).toMatchObject({ kind: "handoff", issues: ["api"], handoffs: 1 });
    expect(model.edges.filter((entry) => entry.kind === "handoff")).toHaveLength(1);
    expect(edge(model, requesterNodeId("ann"), squadNodeId("dev"))).toMatchObject({ kind: "assign", issues: ["feat"] });
    expect(edge(model, requesterNodeId("bob"), squadNodeId(NO_SQUAD))).toMatchObject({ state: "failed" });
    expect(edge(model, squadNodeId("qa"), outcomeNodeId("done"))).toBeDefined();
  });

  it("reads the squad whose failure still stands as failed, not the one that ran last", () => {
    const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00Z`;
    const index = indexCollaboration(
      snapshot(
        [issue("a"), issue("b")],
        [
          run("slow", "dev", "a", { status: "failed", created_at: at(2), started_at: at(2), completed_at: at(30) }),
          run("quick", "qa", "a", { squad_id: "qa", created_at: at(3), started_at: at(3), completed_at: at(10) }),
          // The dev squad's newest run went well, so only the issue speaks for it.
          run("other", "rev", "b", { created_at: at(4), started_at: at(4), completed_at: at(5) }),
        ],
      ),
    );
    const model = buildFlowModel(index, "squads");
    const squads = model.nodes.filter((node): node is FlowSquadNode => node.kind === "squad");
    expect(squads.map((node) => [node.squadId, node.state, node.attention])).toEqual([
      ["dev", "failed", 1],
      ["qa", "idle", 1],
    ]);
    expect(edge(model, squadNodeId("dev"), outcomeNodeId("attention"))).toBeDefined();
    expect(edge(model, squadNodeId("qa"), outcomeNodeId("attention"))).toBeUndefined();
  });

  it("reads a squad as failed only for trouble it was the last to run on", () => {
    // The dev squad delivered and handed over; the QA squad's run failed.
    const index = indexCollaboration(
      snapshot([issue("a")], [run("r1", "dev", "a"), run("r2", "qa", "a", { squad_id: "qa", status: "failed", sources: [from("r1", "dev")] })]),
    );
    const squads = buildFlowModel(index, "squads").nodes.filter((node): node is FlowSquadNode => node.kind === "squad");
    expect(squads.map((node) => [node.squadId, node.state, node.attention])).toEqual([
      ["dev", "idle", 1],
      ["qa", "failed", 1],
    ]);
  });
});

describe("flowLit", () => {
  it("lights everything with nothing picked, and a picked worker's neighbours otherwise", () => {
    const index = story();
    const model = buildFlowModel(index, "squads");
    expect(flowLit(model, index, null).nodes.size).toBe(model.nodes.length);

    const lit = flowLit(model, index, squadNodeId("qa"));
    expect([...lit.nodes].sort()).toEqual([outcomeNodeId("done"), squadNodeId("dev"), squadNodeId("qa")].sort());
    expect(lit.edges.size).toBe(2);
    // A pick that left the window reads as no pick.
    expect(flowLit(model, index, "squad:gone").nodes.size).toBe(model.nodes.length);
  });

  it("lights the whole path of a requester's work, and of the work behind an outcome", () => {
    const index = story();
    const model = buildFlowModel(index, "agents");
    const ann = flowLit(model, index, requesterNodeId("ann"));
    // Everything the feature and its sub-issues travelled, and none of Bob's bug.
    expect(ann.nodes.has(agentNodeId("qa", "qa"))).toBe(true);
    expect(ann.nodes.has(outcomeNodeId("done"))).toBe(true);
    expect(ann.nodes.has(agentNodeId(NO_SQUAD, "solo"))).toBe(false);

    const done = flowLit(model, index, outcomeNodeId("done"));
    // The finished sub-issue went leader, developer, reviewer, QA.
    expect(done.nodes.has(agentNodeId("dev", "lead"))).toBe(true);
    expect(done.nodes.has(agentNodeId("dev", "rev"))).toBe(true);
    expect(done.nodes.has(requesterNodeId("bob"))).toBe(false);
  });
});

describe("buildTaskRows", () => {
  it("groups issues under their top-level issue and counts what moved them", () => {
    const rows = buildTaskRows(story());
    // The bug needs someone; the feature is only running.
    expect(rows.map((row) => row.id)).toEqual(["bug", "feat"]);
    expect(rows[1]).toMatchObject({
      standing: "running",
      // The cancelled sub-issue is not counted.
      subIssues: 2,
      subIssuesDone: 1,
      agents: ["lead", "dev", "rev", "qa"],
      handoffs: 4,
      failedRuns: 0,
      running: 1,
      requester: "ann",
    });
    expect(rows[1]!.runs.map((entry) => entry.id)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    // Four finished runs of 40 seconds each, and one running for 54 minutes 50 seconds.
    expect(rows[1]!.runMs).toBe((4 * 40 + 54 * 60 + 50) * 1000);
    expect(rows[0]).toMatchObject({ standing: "attention", attention: 1, subIssues: 0, failedRuns: 1, requester: "bob" });
  });

  it("puts what waits on a person first, then what moves, then the backlog, then what is done", () => {
    const index = indexCollaboration(
      snapshot(
        [
          issue("done", { status_category: "done" }),
          issue("backlog", { assignee_type: "squad" }),
          issue("ran"),
          issue("queued"),
          issue("review", { status_category: "in_review" }),
          issue("blocked", { status_category: "blocked" }),
        ],
        [
          run("r1", "dev", "done"),
          run("r2", "dev", "ran"),
          run("r3", "dev", "queued", { status: "queued", started_at: null, completed_at: null }),
          run("r4", "dev", "review"),
          run("r5", "dev", "blocked"),
        ],
      ),
    );
    expect(buildTaskRows(index).map((row) => [row.id, row.standing])).toEqual([
      ["blocked", "attention"],
      ["review", "review"],
      ["queued", "queued"],
      ["ran", "idle"],
      ["backlog", "backlog"],
      ["done", "done"],
    ]);
  });

  it("keeps a finished or cancelled issue as a row while something under it waits on someone", () => {
    const tree = (top: string, sub: Partial<CollaborationIssue>) =>
      buildTaskRows(
        indexCollaboration(
          snapshot([issue("top", { status_category: top }), issue("sub", { parent_issue_id: "top", root_issue_id: "top", ...sub })], []),
        ),
      );
    expect(tree("done", { status_category: "blocked", assignee_type: "agent" })).toMatchObject([{ id: "top", standing: "attention" }]);
    expect(tree("cancelled", { status_category: "in_review", assignee_type: "squad" })).toMatchObject([{ id: "top", standing: "review" }]);
    // With nothing waiting, a closed tree nobody ran on has nothing to show.
    expect(tree("done", { status_category: "done" })).toEqual([]);
  });

  it("keeps a cancelled issue as a row while something under it still runs", () => {
    const tree = (runs: CollaborationRun[]) =>
      buildTaskRows(
        indexCollaboration(
          snapshot(
            [issue("top", { status_category: "cancelled" }), issue("sub", { parent_issue_id: "top", root_issue_id: "top" })],
            runs,
          ),
        ),
      );
    expect(tree([])).toEqual([]);
    const rows = tree([run("r", "dev", "sub", { status: "running", completed_at: null })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "top", standing: "running", requester: "ann" });
  });

  it("orders two runs created in the same second the same way whatever order the issues come in", () => {
    const at = { created_at: "2026-12-01T10:00:00Z" };
    const rows = (order: string[]) =>
      buildTaskRows(
        indexCollaboration(
          snapshot(
            order.map((id) => issue(id, id === "top" ? {} : { parent_issue_id: "top", root_issue_id: "top" })),
            [run("rb", "bob", "b", at), run("ra", "amy", "a", at)],
          ),
        ),
      )[0]!;
    expect(rows(["top", "a", "b"]).agents).toEqual(rows(["top", "b", "a"]).agents);
    expect(rows(["top", "a", "b"]).runs.map((entry) => entry.id)).toEqual(["ra", "rb"]);
  });

  it("lists an open issue nobody has run on, and drops a finished one", () => {
    const index = indexCollaboration(snapshot([issue("open"), issue("closed", { status_category: "done" })], []));
    const rows = buildTaskRows(index);
    expect(rows.map((row) => row.id)).toEqual(["open"]);
    expect(rows[0]).toMatchObject({ standing: "backlog", runs: [], runMs: 0, lastActivity: "2026-12-01T09:00:00Z" });
  });

  it("makes each topmost issue on hand its own row when the issue above them is not", () => {
    // Two siblings whose parent the viewer may not see, in either order.
    const rows = (order: string[]) =>
      buildTaskRows(
        indexCollaboration(
          snapshot(
            order.map((id) => issue(id, { parent_issue_id: "hidden", root_issue_id: "hidden" })),
            [run("r1", "dev", "one"), run("r2", "dev", "two")],
          ),
        ),
      );
    for (const order of [
      ["one", "two"],
      ["two", "one"],
    ]) {
      expect(rows(order).map((row) => [row.id, row.subIssues]).sort()).toEqual([
        ["one", 0],
        ["two", 0],
      ]);
    }
  });
});

describe("buildTaskTimeline", () => {
  const feature = () => buildTaskRows(story()).find((row) => row.id === "feat")!;

  it("places runs on a real time axis, one lane per agent, and links the handoffs", () => {
    const timeline = buildTaskTimeline(feature(), "2026-12-01T11:00:00Z")!;
    expect(timeline.lanes).toEqual(["lead", "dev", "rev", "qa"]);
    expect(timeline.from).toBe("2026-12-01T10:01:00Z");
    // The run still going ends now.
    expect(timeline.to).toBe("2026-12-01T11:00:00Z");
    const first = timeline.bars[0]!;
    expect(first).toMatchObject({ lane: 0, queuedAt: 0, state: "done", runMs: 40_000, waitMs: 10_000 });
    // Queued for 10 seconds, then 40 seconds of running, on a 59-minute span.
    expect(first.start).toBeCloseTo(10 / (59 * 60), 5);
    expect(first.end - first.start).toBeCloseTo(40 / (59 * 60), 5);
    const running = timeline.bars.find((bar) => bar.run.id === "r5")!;
    expect(running.end).toBeCloseTo(1, 5);
    expect(timeline.links.map((link) => link.id)).toEqual(["r1>r2", "r2>r3", "r3>r4", "r1>r5"]);
    expect(timeline.links[0]).toMatchObject({ from: { lane: 0 }, to: { lane: 1 } });
  });

  it("draws a run that never started as all wait, and a queue as wait up to now", () => {
    const index = indexCollaboration(
      snapshot(
        [issue("a")],
        [
          run("r1", "dev", "a", { created_at: "2026-12-01T10:00:00Z", started_at: "2026-12-01T10:30:00Z", completed_at: "2026-12-01T10:32:00Z" }),
          run("r2", "qa", "a", { status: "queued", created_at: "2026-12-01T10:32:00Z", started_at: null, completed_at: null }),
        ],
      ),
    );
    const timeline = buildTaskTimeline(buildTaskRows(index)[0]!, "2026-12-01T11:00:00Z")!;
    // Half an hour in the queue is not half an hour of work.
    expect(timeline.bars[0]).toMatchObject({ runMs: 2 * 60_000, waitMs: 30 * 60_000 });
    expect(timeline.bars[0]!.start).toBeCloseTo(0.5, 5);
    const queued = timeline.bars[1]!;
    expect(queued).toMatchObject({ runMs: 0, waitMs: 28 * 60_000 });
    expect(queued.start).toBe(queued.end);
    expect(queued.end).toBe(1);
  });

  it("draws a run that ended without ever starting as wait, not as work", () => {
    const index = indexCollaboration(
      snapshot(
        [issue("a")],
        [
          run("r1", "dev", "a", { status: "failed", created_at: "2026-12-01T07:00:00Z", started_at: null, completed_at: "2026-12-01T10:00:00Z" }),
          run("r2", "dev", "a", { created_at: "2026-12-01T10:00:00Z", started_at: "2026-12-01T10:00:00Z", completed_at: "2026-12-01T10:04:00Z" }),
        ],
      ),
    );
    const never = buildTaskTimeline(buildTaskRows(index)[0]!, "2026-12-01T11:00:00Z")!.bars[0]!;
    expect(never).toMatchObject({ runMs: 0, waitMs: 3 * 60 * 60_000, state: "failed" });
    expect(never.start).toBe(never.end);
    expect(never.queuedAt).toBe(0);
  });

  it("links a retried handoff once per run, and places nothing off the axis for a time it cannot read", () => {
    const index = indexCollaboration(
      snapshot(
        [issue("a")],
        [
          run("r1", "lead", "a"),
          run("r2", "dev", "a", { sources: [from("r1", "lead"), { ...from("r1", "lead"), via: "coalesced" }], completed_at: "soon" }),
        ],
      ),
    );
    const timeline = buildTaskTimeline(buildTaskRows(index)[0]!, "2026-12-01T11:00:00Z")!;
    expect(timeline.links).toHaveLength(1);
    for (const bar of timeline.bars) {
      for (const at of [bar.queuedAt, bar.start, bar.end]) expect(at >= 0 && at <= 1).toBe(true);
    }
  });

  it("has nothing to draw for a task nobody has run on", () => {
    const row = buildTaskRows(indexCollaboration(snapshot([issue("open")], [])))[0]!;
    expect(buildTaskTimeline(row, "2026-12-01T11:00:00Z")).toBeNull();
  });
});
