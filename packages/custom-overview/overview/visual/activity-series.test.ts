// @vitest-environment node
import { it, expect } from "vitest";
import {
  indexGraph,
  activitySummary,
  activityWindow,
  distinctTasks,
  linkCount,
  networkStats,
  teamRecords,
  assignedOrHandled,
} from "./activity-series";
import { boardGraphSchema } from "../../graph-data";

const graph = boardGraphSchema.parse({
  asOf: 100,
  tasks: [
    { id: "1", identifier: "A-1", project: "a", status: "todo" },
    { id: "2", identifier: "B-1", project: "b", status: "done", owner: "t2" },
  ],
  actors: ["i", "j", "k"].map((id) => ({ id, kind: "agent" })),
  teams: [
    { id: "t", seats: ["i"] },
    { id: "t2", seats: ["i"] },
  ],
  projects: [],
  events: [
    { issue: "1", at: 30, kind: "assigned", from: "i", to: "j" },
    { issue: "1", at: 40, kind: "run", from: "i", to: "i", squad: "t" },
    { issue: "1", at: 50, kind: "delegated", from: "i", to: "j", squad: "t" },
    { issue: "2", at: 70, kind: "delegated", from: "j", to: "i" },
  ],
});
const index = indexGraph(graph);
it("keeps a directed pair and a return distinct and excludes self loops", () => {
  const stats = networkStats(index, graph.events);
  expect(stats.pairs.map((p) => [p.source, p.target, p.count])).toEqual([
    ["i", "j", 2],
    ["j", "i", 1],
  ]);
  expect(stats.activity.get("i")).toMatchObject({ events: 4, runs: 2, links: 3 });
  expect(stats.activity.get("k")?.events).toBe(0);
  // i→j and the return j→i are one link between two actors.
  expect(linkCount(stats.pairs)).toBe(1);
});
it("counts a delegated run once and clips the visible stream to the selected project and dates", () => {
  const part = activityWindow(index, 40, "a");
  expect(part.tasks.map((t) => t.id)).toEqual(["1"]);
  expect(activitySummary(part.events)).toMatchObject({ delegations: 1, runs: 2, assignments: 0 });
  expect(activitySummary(part.events.slice(0, 1))).toMatchObject({ delegations: 0, runs: 1 });
});
it("never treats an agent's membership as attribution for a squad", () => {
  const a = teamRecords("t", graph.events);
  const b = teamRecords("t2", graph.events);
  expect(a.stream).toHaveLength(2);
  expect(b.stream).toHaveLength(0);
  expect(assignedOrHandled(graph.tasks, "t2", b.ids).map((t) => t.id)).toEqual(["2"]);
});
it("counts the distinct tasks each participant touched and the tasks each lens covers", () => {
  const stats = networkStats(index, graph.events);
  // Issue 1 appears in three of i's events and issue 2 in the return; both count once.
  expect(stats.activity.get("i")).toMatchObject({ events: 4, tasks: 2 });
  expect(stats.activity.get("j")).toMatchObject({ events: 3, tasks: 2 });
  expect(stats.activity.get("k")?.tasks).toBe(0);
  expect(distinctTasks(graph.events)).toBe(2);
  expect(distinctTasks(graph.events.filter((e) => e.kind === "delegated"))).toBe(2);
  expect(distinctTasks(graph.events.filter((e) => e.kind === "assigned"))).toBe(1);
});
