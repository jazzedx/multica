import { calendarInZone, shiftCalendarDay } from "@multica/core/calendar";
import type { GraphEvent, GraphTeam } from "../../graph-data";
import { isRun, type GraphIndex } from "./activity-series";

export function teamSummary(index: GraphIndex, events: GraphEvent[]) {
  const byId = new Map(index.graph.teams.map((team) => [team.id, { team, runs: 0, delegations: 0 }]));
  for (const e of events) {
    if (!e.squad || !isRun(e)) continue;
    const row = byId.get(e.squad);
    if (row) {
      row.runs++;
      if (e.kind === "delegated") row.delegations++;
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      Number(index.actors.get(a.team.id)?.archived) - Number(index.actors.get(b.team.id)?.archived) ||
      b.runs - a.runs,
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

export function runMatrix(events: GraphEvent[], grid: ReturnType<typeof squadCalendar>) {
  const rows = new Map<string, number[]>();
  let peak = 0;
  for (const e of events) {
    const i = grid.buckets.get(e);
    if (!e.to || i === undefined || i < 0 || i >= grid.periods.length || !isRun(e)) continue;
    let row = rows.get(e.to);
    if (!row) {
      row = grid.periods.map(() => 0);
      rows.set(e.to, row);
    }
    row[i] = row[i]! + 1;
    peak = Math.max(peak, row[i]!);
  }
  return { rows, peak };
}

export function cellEvents(
  events: GraphEvent[],
  selection: Selection | null,
  grid: ReturnType<typeof squadCalendar>,
) {
  if (!selection) return events;
  return events.filter(
    (e) =>
      isRun(e) &&
      e.to === selection.actor &&
      (selection.column == null || grid.buckets.get(e) === selection.column),
  );
}
