// @vitest-environment node
import { it, expect } from "vitest";
import {
  buildTimeline,
  clusterTimes,
  lastKnownStatus,
  portion,
  rangeFor,
  rowsForHeight,
  throughCursor,
  timelineCounts,
  timelinePage,
  tracksHeight,
  viewRange,
} from "./task-timeline";
import type { GraphEvent, GraphTask } from "../../graph-data";

const tasks: GraphTask[] = [
  { id: "one", title: "Design", identifier: "QA-1", status: "done" },
  { id: "two", title: "Release", identifier: "QA-1", status: "todo" },
  { id: "other", title: "No events", identifier: "QA-3", status: "todo" },
];
const events: GraphEvent[] = [
  { issue: "one", kind: "created", at: 0 },
  { issue: "one", kind: "assigned", at: 2 },
  { issue: "one", kind: "changed", at: 2, status: "in_progress" },
  { issue: "two", kind: "assigned", at: 7 },
  { issue: "one", kind: "delegated", at: 19 },
  { issue: "one", kind: "changed", at: 20, status: "done" },
];
it("keeps identical human identifiers separate across workspaces and scopes only the selected task", () => {
  const view = buildTimeline(tasks, events, " qa-1 ", "all");
  expect(view.tracks.map((row) => row.id)).toEqual(["one", "two"]);
  expect(view.tracks[0]?.items.length).toBe(5);
  expect(buildTimeline(tasks, events, "desiGN", "runs").stream).toEqual([events[4]]);
  expect(buildTimeline(tasks, events, "", "status").tracks.map((t) => t.id)).toEqual(["one"]);
  const detail = buildTimeline(tasks, events, "", "runs", "one");
  expect(detail.stream).toHaveLength(5);
  expect(detail.tracks.find((t) => t.kind === "changed")?.items).toHaveLength(2);
  expect(buildTimeline(tasks, events, "", "all").tracks).toHaveLength(3);
});
it("does not leak a subsequent state into earlier playback even for equal timestamps", () => {
  const track = buildTimeline(tasks, events, "", "all").tracks[0]!;
  const positions = new Map(events.map((e, i) => [e, i]));
  expect(lastKnownStatus(throughCursor(track, positions, 1), track.task, true)).toBeUndefined();
  expect(lastKnownStatus(throughCursor(track, positions, 4), track.task, true)).toBe("in_progress");
  expect(lastKnownStatus(track.items, track.task, false)).toBe("done");
});
it("preserves all events in a dense track, bounds zoom and handles simultaneous events", () => {
  const range = { from: 0, to: 20 };
  expect(clusterTimes(events, range, 100).map((c) => c.items.length)).toEqual([3, 1, 2]);
  expect(clusterTimes(events, { from: 2, to: 7 }, 100).flatMap((c) => c.items)).toEqual(events.slice(1, 4));
  expect(visible(3)).toEqual([0, 1, 2, 3, 4, 5]);
  function visible(width: number) {
    return clusterTimes(events, range, width).flatMap((c) => c.items.map((e) => events.indexOf(e)));
  }
  expect(viewRange(range, 4, 0)).toEqual({ from: 0, to: 5 });
  expect(viewRange(range, 4, 40)).toEqual({ from: 15, to: 20 });
  expect(portion(2, rangeFor(events.slice(1, 3)))).toBe(0.5);
  expect(visible(400)).toEqual([0, 1, 2, 3, 4, 5]);
});

it("counts each lens over the tasks that match the search; runs include handoffs", () => {
  expect(timelineCounts(tasks, events, "")).toEqual({
    all: events.length,
    status: events.filter((e) => e.kind === "changed").length,
    runs: events.filter((e) => e.kind === "run" || e.kind === "delegated").length,
  });
  const release = timelineCounts(tasks, events, "release");
  expect(release.all).toBe(events.filter((e) => e.issue === "two").length);
  expect(release.status).toBe(0);
});

it("fits as many rows as the box holds, never fewer than one", () => {
  // 40px axis + 8px foot around 61px rows (54px when narrow).
  expect(rowsForHeight(48 + 61 * 9, false)).toBe(9);
  expect(rowsForHeight(48 + 61 * 9 - 1, false)).toBe(8);
  expect(rowsForHeight(48 + 54 * 9, true)).toBe(9);
  expect(rowsForHeight(0, false)).toBe(1);
  // A page of the fitted size never needs more height than the box gave.
  for (const height of [300, 520, 777, 1400]) {
    expect(tracksHeight(rowsForHeight(height, false), false)).toBeLessThanOrEqual(height);
  }
});

it("pages by the first row on screen and follows playback", () => {
  expect(timelinePage(78, 7, 0)).toEqual({ page: 0, pages: 12, start: 0, end: 7 });
  // Row 21 stays in view when the page size grows from 7 to 10.
  expect(timelinePage(78, 10, 21)).toMatchObject({ page: 2, start: 20 });
  // A row past the end (fewer tasks after a filter) clamps to the last page.
  expect(timelinePage(5, 7, 70)).toMatchObject({ page: 0, pages: 1 });
  // Playback moves to the row of the current event.
  expect(timelinePage(78, 10, 0, 45)).toMatchObject({ page: 4, start: 40, end: 50 });
  expect(timelinePage(0, 7, 0)).toMatchObject({ page: 0, pages: 1 });
});
