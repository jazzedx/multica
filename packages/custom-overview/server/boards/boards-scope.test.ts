// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseBoardsScope, sessionCookieValue } from "./config";
import { viewerGraph } from "./build-graph";
import { boardGraphSchema } from "../../graph-data";
import { buildCollab } from "./build-collab";
import { buildSquads } from "./build-squads";
import { mergeRawWorkspaces, type RawWorkspace } from "./workspace";

function workspace(id: string, issueId: string): RawWorkspace {
  return {
    workspaceId: id,
    members: [{ id: `${id}-member`, user_id: "u1", name: "Member", created_at: "2026-01-01T00:00:00Z" }],
    agents: [{ id: `${id}-agent`, name: "Agent", created_at: "2026-01-01T00:00:00Z" }],
    squads: [],
    squadMembers: new Map([[`${id}-squad`, [{ member_id: `${id}-member` }]]]),
    projects: [],
    autopilots: [{ name: `${id}-autopilot` }],
    issues: [
      {
        id: issueId,
        number: 1,
        identifier: `${id}-1`,
        title: "Issue",
        status: "todo",
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
    timelines: new Map([
      [issueId, [{ id: `${id}-event`, type: "created", created_at: "2026-01-01T00:00:00Z" }]],
    ]),
    runs: new Map([
      [
        `${id}-run`,
        {
          id: `${id}-run`,
          agent_id: `${id}-agent`,
          status: "completed",
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
    ]),
    generatedAt: new Date(`2026-01-0${id === "a" ? 1 : 2}T00:00:00Z`),
    warnings: [`${id} warning`],
  };
}

describe("board scope", () => {
  it("keeps workspace context when identifiers collide and strips text unrelated to the graph", () => {
    const first = workspace("a", "i1"),
      second = workspace("b", "i2");
    second.issues[0]!.identifier = "a-1";
    first.issues[0]!.assignee_id = "a-member";
    second.issues[0]!.assignee_id = "a-agent";
    first.timelines.set("i1", [
      {
        id: "e",
        actor_id: "a-member",
        type: "activity",
        action: "assignee_changed",
        content: "private body",
        details: { to_id: "a-agent", secret: "private detail" },
        created_at: "2026-04-11",
      },
    ]);
    const data = boardGraphSchema.parse(
      viewerGraph(
        [first, second].map((raw) => ({
          raw,
          workspace: { id: raw.workspaceId!, name: raw.workspaceId!, slug: raw.workspaceId },
        })),
      ),
    );
    expect(data.actors.filter((a) => a.kind === "member")).toHaveLength(1);
    expect(data.tasks.map((i) => [i.workspace, i.id, i.owner])).toEqual([
      ["a", "i1", "u1"],
      ["b", "i2", undefined],
    ]);
    expect(data.events.at(-1)).toMatchObject({ kind: "assigned", from: "u1", to: "a-agent" });
    expect(JSON.stringify(data)).not.toContain("private");
  });

  it("requires a visible prior run by another agent for a delegation", () => {
    const raw = workspace("a", "i1");
    raw.agents.push({ id: "b-agent", name: "Second", created_at: "2026-02-01" });
    raw.runs.get("a-run")!.issue_id = "i1";
    for (const [id, agent, source, issue] of [
      ["self", "a-agent", "a-run", "i1"],
      ["hidden", "a-agent", "a-run", "private"],
      ["external", "b-agent", "hidden", "i1"],
      ["handoff", "b-agent", "a-run", "i1"],
      ["missing", "a-agent", "private", "i1"],
    ] as const)
      raw.runs.set(id, {
        id,
        agent_id: agent,
        issue_id: issue,
        attribution: { delegated_from_task_id: source },
        status: "completed",
        created_at: "2026-02-05",
        error: "private failure",
      });
    const graph = viewerGraph([{ raw }]);
    expect(graph.events.filter((e) => e.kind === "delegated")).toEqual([
      expect.objectContaining({ issue: "i1", from: "a-agent", to: "b-agent" }),
    ]);
    expect(JSON.stringify(graph)).not.toContain("private");
    expect(boardGraphSchema.safeParse({ ...graph, events: [{ kind: "bogus" }] }).success).toBe(false);
    expect(boardGraphSchema.safeParse({ ...graph, tasks: [{}] }).success).toBe(false);
    expect(
      boardGraphSchema.parse({ ...graph, actors: [{ kind: "agent", id: "1", name: 4 }] }).actors[0],
    ).toEqual({
      kind: "agent",
      id: "1",
      name: "",
      archived: false,
    });
  });

  it("parses only the global scope explicitly", () => {
    expect(parseBoardsScope("global")).toBe("global");
    expect(parseBoardsScope("workspace")).toBe("workspace");
    expect(parseBoardsScope(null)).toBe("workspace");
  });

  it("selects an accessible squad by ID after sorting, never by name", () => {
    const raw = workspace("qa", "i1");
    raw.squads = [
      { id: "later", name: "Delivery", created_at: "2026-01-02T00:00:00Z" },
      { id: "first", name: "Delivery", created_at: "2026-01-01T00:00:00Z" },
    ];
    const target = (id?: string) => buildSquads(raw, raw.generatedAt, id).meta.selected_squad_index;
    expect(target("first")).toBe(0);
    expect(target("later")).toBe(1);
    expect(target("inaccessible")).toBe(-1);
    expect(target()).toBeUndefined();
  });

  it("extracts the session cookie from a cookie header", () => {
    expect(sessionCookieValue("theme=dark; multica_auth=abc123; other=x")).toBe("abc123");
    expect(sessionCookieValue("theme=dark")).toBeNull();
  });

  it("keeps equal issue numbers distinct while joining every membership alias to the same person", () => {
    const a = workspace("a", "first");
    const b = workspace("b", "second");
    a.issues[0]!.assignee_id = "a-member";
    b.issues[0]!.assignee_id = "b-member";
    a.issues[0]!.assignee_type = b.issues[0]!.assignee_type = "member";
    b.issues[0]!.parent_issue_id = "first";
    const raw = mergeRawWorkspaces([a, b]);
    const agents = buildCollab(raw, raw.generatedAt);
    const squads = buildSquads(raw, raw.generatedAt);
    expect(agents.members).toHaveLength(1);
    expect(squads.members).toHaveLength(1);
    expect(agents.issues).toMatchObject([
      { id: "i1", key: "a-1", assignee: "m0" },
      { id: "i2", key: "b-1", assignee: "m0" },
    ]);
    expect(squads.issues).toMatchObject([
      { n: 1, key: "a-1", a: [1, 0] },
      { n: 2, key: "b-1", a: [1, 0], par: 1 },
    ]);
    expect(b.issues[0]?.number).toBe(1);
  });

  it("merges workspace snapshots without dropping entities", () => {
    const a = workspace("a", "shared-issue");
    const b = workspace("b", "shared-issue");
    b.issues.push({
      id: "b-only",
      number: 2,
      identifier: "b-2",
      title: "Second issue",
      status: "todo",
      created_at: "2026-01-02T00:00:00Z",
    });
    const merged = mergeRawWorkspaces([a, b]);

    expect(merged.workspaceId).toBeNull();
    expect(merged.members).toHaveLength(2);
    expect(merged.issues.map((issue) => issue.id)).toEqual(["shared-issue", "b-only"]);
    expect(merged.squadMembers.size).toBe(2);
    expect(merged.timelines.size).toBe(1);
    expect(merged.runs.size).toBe(2);
    expect(merged.autopilots).toHaveLength(2);
    expect(merged.generatedAt.toISOString()).toBe("2026-01-02T00:00:00.000Z");
    expect(merged.warnings).toEqual(["a: a warning", "b: b warning"]);
  });
});
