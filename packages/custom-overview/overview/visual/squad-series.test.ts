// @vitest-environment node
import { expect, it } from "vitest";
import { boardGraphSchema } from "../../graph-data";
import { indexGraph, teamRecords } from "./activity-series";
import { cellEvents, runMatrix, seatsFor, squadCalendar, teamSummary } from "./squad-series";
const graph = boardGraphSchema.parse({
  asOf: 100,
  actors: ["alpha", "beta", "first", "second", "former"].map((id, i) => ({
    id,
    kind: i < 2 ? "squad" : "agent",
  })),
  teams: [
    { id: "alpha", seats: ["first", "second"], leader: "first" },
    { id: "beta", seats: ["first"] },
  ],
  tasks: [],
  projects: [],
  events: [
    { issue: "a", kind: "assigned", to: "alpha", squad: "alpha", at: Date.parse("2026-03-08T07:50:00Z") },
    { issue: "a", kind: "run", to: "first", squad: "alpha", at: Date.parse("2026-03-08T07:59:00Z") },
    { issue: "a", kind: "run", to: "first", squad: "alpha", at: Date.parse("2026-03-08T08:01:00Z") },
    {
      issue: "a",
      kind: "delegated",
      from: "first",
      to: "former",
      squad: "alpha",
      at: Date.parse("2026-03-09T06:59:00Z"),
    },
    { issue: "b", kind: "run", to: "first", squad: "beta", at: Date.parse("2026-03-09T07:00:00Z") },
    { issue: "c", kind: "run", to: "first", at: Date.parse("2026-03-09T07:02:00Z") },
  ],
});
const index = indexGraph(graph);
const { stream } = teamRecords("alpha", graph.events);
it("uses timestamps in the viewing timezone across the spring transition and counts the receiving executor", () => {
  const grid = squadCalendar(stream, "America/Los_Angeles", "2026-03-07", "2026-03-09", 7);
  const matrix = runMatrix(stream, grid);
  expect([...matrix.rows.entries()]).toEqual([
    ["first", [1, 1, 0]],
    ["former", [0, 1, 0]],
  ]);
  expect(cellEvents(stream, { actor: "first", column: 1 }, grid)).toEqual([graph.events[2]]);
  expect(cellEvents(stream, { actor: "former" }, grid)).toEqual([graph.events[3]]);
  expect(runMatrix(stream.slice(0, 2), grid).rows.get("first")).toEqual([1, 0, 0]);
});
it("includes inactive members and past executors but ignores unattributed runs", () => {
  expect(teamSummary(index, graph.events)).toMatchObject([
    { runs: 3, delegations: 1 },
    { runs: 1, delegations: 0 },
  ]);
  expect(seatsFor(index, graph.teams[0]!, stream)).toMatchObject([
    { actor: { id: "first" }, leader: true },
    { actor: { id: "second" }, member: true },
    { actor: { id: "former" }, member: false },
  ]);
});
it("coalesces a long history into bounded inclusive periods without dropping either end", () => {
  const grid = squadCalendar(stream, "UTC", undefined, "2026-05-01", 8);
  expect(grid.periods.length).toBeLessThanOrEqual(8);
  expect(grid.periods[0]?.start).toBe("2026-03-08");
  expect(grid.periods.at(-1)?.end).toBe("2026-05-01");
  expect(runMatrix(stream, grid).peak).toBe(2);
  expect(squadCalendar([], "UTC", undefined, "2026-03-09", 20).periods.length).toBe(7);
});
