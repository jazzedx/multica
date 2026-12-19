// @vitest-environment node
import { expect, it } from "vitest";
import { boardGraphSchema } from "../../graph-data";
import { indexGraph, teamRecords } from "./activity-series";
import {
  cellEvents,
  runMatrix,
  seatRise,
  seatRow,
  seatsFor,
  seatsPerPage,
  squadCalendar,
  teamSummary,
} from "./squad-series";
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
it("ranks squads by the metric of the active lens, archived squads last", () => {
  const extra = boardGraphSchema.parse({
    ...graph,
    actors: [...graph.actors, { id: "gamma", kind: "squad", archived: true }],
    teams: [...graph.teams, { id: "gamma", seats: ["first"] }],
    events: [
      { issue: "a", kind: "run", to: "first", squad: "beta", at: 1 },
      { issue: "a", kind: "run", to: "first", squad: "beta", at: 2 },
      { issue: "a", kind: "run", to: "first", squad: "beta", at: 3 },
      { issue: "a", kind: "run", to: "first", squad: "alpha", at: 4 },
      { issue: "a", kind: "delegated", from: "first", to: "second", squad: "alpha", at: 5 },
      { issue: "a", kind: "delegated", from: "first", to: "second", squad: "gamma", at: 6 },
      { issue: "a", kind: "delegated", from: "first", to: "second", squad: "gamma", at: 7 },
    ],
  });
  const ranked = (metric?: "runs" | "delegations") =>
    teamSummary(indexGraph(extra), extra.events, metric).map((row) => row.team.id);
  expect(ranked()).toEqual(["beta", "alpha", "gamma"]);
  expect(ranked("runs")).toEqual(["beta", "alpha", "gamma"]);
  // Alpha has the only handoff of the live squads; the archived one stays last.
  expect(ranked("delegations")).toEqual(["alpha", "beta", "gamma"]);
});
it("pages executor rows by the chart height only when that height is fixed", () => {
  expect(seatsPerPage(600, false, false)).toBe(5);
  expect(seatsPerPage(600, true, false)).toBe(4);
  expect(seatsPerPage(0, false, true)).toBe(5);
  const pitch = seatRow.minRise.regular + seatRow.extra;
  expect(seatsPerPage(seatRow.axis + pitch * 3, false, true)).toBe(3);
  expect(seatsPerPage(seatRow.axis + pitch * 3 - 1, false, true)).toBe(2);
  // A tiny area still shows one row, and a tall one stops at the cap.
  expect(seatsPerPage(40, false, true)).toBe(1);
  expect(seatsPerPage(10_000, false, true)).toBe(seatRow.maxRows);
  // Whatever fits, the rows of a page fit the height they were sized for.
  for (const height of [180, 333, 420, 777]) {
    const rows = seatsPerPage(height, false, true);
    expect(rows * (seatRise(height, rows, false) + seatRow.extra) + seatRow.axis).toBeLessThanOrEqual(height);
  }
});
it("shares the height between rows within the bar height bounds", () => {
  expect(seatRise(undefined, 3, false)).toBe(seatRow.rise.regular);
  expect(seatRise(undefined, 3, true)).toBe(seatRow.rise.compact);
  expect(seatRise(2000, 1, false)).toBe(seatRow.maxRise);
  expect(seatRise(100, 5, false)).toBe(seatRow.minRise.regular);
  expect(seatRise(seatRow.axis + 5 * (50 + seatRow.extra), 5, false)).toBe(50);
  // Three executors in a tall chart area (an 800px stage leaves the bars about
  // 710px) take the room they have, up to the cap, instead of staying small.
  expect(seatRise(600, 3, false)).toBe(160);
  expect(seatRise(500, 3, false)).toBe(131);
  expect(seatRise(710, 3, false)).toBe(160);
});
