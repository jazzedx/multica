// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Issue } from "@multica/core/types";
import { deriveMyWorkRowRelations } from "./row-relations";
import type { IssueRelationContext } from "./filter";

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "i-1",
    workspace_id: "ws-1",
    number: 1,
    identifier: "MUL-1",
    title: "Test",
    description: null,
    status: "todo",
    priority: "medium",
    assignee_type: null,
    assignee_id: null,
    creator_type: "member",
    creator_id: "someone-else",
    requester_id: null,
    parent_issue_id: null,
    project_id: null,
    position: 0,
    stage: null,
    start_date: null,
    due_date: null,
    metadata: {},
    properties: {},
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-01T00:00:00Z",
    ...overrides,
  } as Issue;
}

const context: IssueRelationContext = {
  userId: "me",
  myAgentIds: new Set(["my-agent"]),
  mySquadIds: new Set(["my-squad"]),
};

describe("deriveMyWorkRowRelations", () => {
  it("returns null without a relation context", () => {
    expect(deriveMyWorkRowRelations(makeIssue(), undefined)).toBeNull();
  });

  it("returns null when no relation matches", () => {
    expect(deriveMyWorkRowRelations(makeIssue(), context)).toBeNull();
  });

  it("orders relations assigned > created > my_agents and keeps extras", () => {
    const both = makeIssue({
      assignee_type: "member",
      assignee_id: "me",
      creator_type: "member",
      creator_id: "me",
    });
    expect(deriveMyWorkRowRelations(both, context)).toEqual({
      primary: "assigned",
      extras: ["created"],
    });

    const created = makeIssue({ creator_type: "member", creator_id: "me" });
    expect(deriveMyWorkRowRelations(created, context)).toEqual({
      primary: "created",
      extras: [],
    });

    const agent = makeIssue({ assignee_type: "agent", assignee_id: "my-agent" });
    expect(deriveMyWorkRowRelations(agent, context)).toEqual({
      primary: "my_agents",
      extras: [],
    });
  });

  it("counts a squad led by my agent as my_agents", () => {
    const squad = makeIssue({ assignee_type: "squad", assignee_id: "my-squad" });
    expect(deriveMyWorkRowRelations(squad, context)).toEqual({
      primary: "my_agents",
      extras: [],
    });
  });

  it("matches a delegated task by its requester", () => {
    const delegated = makeIssue({
      creator_type: "agent",
      creator_id: "some-agent",
      requester_id: "me",
      assignee_type: "agent",
      assignee_id: "my-agent",
    });
    expect(deriveMyWorkRowRelations(delegated, context)).toEqual({
      primary: "created",
      extras: ["my_agents"],
    });
  });

  it("does not match a null or unknown requester", () => {
    expect(
      deriveMyWorkRowRelations(
        makeIssue({ creator_type: "agent", creator_id: "some-agent", requester_id: null }),
        context,
      ),
    ).toBeNull();
  });
});
