import { shiftCalendarDay } from "@multica/core/calendar";
import type { DeliveryChartRow } from "./task-delivery-chart-model";

export type DeliveryGanttZoom = "day" | "week" | "month";

/**
 * Minimum pixels per day at each zoom. `fitWidth` stretches the timeline to
 * the available width, so these floors only kick in on very narrow screens or
 * very long ranges.
 */
export const GANTT_ZOOM_PX_PER_DAY: Record<DeliveryGanttZoom, number> = {
  day: 8,
  week: 4,
  month: 2,
};

const DAY_MS = 86_400_000;

export type DeliveryGanttCalendar = {
  date: (instant: number) => string;
  start: (day: string) => number;
  timeZone: string;
};

export type DeliveryGanttRange = { start: number; end: number };

export type NormalizedDeliveryGanttSegment = {
  id: string;
  statusKey: string;
  /** Position on the 0..100% task timeline. */
  startPct: number;
  endPct: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  inProgress: boolean;
};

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

/**
 * A task's stages on a 0..100% timeline: every task fills the full axis, so a
 * two-hour task and a month-long task stay comparable.
 */
export function buildNormalizedDeliveryGanttSegments(row: DeliveryChartRow): NormalizedDeliveryGanttSegment[] {
  const segments = buildDeliveryGanttSegments(row);
  const total = segments.reduce((sum, segment) => sum + segment.durationMs, 0);
  if (!(total > 0)) return [];
  let cursor = 0;
  return segments.map((segment) => {
    const width = (segment.durationMs / total) * 100;
    const startPct = cursor;
    cursor += width;
    return {
      id: segment.id,
      statusKey: segment.statusKey,
      startPct,
      endPct: cursor,
      startMs: segment.startMs,
      endMs: segment.endMs,
      durationMs: segment.durationMs,
      inProgress: segment.inProgress,
    };
  });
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

export type DeliveryGanttBand = {
  start: number;
  end: number;
  label: string;
};

export type DeliveryGanttAxis = {
  ticks: DeliveryGanttTick[];
  bands: DeliveryGanttBand[];
};

/**
 * Calendar axis for the delivery timeline. Day/week zoom labels days with a
 * unit ("3日"), with a month band above; month zoom labels months with a year
 * band. Labels stay single units so adjacent days never merge into "12/3".
 */
export function buildDeliveryGanttAxis(
  range: DeliveryGanttRange,
  zoom: DeliveryGanttZoom,
  calendar: DeliveryGanttCalendar,
  locale: string,
): DeliveryGanttAxis {
  const chinese = locale.toLowerCase().startsWith("zh");
  const monthName = new Intl.DateTimeFormat(locale, {
    timeZone: calendar.timeZone,
    year: "numeric",
    month: "long",
  });
  const monthShort = new Intl.DateTimeFormat(locale, {
    timeZone: calendar.timeZone,
    month: "short",
  });
  const startDay = calendar.date(range.start);
  const endDay = calendar.date(range.end - 1);
  const ticks: DeliveryGanttTick[] = [];
  const bands: DeliveryGanttBand[] = [];

  if (zoom === "month") {
    let cursor = startDay;
    while (cursor <= endDay) {
      const year = cursor.slice(0, 4);
      let bandEndDay = cursor;
      while (bandEndDay < endDay && bandEndDay.slice(0, 4) === year) {
        bandEndDay = shiftCalendarDay(bandEndDay, 1);
      }
      const bandStart = Math.max(range.start, calendar.start(cursor));
      const bandEnd = Math.min(range.end, calendar.start(shiftCalendarDay(bandEndDay, 1)));
      bands.push({
        start: bandStart,
        end: bandEnd,
        label: chinese ? `${year}年` : year,
      });
      cursor = shiftCalendarDay(bandEndDay, 1);
    }
  } else {
    let cursor = startDay;
    while (cursor <= endDay) {
      const month = cursor.slice(0, 7);
      let bandEndDay = cursor;
      while (bandEndDay < endDay && bandEndDay.slice(0, 7) === month) {
        bandEndDay = shiftCalendarDay(bandEndDay, 1);
      }
      const bandStart = Math.max(range.start, calendar.start(cursor));
      const bandEnd = Math.min(range.end, calendar.start(shiftCalendarDay(bandEndDay, 1)));
      bands.push({
        start: bandStart,
        end: bandEnd,
        label: monthName.format(calendar.start(cursor)),
      });
      cursor = shiftCalendarDay(bandEndDay, 1);
    }
  }

  let day = startDay;
  while (day <= endDay) {
    const at = calendar.start(day);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    const dayNumber = Number(day.slice(8, 10));
    const monthNumber = Number(day.slice(5, 7));
    const isMonthStart = dayNumber === 1;
    const isWeekStart = weekday === 1;
    let label: string | undefined;
    let major = isMonthStart;
    if (zoom === "day") {
      label = chinese ? `${dayNumber}日` : String(dayNumber);
      major = isWeekStart || isMonthStart;
    } else if (zoom === "week") {
      if (isWeekStart || isMonthStart || at === range.start) {
        label = chinese ? `${dayNumber}日` : String(dayNumber);
        major = isMonthStart;
      }
    } else if (isMonthStart) {
      label = chinese ? `${monthNumber}月` : monthShort.format(at);
      major = true;
    }
    ticks.push({ at, label, major });
    day = shiftCalendarDay(day, 1);
  }
  return { ticks, bands };
}

export function buildDeliveryGanttTicks(
  range: DeliveryGanttRange,
  zoom: DeliveryGanttZoom,
  calendar: DeliveryGanttCalendar,
  locale: string,
): DeliveryGanttTick[] {
  return buildDeliveryGanttAxis(range, zoom, calendar, locale).ticks;
}
