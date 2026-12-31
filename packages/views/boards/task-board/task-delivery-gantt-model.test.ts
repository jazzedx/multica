// @vitest-environment node
import { describe, expect, it } from "vitest";
import { calendarInZone, shiftCalendarDay } from "@multica/core/calendar";
import type { DeliveryChartRow } from "./task-delivery-chart-model";
import {
  buildDeliveryGanttAxis,
  buildDeliveryGanttSegments,
  buildNormalizedDeliveryGanttSegments,
  buildDeliveryGanttTicks,
  deliveryGanttDefaultZoom,
  deliveryGanttRange,
  GANTT_ZOOM_PX_PER_DAY,
} from "./task-delivery-gantt-model";

const HOUR = 3_600_000;
const calendar = calendarInZone("UTC");

function row(id: string, spans: { start: string; end: string; status?: string }[]): DeliveryChartRow {
  return {
    id,
    issueId: id,
    identifier: id.toUpperCase(),
    title: `Task ${id}`,
    totalMs: spans.length * HOUR,
    slices: spans.map((span, position) => ({
      statusKey: span.status ?? "dev",
      durationMs: HOUR,
      sharePct: Math.round(100 / spans.length),
      longest: position === 0,
      inProgress: false,
      enteredAt: span.start,
      leftAt: span.end,
      visits: 1,
      spans: [
        {
          startedAt: span.start,
          endedAt: span.end,
          durationMs: HOUR,
          inProgress: false,
        },
      ],
    })),
    longest: null,
    currentStatusKey: "dev",
    stale: false,
  };
}

describe("delivery Gantt model", () => {
  it("flattens every stage visit into calendar segments, oldest first", () => {
    const segments = buildDeliveryGanttSegments(
      row("a", [
        { start: "2026-12-10T02:00:00Z", end: "2026-12-10T03:00:00Z", status: "review" },
        { start: "2026-12-10T00:00:00Z", end: "2026-12-10T01:00:00Z", status: "dev" },
      ]),
    );
    expect(segments.map((segment) => segment.statusKey)).toEqual(["dev", "review"]);
    expect(segments[0]).toMatchObject({
      startMs: Date.parse("2026-12-10T00:00:00Z"),
      endMs: Date.parse("2026-12-10T01:00:00Z"),
      durationMs: HOUR,
    });
  });

  it("normalizes a task's stages to a 0–100% timeline in chronological order", () => {
    const segments = buildNormalizedDeliveryGanttSegments(
      row("a", [
        { start: "2026-12-10T02:00:00Z", end: "2026-12-10T03:00:00Z", status: "review" },
        { start: "2026-12-10T00:00:00Z", end: "2026-12-10T02:00:00Z", status: "dev" },
      ]),
    );
    expect(segments.map((segment) => segment.statusKey)).toEqual(["dev", "review"]);
    expect(segments[0]).toMatchObject({ startPct: 0, endPct: 50 });
    expect(segments[1]).toMatchObject({ startPct: 50, endPct: 100 });
    expect(segments[segments.length - 1]?.endPct).toBeCloseTo(100);
  });

  it("covers the earliest and latest spans with a day of padding", () => {
    const range = deliveryGanttRange(
      [
        row("a", [{ start: "2026-12-10T08:00:00Z", end: "2026-12-10T09:00:00Z" }]),
        row("b", [{ start: "2026-12-12T08:00:00Z", end: "2026-12-12T09:00:00Z" }]),
      ],
      calendar,
    );
    expect(range).toEqual({
      start: calendar.start("2026-12-09"),
      end: calendar.start("2026-12-13"),
    });
    expect(deliveryGanttRange([], calendar)).toBeNull();
  });

  it("picks a zoom that keeps the timeline readable", () => {
    const day = calendar.start("2026-12-01");
    expect(deliveryGanttDefaultZoom({ start: day, end: calendar.start("2026-12-20") })).toBe("day");
    expect(deliveryGanttDefaultZoom({ start: day, end: calendar.start("2027-02-01") })).toBe("week");
    expect(deliveryGanttDefaultZoom({ start: day, end: calendar.start("2027-06-01") })).toBe("month");
    expect(GANTT_ZOOM_PX_PER_DAY.day).toBeGreaterThan(GANTT_ZOOM_PX_PER_DAY.week);
  });

  it("labels days at day zoom, week starts at week zoom and month starts at month zoom", () => {
    const start = calendar.start("2026-12-07"); // Monday
    const end = calendar.start("2026-12-22");
    const range = { start, end };

    const dayTicks = buildDeliveryGanttTicks(range, "day", calendar, "en-US");
    expect(dayTicks).toHaveLength(15);
    expect(dayTicks.every((tick) => tick.label)).toBe(true);
    expect(dayTicks.find((tick) => tick.at === calendar.start("2026-12-07"))?.major).toBe(true);

    const weekTicks = buildDeliveryGanttTicks(range, "week", calendar, "en-US");
    const weekLabels = weekTicks.filter((tick) => tick.label);
    expect(weekLabels.map((tick) => new Date(tick.at).toISOString().slice(0, 10))).toEqual([
      "2026-12-07",
      "2026-12-14",
      "2026-12-21",
    ]);

    const monthRange = { start: calendar.start("2026-11-25"), end: calendar.start("2027-01-10") };
    const monthTicks = buildDeliveryGanttTicks(monthRange, "month", calendar, "en-US");
    expect(monthTicks.filter((tick) => tick.label).map((tick) => new Date(tick.at).toISOString().slice(0, 10))).toEqual([
      "2026-12-01",
      "2027-01-01",
    ]);
    expect(shiftCalendarDay("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("labels days with units and puts the month or year in a band above", () => {
    const range = { start: calendar.start("2026-12-29"), end: calendar.start("2027-01-03") };
    const day = buildDeliveryGanttAxis(range, "day", calendar, "zh-Hans");
    expect(day.ticks.map((tick) => tick.label)).toEqual(["29日", "30日", "31日", "1日", "2日"]);
    expect(day.bands.map((band) => band.label)).toEqual(["2026年12月", "2027年1月"]);

    const month = buildDeliveryGanttAxis(
      { start: calendar.start("2026-11-20"), end: calendar.start("2027-02-05") },
      "month",
      calendar,
      "zh-Hans",
    );
    expect(month.ticks.filter((tick) => tick.label).map((tick) => tick.label)).toEqual(["12月", "1月", "2月"]);
    expect(month.bands.map((band) => band.label)).toEqual(["2026年", "2027年"]);
  });
});
