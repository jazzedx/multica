// @vitest-environment node
import { expect, it } from "vitest";
import { boardGraphSchema } from "../../graph-data";
import { indexGraph, teamRecords } from "./activity-series";
import {
  cellTasks,
  taskMatrix,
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
it("counts distinct tasks per member and period in the viewing timezone", () => {
  const grid = squadCalendar(stream, "America/Los_Angeles", "2026-03-07", "2026-03-09", 7);
  const matrix = taskMatrix(stream, grid);
  expect([...matrix.rows.entries()]).toEqual([
    ["alpha", [1, 0, 0]],
    ["first", [1, 1, 0]],
    ["former", [0, 1, 0]],
  ]);
  // The two runs on the same task in one period count once.
  expect(matrix.peak).toBe(1);
  expect(matrix.totals.get("first")).toBe(1);
  expect(cellTasks(stream, { actor: "first", column: 1 }, grid)).toEqual(["a"]);
  expect(cellTasks(stream, { actor: "former" }, grid)).toEqual(["a"]);
  expect(cellTasks(stream, null, grid)).toEqual(["a"]);
  expect(taskMatrix(stream.slice(0, 2), grid).rows.get("first")).toEqual([1, 0, 0]);
});
it("counts a member once per task in a period even across several events", () => {
  const busy = boardGraphSchema.parse({
    ...graph,
    events: [
      { issue: "a", kind: "run", to: "first", squad: "alpha", at: Date.parse("2026-03-08T07:59:00Z") },
      { issue: "a", kind: "delegated", from: "first", to: "former", squad: "alpha", at: Date.parse("2026-03-08T08:00:00Z") },
      { issue: "b", kind: "run", to: "first", squad: "alpha", at: Date.parse("2026-03-08T08:01:00Z") },
    ],
  });
  const events = teamRecords("alpha", busy.events).stream;
  const grid = squadCalendar(events, "UTC", "2026-03-08", "2026-03-09", 7);
  const matrix = taskMatrix(events, grid);
  expect(matrix.rows.get("first")?.[0]).toBe(2);
  expect(matrix.rows.get("former")?.[0]).toBe(1);
  expect(matrix.peak).toBe(2);
  expect(matrix.totals.get("first")).toBe(2);
});
it("includes inactive members and past executors but ignores unattributed runs", () => {
  expect(teamSummary(index, graph.events)).toMatchObject([
    { team: { id: "alpha" }, tasks: 1, completed: 0, members: 3 },
    { team: { id: "beta" }, tasks: 1, completed: 0, members: 1 },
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
  expect(taskMatrix(stream, grid).peak).toBe(1);
  expect(squadCalendar([], "UTC", undefined, "2026-03-09", 20).periods.length).toBe(7);
});
it("ranks squads by distinct tasks and completed tasks, archived squads last", () => {
  const extra = boardGraphSchema.parse({
    asOf: 100,
    actors: [
      { id: "alpha", kind: "squad" },
      { id: "beta", kind: "squad" },
      { id: "gamma", kind: "squad", archived: true },
      { id: "first", kind: "agent" },
      { id: "second", kind: "agent" },
    ],
    teams: [
      { id: "alpha", seats: ["first", "second"] },
      { id: "beta", seats: ["first"] },
      { id: "gamma", seats: ["first"] },
    ],
    tasks: [
      { id: "t1", identifier: "X-1", status: "done", statusCategory: "done", owner: "beta" },
      { id: "t2", identifier: "X-2", status: "todo", owner: "beta" },
      { id: "t3", identifier: "X-3", status: "todo", owner: "alpha" },
      { id: "t4", identifier: "X-4", status: "todo", owner: "gamma" },
      { id: "t5", identifier: "X-5", status: "todo", owner: "gamma" },
      { id: "t6", identifier: "X-6", status: "todo", owner: "gamma" },
    ],
    events: [],
    projects: [],
  });
  const summary = teamSummary(indexGraph(extra), extra.events);
  expect(summary.map((row) => row.team.id)).toEqual(["beta", "alpha", "gamma"]);
  expect(summary[0]).toMatchObject({ tasks: 2, completed: 1, members: 1 });
  expect(summary[1]).toMatchObject({ tasks: 1, completed: 0, members: 2 });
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
