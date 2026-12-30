import { shiftCalendarDay } from "@multica/core/calendar";
import type { DeliveryChartRow } from "./task-delivery-chart-model";

export type DeliveryGanttZoom = "day" | "week" | "month";

/** Pixels per day at each zoom; the delivery timeline is always calendar time. */
export const GANTT_ZOOM_PX_PER_DAY: Record<DeliveryGanttZoom, number> = {
  day: 28,
  week: 14,
  month: 6,
};

const DAY_MS = 86_400_000;

export type DeliveryGanttCalendar = {
  date: (instant: number) => string;
  start: (day: string) => number;
  timeZone: string;
};

export type DeliveryGanttRange = { start: number; end: number };

export type DeliveryGanttTick = {
  at: number;
  label?: string;
  major?: boolean;
};

export type DeliveryGanttSegment = {
  id: string;
  statusKey: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  inProgress: boolean;
};

/** Every visit of every stage of a task, oldest first. */
export function buildDeliveryGanttSegments(row: DeliveryChartRow): DeliveryGanttSegment[] {
  const out: DeliveryGanttSegment[] = [];
  for (const slice of row.slices) {
    slice.spans.forEach((span, position) => {
      const startMs = Date.parse(span.startedAt);
      const endMs = Date.parse(span.endedAt);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return;
      out.push({
        id: `${row.id}:${slice.statusKey}:${position}`,
        statusKey: slice.statusKey,
        startMs,
        endMs,
        durationMs: span.durationMs,
        inProgress: span.inProgress,
      });
    });
  }
  out.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return out;
}

/** The calendar range covering every task's stage spans, padded by a day. */
export function deliveryGanttRange(
  rows: readonly DeliveryChartRow[],
  calendar: DeliveryGanttCalendar,
): DeliveryGanttRange | null {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    for (const segment of buildDeliveryGanttSegments(row)) {
      if (segment.startMs < min) min = segment.startMs;
      if (segment.endMs > max) max = segment.endMs;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  const startDay = calendar.date(min);
  const endDay = calendar.date(max);
  const start = calendar.start(shiftCalendarDay(startDay, -1));
  const end = calendar.start(shiftCalendarDay(endDay, 1));
  return { start, end: Math.max(end, start + DAY_MS) };
}

/** Day zoom for a month or less, week for a quarter, month beyond that. */
export function deliveryGanttDefaultZoom(range: DeliveryGanttRange): DeliveryGanttZoom {
  const days = (range.end - range.start) / DAY_MS;
  if (days <= 35) return "day";
  if (days <= 120) return "week";
  return "month";
}

/**
 * Calendar ticks for the axis. Day zoom labels every day, week zoom labels
 * week/month starts, month zoom labels month starts; unlabeled ticks still
 * draw their gridline so the track keeps its rhythm at every zoom.
 */
export function buildDeliveryGanttTicks(
  range: DeliveryGanttRange,
  zoom: DeliveryGanttZoom,
  calendar: DeliveryGanttCalendar,
  locale: string,
): DeliveryGanttTick[] {
  const dayFormat = new Intl.DateTimeFormat(locale, {
    timeZone: calendar.timeZone,
    month: "numeric",
    day: "numeric",
  });
  const monthFormat = new Intl.DateTimeFormat(locale, {
    timeZone: calendar.timeZone,
    year: "numeric",
    month: "numeric",
  });
  const startDay = calendar.date(range.start);
  const endDay = calendar.date(range.end - 1);
  const ticks: DeliveryGanttTick[] = [];
  let day = startDay;
  while (day <= endDay) {
    const at = calendar.start(day);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    const isMonthStart = day.slice(8, 10) === "01";
    const isWeekStart = weekday === 1;
    let label: string | undefined;
    let major = isMonthStart;
    if (zoom === "day") {
      label = isMonthStart || at === range.start ? dayFormat.format(at) : String(Number(day.slice(8, 10)));
      major = isWeekStart || isMonthStart;
    } else if (zoom === "week") {
      if (isWeekStart || isMonthStart || at === range.start) {
        label = dayFormat.format(at);
        major = isMonthStart;
      }
    } else if (isMonthStart) {
      label = monthFormat.format(at);
      major = true;
    }
    ticks.push({ at, label, major });
    day = shiftCalendarDay(day, 1);
  }
  return ticks;
}
