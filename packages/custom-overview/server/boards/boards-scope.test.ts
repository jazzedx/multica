// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseBoardsScope, sessionCookieValue } from "./config";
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
    issues: [{
      id: issueId,
      number: 1,
      identifier: `${id}-1`,
      title: "Issue",
      status: "todo",
      created_at: "2026-01-01T00:00:00Z",
    }],
    timelines: new Map([[issueId, [{ id: `${id}-event`, type: "created", created_at: "2026-01-01T00:00:00Z" }]]]),
    runs: new Map([[`${id}-run`, {
      id: `${id}-run`,
      agent_id: `${id}-agent`,
      status: "completed",
      created_at: "2026-01-01T00:00:00Z",
    }]]),
    generatedAt: new Date(`2026-01-0${id === "a" ? 1 : 2}T00:00:00Z`),
    warnings: [`${id} warning`],
  };
}

describe("board scope", () => {
  it("parses only the global scope explicitly", () => {
    expect(parseBoardsScope("global")).toBe("global");
    expect(parseBoardsScope("workspace")).toBe("workspace");
    expect(parseBoardsScope(null)).toBe("workspace");
  });

  it("extracts the session cookie from a cookie header", () => {
    expect(sessionCookieValue("theme=dark; multica_session=abc123; other=x")).toBe("abc123");
    expect(sessionCookieValue("theme=dark")).toBeNull();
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
