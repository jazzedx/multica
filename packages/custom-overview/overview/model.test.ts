// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Agent, Issue, Squad, SquadMember } from "@multica/core/types";
import { buildWorkspaceOverview } from "./model";

const NOW = "2026-11-27T00:00:00Z";

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    workspace_id: "ws-1",
    runtime_id: "runtime-1",
    name: id,
    description: "",
    instructions: "",
    avatar_url: null,
    runtime_mode: "local",
    runtime_config: {},
    custom_args: [],
    visibility: "workspace",
    permission_mode: "public_to",
    invocation_targets: [{ target_type: "workspace", target_id: null }],
    status: "idle",
    max_concurrent_tasks: 1,
    model: "",
    owner_id: "user-1",
    skills: [],
    created_at: NOW,
    updated_at: NOW,
    archived_at: null,
    archived_by: null,
    ...overrides,
  };
}

function squad(id: string, leaderId: string, overrides: Partial<Squad> = {}): Squad {
  return {
    id,
    workspace_id: "ws-1",
    name: id,
    description: "",
    instructions: "",
    avatar_url: null,
    leader_id: leaderId,
    creator_id: "user-1",
    created_at: NOW,
    updated_at: NOW,
    archived_at: null,
    archived_by: null,
    ...overrides,
  };
}

function member(squadId: string, agentId: string, id = `${squadId}:${agentId}`): SquadMember {
  return {
    id,
    squad_id: squadId,
    member_type: "agent",
    member_id: agentId,
    role: "member",
    created_at: NOW,
  };
}

function issue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    workspace_id: "ws-1",
    number: 1,
    identifier: id,
    title: id,
    description: null,
    status: "todo",
    priority: "none",
    assignee_type: null,
    assignee_id: null,
    creator_type: "member",
    creator_id: "user-1",
    parent_issue_id: null,
    project_id: null,
    position: 0,
    stage: null,
    start_date: null,
    due_date: null,
    metadata: {},
    properties: {},
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

describe("buildWorkspaceOverview", () => {
  it("counts an issue once when a squad leader is also listed as a member", () => {
    const result = buildWorkspaceOverview(
      [issue("issue-1", { assignee_type: "agent", assignee_id: "leader" })],
      [squad("squad-1", "leader")],
      [agent("leader"), agent("member")],
      {
        "squad-1": [
          member("squad-1", "leader", "membership-1"),
          member("squad-1", "member", "membership-2"),
        ],
      },
    );

    expect(result.squads[0]?.issueIds).toEqual(["issue-1"]);
    expect(result.squads[0]?.counts.total).toBe(1);
  });

  it("maps squad-assigned issues to the squad leader for agent execution and collaboration", () => {
    const result = buildWorkspaceOverview(
      [issue("issue-1", { assignee_type: "squad", assignee_id: "squad-1" })],
      [squad("squad-1", "leader")],
      [agent("leader"), agent("member")],
      { "squad-1": [member("squad-1", "member")] },
    );

    expect(result.squads[0]?.counts.total).toBe(1);
    expect(result.agents.find((item) => item.agent.id === "leader")?.issueCount).toBe(1);
    expect(result.agents.find((item) => item.agent.id === "member")?.issueCount).toBe(0);
  });

  it("derives delegation edges from parent and child assignees", () => {
    const result = buildWorkspaceOverview(
      [
        issue("parent", { assignee_type: "agent", assignee_id: "planner" }),
        issue("child", {
          assignee_type: "agent",
          assignee_id: "builder",
          parent_issue_id: "parent",
        }),
      ],
      [],
      [agent("planner"), agent("builder")],
      {},
    );

    expect(result.edges).toEqual([
      {
        sourceId: "builder",
        targetId: "planner",
        count: 1,
        issueIds: ["child"],
        kinds: ["delegation"],
      },
    ]);
  });

  it("derives dependency edges from blockers and merges both relation kinds", () => {
    const blocker = issue("blocker", { assignee_type: "agent", assignee_id: "planner" });
    const result = buildWorkspaceOverview(
      [
        blocker,
        issue("blocked", {
          assignee_type: "agent",
          assignee_id: "builder",
          parent_issue_id: "blocker",
          blocked_by: [{
            id: blocker.id,
            identifier: blocker.identifier,
            title: blocker.title,
            status: blocker.status,
            via: "manual",
            closed: false,
          }],
        }),
      ],
      [],
      [agent("planner"), agent("builder")],
      {},
    );

    expect(result.edges).toHaveLength(1);
    expect(result.edges[0]).toMatchObject({
      sourceId: "builder",
      targetId: "planner",
      count: 2,
      issueIds: ["blocked"],
      kinds: ["delegation", "dependency"],
    });
  });

  it("excludes closed issues from the completion denominator", () => {
    const result = buildWorkspaceOverview(
      [
        issue("done", { status: "done", assignee_type: "agent", assignee_id: "leader" }),
        issue("closed", { status: "cancelled", assignee_type: "agent", assignee_id: "leader" }),
        issue("started", { status: "in_progress", assignee_type: "agent", assignee_id: "leader" }),
        issue("open", { status: "todo", assignee_type: "agent", assignee_id: "leader" }),
      ],
      [squad("squad-1", "leader")],
      [agent("leader")],
      {},
    );

    expect(result.squads[0]?.counts).toMatchObject({ total: 4, done: 1, closed: 1, started: 1, unstarted: 1 });
    expect(result.squads[0]?.completion).toBe(33);
    expect(result.summary.completion).toBe(33);
  });

  it("excludes archived agents and squads, including archived squad leaders", () => {
    const result = buildWorkspaceOverview(
      [
        issue("archived-agent", { assignee_type: "agent", assignee_id: "archived" }),
        issue("archived-squad", { assignee_type: "squad", assignee_id: "archived-squad" }),
        issue("active", { assignee_type: "agent", assignee_id: "active" }),
      ],
      [
        squad("live-squad", "archived"),
        squad("archived-squad", "archived", { archived_at: NOW }),
      ],
      [agent("active"), agent("archived", { archived_at: NOW })],
      { "live-squad": [member("live-squad", "active")] },
    );

    expect(result.agents.map((item) => item.agent.id)).toEqual(["active"]);
    expect(result.squads.map((item) => item.squad.id)).toEqual(["live-squad"]);
    expect(result.squads[0]?.issueIds).toEqual(["active"]);
    expect(result.edges).toEqual([]);
  });
});
