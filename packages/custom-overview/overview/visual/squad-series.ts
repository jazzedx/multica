import { calendarInZone, shiftCalendarDay } from "@multica/core/calendar";
import type { GraphEvent, GraphTeam } from "../../graph-data";
import { eventIds, includeEvent, isRun, type GraphIndex } from "./activity-series";

/**
 * Distinct tasks each squad owns or worked on, with those of them already
 * completed and the members on its seats. Archived squads go last, then the
 * most tasks first, then the most completed.
 */
export function teamSummary(index: GraphIndex, events: GraphEvent[]) {
  const rows = index.graph.teams.map((team) => {
    const stream = events.filter((e) => e.squad === team.id || includeEvent(e, team.id));
    const taskIds = new Set<string>(stream.map((e) => e.issue));
    for (const task of index.graph.tasks) {
      if (task.owner === team.id) taskIds.add(task.id);
    }
    let completed = 0;
    for (const id of taskIds) {
      if (index.tasks.get(id)?.statusCategory === "done") completed++;
    }
    return { team, tasks: taskIds.size, completed, members: seatsFor(index, team, stream).length };
  });
  return rows.sort(
    (a, b) =>
      Number(index.actors.get(a.team.id)?.archived) - Number(index.actors.get(b.team.id)?.archived) ||
      b.tasks - a.tasks ||
      b.completed - a.completed,
  );
}

// Executors can leave a squad without erasing their earlier activity. Roster
// order stays fixed while the timeline is scrubbed.
export function seatsFor(index: GraphIndex, team: GraphTeam, stream: GraphEvent[]) {
  const seats = new Set(team.seats);
  const ids = new Set(seats);
  for (const e of stream) {
    if (e.to && isRun(e)) ids.add(e.to);
  }
  return [...ids].flatMap((id) => {
    const actor = index.actors.get(id);
    return actor ? [{ actor, leader: id === team.leader, member: seats.has(id) }] : [];
  });
}

export type Period = { start: string; end: string };
const ordinal = (date: string) => Date.parse(date + "T00:00:00Z") / 86400000;

export function squadCalendar(
  events: GraphEvent[],
  timeZone: string,
  startDate: string | undefined,
  today: string,
  maxColumns: number,
) {
  const calendar = calendarInZone(timeZone);
  const first = startDate ?? (events.length ? calendar.date(events[0]!.at) : shiftCalendarDay(today, -6));
  const last = events.length ? calendar.date(events[events.length - 1]!.at) : today;
  const end = last > today ? last : today;
  const days = Math.max(1, ordinal(end) - ordinal(first) + 1);
  const span = Math.max(1, Math.ceil(days / Math.max(1, maxColumns)));
  const periods = Array.from({ length: Math.ceil(days / span) }, (_, i) => ({
    start: shiftCalendarDay(first, i * span),
    end: shiftCalendarDay(first, Math.min(days, (i + 1) * span) - 1),
  }));
  const buckets = new Map<GraphEvent, number>();
  const offset = ordinal(first);
  for (const e of events) buckets.set(e, Math.floor((ordinal(calendar.date(e.at)) - offset) / span));
  return { periods, span, buckets };
}
export type Selection = { actor: string; column?: number };
export function sameSeat(a: Selection | null, b: Selection | null) {
  return a?.actor === b?.actor && a?.column === b?.column;
}

export function taskMatrix(events: GraphEvent[], grid: ReturnType<typeof squadCalendar>) {
  const rows = new Map<string, number[]>();
  const cellIds = new Map<string, Set<string>>();
  const totalIds = new Map<string, Set<string>>();
  let peak = 0;
  for (const e of events) {
    const i = grid.buckets.get(e);
    if (i === undefined || i < 0 || i >= grid.periods.length) continue;
    for (const actor of eventIds(e)) {
      let row = rows.get(actor);
      if (!row) {
        row = grid.periods.map(() => 0);
        rows.set(actor, row);
      }
      let total = totalIds.get(actor);
      if (!total) {
        total = new Set();
        totalIds.set(actor, total);
      }
      total.add(e.issue);
      const key = actor + "/" + i;
      let ids = cellIds.get(key);
      if (!ids) {
        ids = new Set();
        cellIds.set(key, ids);
      }
      ids.add(e.issue);
      row[i] = ids.size;
      peak = Math.max(peak, row[i]!);
    }
  }
  const totals = new Map<string, number>();
  for (const [actor, ids] of totalIds) totals.set(actor, ids.size);
  return { rows, peak: Math.max(1, peak), totals };
}

/** Distinct tasks one member touched inside the selected period (or all periods). */
export function cellTasks(
  events: GraphEvent[],
  selection: Selection | null,
  grid: ReturnType<typeof squadCalendar>,
) {
  const ids = new Set<string>();
  for (const e of events) {
    if (!selection) {
      ids.add(e.issue);
      continue;
    }
    if (!includeEvent(e, selection.actor)) continue;
    if (selection.column != null && grid.buckets.get(e) !== selection.column) continue;
    ids.add(e.issue);
  }
  return [...ids];
}

/**
 * Row geometry of the squad chart. A row is the bar band (`rise`, the height
 * of the peak bar) plus room for the value label above it and a gap below.
 */
export const seatRow = {
  axis: 28,
  extra: 26,
  minRise: { regular: 34, compact: 28 },
  // Few rows in a tall area grow up to this; past it the block sits at the top.
  maxRise: 160,
  rise: { regular: 45, compact: 39 },
  maxRows: 12,
};
const size = (compact: boolean) => (compact ? "compact" : "regular");

/**
 * How many executor rows fit on a page. Only a chart with a fixed height (the
 * wide, fill-height layout) sizes its pages by `height`; a content-sized chart
 * keeps the fixed 5 rows (4 when compact), since its height follows the rows.
 */
export function seatsPerPage(height: number, compact: boolean, fixed: boolean) {
  const fallback = compact ? 4 : 5;
  if (!fixed || !height) return fallback;
  const pitch = seatRow.minRise[size(compact)] + seatRow.extra;
  return Math.max(1, Math.min(seatRow.maxRows, Math.floor((height - seatRow.axis) / pitch)));
}

/**
 * The peak bar height for `rows` rows: they share `height` when it is given,
 * within the minimum and maximum bar heights, else the content-sized default.
 */
export function seatRise(height: number | undefined, rows: number, compact: boolean) {
  if (!height || rows < 1) return seatRow.rise[size(compact)];
  const share = (height - seatRow.axis) / rows - seatRow.extra;
  return Math.max(seatRow.minRise[size(compact)], Math.min(seatRow.maxRise, Math.floor(share)));
}
