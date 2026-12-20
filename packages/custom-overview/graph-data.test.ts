// @vitest-environment node
import { describe, expect, it } from "vitest";
import { boardGraphEmpty, type BoardGraph } from "./graph-data";

const base: BoardGraph = {
  asOf: 0, actors: [], teams: [], tasks: [], events: [], projects: [], workspaces: [],
};
const task = { id: "t1", identifier: "A-1", title: "", status: "todo" };

describe("boardGraphEmpty", () => {
  it("needs tasks for the task board", () => {
    const actorsOnly = { ...base, actors: [{ id: "a1", name: "A", kind: "agent" as const, archived: false }] };
    expect(boardGraphEmpty("tasks", actorsOnly)).toBe(true);
    expect(boardGraphEmpty("agents", actorsOnly)).toBe(false);
    expect(boardGraphEmpty("squads", actorsOnly)).toBe(false);
  });

  it("treats members alone as nothing to draw", () => {
    const membersOnly = { ...base, actors: [{ id: "m1", name: "M", kind: "member" as const, archived: false }] };
    expect(boardGraphEmpty("agents", membersOnly)).toBe(true);
    expect(boardGraphEmpty("tasks", { ...base, tasks: [task] })).toBe(false);
  });
});
