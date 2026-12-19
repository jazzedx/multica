import type { GraphEvent, GraphTask } from "../../graph-data";
import { isRun, taskMatches } from "./activity-series";
import { limit } from "./camera";

export type TimelineMode = "all" | "status" | "runs";
type Kind = GraphEvent["kind"];
export type Track = { id: string; task?: GraphTask; kind?: Kind; items: GraphEvent[] };
export type TimeRange = { from: number; to: number };
export const kinds: Kind[] = ["created", "assigned", "mentioned", "changed", "run", "delegated"];

export function buildTimeline(
  tasks: GraphTask[],
  events: GraphEvent[],
  query: string,
  mode: TimelineMode,
  detailId?: string,
) {
  const q = query.toLowerCase().trim();
  const matching = new Map(tasks.filter((item) => taskMatches(item, q)).map((item) => [item.id, item]));
  const detail = detailId ? matching.get(detailId) : undefined;
  const stream = events.filter((e) =>
    detail
      ? e.issue === detail.id
      : matching.has(e.issue) && (mode === "all" || (mode === "runs" ? isRun(e) : e.kind === "changed")),
  );
  const grouped = new Map<string, GraphEvent[]>();
  for (const e of stream) {
    const key = detail ? e.kind : e.issue;
    const list = grouped.get(key) ?? [];
    list.push(e);
    grouped.set(key, list);
  }
  const tracks: Track[] = detail
    ? kinds.map((kind) => ({ id: kind, kind, items: grouped.get(kind) ?? [] }))
    : [...matching.values()]
        .filter((task) => mode === "all" || grouped.has(task.id))
        .map((task) => ({
          task,
          id: task.id,
          items: grouped.get(task.id) ?? [],
        }))
        .sort(
          (a, b) =>
            (b.items.at(-1)?.at ?? -Infinity) - (a.items.at(-1)?.at ?? -Infinity) ||
            a.task.identifier.localeCompare(b.task.identifier),
        );
  const positions = new Map(tracks.map((track, i) => [track.id, i]));
  return { stream, tracks, positions, detail };
}

// How many records each lens holds for the tasks that match the search.
export function timelineCounts(tasks: GraphTask[], events: GraphEvent[], query: string) {
  const q = query.toLowerCase().trim();
  const ids = new Set(tasks.filter((item) => taskMatches(item, q)).map((item) => item.id));
  const counts: Record<TimelineMode, number> = { all: 0, status: 0, runs: 0 };
  for (const e of events) {
    if (!ids.has(e.issue)) continue;
    counts.all++;
    if (e.kind === "changed") counts.status++;
    if (isRun(e)) counts.runs++;
  }
  return counts;
}

/** Vertical layout of a page of tracks: the axis header, one band per row, a gap under the last. */
export const trackAxis = 40;
export const trackFoot = 8;
/** Narrow tracks get a slimmer gutter and shorter rows. */
export const isSmallTrack = (width: number) => width < 508;
export const trackRowHeight = (small: boolean) => (small ? 54 : 61);
export const tracksHeight = (rows: number, small: boolean) => trackAxis + trackRowHeight(small) * rows + trackFoot;

/** How many rows fit in a box `height` px tall; always at least one. */
export function rowsForHeight(height: number, small: boolean) {
  return Math.max(1, Math.floor((height - trackAxis - trackFoot) / trackRowHeight(small)));
}

/**
 * Which page of rows to show. The requested position is a row index, not a
 * page number, so the row at the top stays on screen when the page size
 * changes with the window. While playback runs, the page follows its row.
 */
export function timelinePage(count: number, perPage: number, firstRow: number, followRow?: number) {
  const per = Math.max(1, perPage);
  const pages = Math.max(1, Math.ceil(count / per));
  const page = Math.min(pages - 1, Math.max(0, Math.floor((followRow ?? firstRow) / per)));
  return { page, pages, start: page * per, end: (page + 1) * per };
}

export function rangeFor(stream: GraphEvent[], from?: number, to?: number): TimeRange {
  const first = stream[0]?.at ?? from ?? 0;
  const start = from == null ? first : Math.min(from, first);
  const last = Math.max(to ?? start, stream.at(-1)?.at ?? start);
  if (last - start < 1000) return { from: start - 500, to: last + 500 };
  return { from: start, to: last };
}
export function portion(point: number, range: TimeRange) {
  return (point - range.from) / (range.to - range.from);
}
export function viewRange(bounds: TimeRange, zoom: number, center: number): TimeRange {
  const duration = (bounds.to - bounds.from) / Math.max(1, zoom);
  const start = limit(center - duration / 2, bounds.from, bounds.to - duration);
  return { from: start, to: start + duration };
}

export type Cluster = { x: number; items: GraphEvent[] };
export function clusterTimes(items: GraphEvent[], range: TimeRange, width: number, minGap = 26) {
  const result: Cluster[] = [];
  for (const e of items) {
    if (e.at < range.from || e.at > range.to) continue;
    const x = width * portion(e.at, range);
    const last = result.at(-1);
    // Anchor at the first event. Extending the threshold from the most recent
    // event would incorrectly merge a whole busy day into one point.
    if (last && x - last.x < minGap) last.items.push(e);
    else result.push({ x, items: [e] });
  }
  return result;
}
export function throughCursor(track: Track, positions: Map<GraphEvent, number>, cursor: number | null) {
  if (cursor == null) return track.items;
  return track.items.filter((e) => (positions.get(e) ?? Infinity) <= cursor);
}
export function lastKnownStatus(items: GraphEvent[], current: GraphTask | undefined, replay: boolean) {
  if (!replay) return current?.status;
  return items.findLast((e) => e.kind === "changed")?.status;
}
