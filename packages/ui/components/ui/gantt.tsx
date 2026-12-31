"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

export type GanttRange = { start: number; end: number };

export type GanttTick = {
  at: number;
  /** Omitted on gridlines that only mark a day/week boundary. */
  label?: string;
  major?: boolean;
};

/** A header band above the ticks, for example a month or a year. */
export type GanttBand = {
  start: number;
  end: number;
  label: string;
};

export type GanttSegment = {
  id: string;
  start: number;
  end: number;
  /** A background token class (for example `bg-chart-cat-1`). */
  tone?: string;
  /** Optional grouping key (for example the stage) reported on hover. */
  group?: string;
  tooltip?: ReactNode;
  ariaLabel?: string;
  inProgress?: boolean;
  dimmed?: boolean;
  highlighted?: boolean;
};

export type GanttRow = {
  id: string;
  label: ReactNode;
  segments: readonly GanttSegment[];
  /** Fixed column on the right of the timeline (for example a total). */
  right?: ReactNode;
  ariaLabel?: string;
  onActivate?: () => void;
};

/**
 * A generic timeline (Gantt) chart: fixed left labels, a sticky calendar
 * axis, and one track per row whose segments sit at their real dates. The
 * chart owns both scroll axes, so it fills whatever height its parent gives
 * it; the left column and the header stay put while the timeline scrolls.
 */
export function GanttChart({
  range,
  pxPerMs,
  ticks,
  rows,
  leftWidth = 320,
  rightWidth = 0,
  rightHeader,
  rowHeight = 44,
  headerHeight = 32,
  bands,
  bandHeight = 0,
  minLabelGap = 36,
  leftHeader,
  today,
  ariaLabel,
  empty,
  surfaceClassName = "bg-card",
  scrollToToday = false,
  fitWidth = false,
  segmentGap = 2,
  onSegmentHover,
  className,
}: {
  range: GanttRange;
  /** Minimum pixels per millisecond; `fitWidth` can stretch the timeline past it. */
  pxPerMs: number;
  ticks: readonly GanttTick[];
  rows: readonly GanttRow[];
  leftWidth?: number;
  /** Width of the optional sticky column right of the timeline. */
  rightWidth?: number;
  rightHeader?: ReactNode;
  rowHeight?: number;
  headerHeight?: number;
  /** Optional band row above the ticks (months or years). */
  bands?: readonly GanttBand[];
  bandHeight?: number;
  /** Minimum space between two rendered tick labels; the last label wins. */
  minLabelGap?: number;
  leftHeader?: ReactNode;
  /** "Now" on the axis, when it falls inside the range. */
  today?: number;
  ariaLabel?: string;
  empty?: ReactNode;
  /** Background of the sticky header and label columns; match the surface it sits on. */
  surfaceClassName?: string;
  /** On mount and range changes, bring "today" near the right edge. */
  scrollToToday?: boolean;
  /** Stretch the timeline to the available width so wide screens leave no blank tail. */
  fitWidth?: boolean;
  /** Pixels between adjacent segments, so stage boundaries stay visible. */
  segmentGap?: number;
  /** Called with the segment under the pointer, and null when it leaves. */
  onSegmentHover?: (segment: GanttSegment | null) => void;
  className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const span = Math.max(1, range.end - range.start);
  const availableTimeline = Math.max(0, viewportWidth - leftWidth - rightWidth);
  const effectivePxPerMs = fitWidth && availableTimeline > 0 ? Math.max(pxPerMs, availableTimeline / span) : pxPerMs;
  const timelineWidth = Math.max(1, Math.floor(span * effectivePxPerMs));
  const xOf = (at: number) => (at - range.start) * effectivePxPerMs;

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const measure = () => setViewportWidth(scroller.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!scrollToToday || today == null) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const visible = scroller.clientWidth - leftWidth - rightWidth;
    if (visible <= 0) return;
    const todayX = (today - range.start) * effectivePxPerMs;
    scroller.scrollLeft = Math.max(0, Math.min(timelineWidth - visible, todayX - visible * 0.7));
  }, [effectivePxPerMs, leftWidth, range.start, rightWidth, scrollToToday, timelineWidth, today]);

  if (rows.length === 0) {
    return (
      <div className={cn("flex min-h-0 flex-1 items-center justify-center", className)}>
        {empty}
      </div>
    );
  }

  const visibleTicks = ticks.filter((tick) => tick.at >= range.start && tick.at <= range.end);
  const labeledPositions: number[] = [];
  visibleTicks.forEach((tick, position) => {
    if (!tick.label) return;
    const x = xOf(tick.at);
    const previous = labeledPositions[labeledPositions.length - 1];
    if (previous == null || x - xOf(visibleTicks[previous]!.at) >= minLabelGap) {
      labeledPositions.push(position);
    }
  });
  let lastLabeled = -1;
  visibleTicks.forEach((tick, position) => {
    if (tick.label) lastLabeled = position;
  });
  if (lastLabeled >= 0 && labeledPositions[labeledPositions.length - 1] !== lastLabeled) {
    const lastX = xOf(visibleTicks[lastLabeled]!.at);
    while (labeledPositions.length > 0) {
      const previous = labeledPositions[labeledPositions.length - 1]!;
      if (lastX - xOf(visibleTicks[previous]!.at) >= minLabelGap) break;
      labeledPositions.pop();
    }
    labeledPositions.push(lastLabeled);
  }
  const labelPositions = new Set(labeledPositions);
  const totalHeaderHeight = bandHeight + headerHeight;
  const visibleBands = (bands ?? []).filter((band) => band.end > range.start && band.start < range.end);

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", className)}>
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]"
        aria-label={ariaLabel}
      >
        <div style={{ minWidth: leftWidth + timelineWidth + rightWidth }}>
          <div
            className="sticky top-0 z-chrome flex border-b border-border"
            style={{ height: totalHeaderHeight }}
          >
            <div
              className={cn(
                "sticky left-0 z-chrome flex shrink-0 items-center border-r border-border px-3 text-caption text-muted-foreground",
                surfaceClassName,
              )}
              style={{ width: leftWidth }}
            >
              {leftHeader}
            </div>
            <div
              className={cn("relative shrink-0", surfaceClassName)}
              style={{ width: timelineWidth }}
            >
              {bandHeight > 0 && visibleBands.length > 0 ? (
                <div
                  className="absolute inset-x-0 top-0 border-b border-border"
                  style={{ height: bandHeight }}
                >
                  {visibleBands.map((band, position) => {
                    const left = Math.max(0, xOf(band.start));
                    const right = Math.min(timelineWidth, xOf(band.end));
                    if (right <= left) return null;
                    return (
                      <div
                        key={`${band.start}-${position}`}
                        data-gantt-band={band.label}
                        className="absolute top-0 bottom-0 flex items-center overflow-hidden border-l border-border/70 px-1.5 text-micro text-muted-foreground first:border-l-0"
                        style={{ left, width: right - left }}
                      >
                        {right - left >= 56 ? <span className="truncate">{band.label}</span> : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
              <div
                className="absolute inset-x-0"
                style={{ top: bandHeight, height: headerHeight }}
              >
                {visibleTicks.map((tick, position) => {
                  const x = xOf(tick.at);
                  const label = labelPositions.has(position) ? tick.label : undefined;
                  return (
                    <div
                      key={`${tick.at}-${position}`}
                      data-gantt-tick={tick.at}
                      className={cn(
                        "absolute top-0 bottom-0 border-l",
                        tick.major ? "border-foreground/15" : "border-border/70",
                      )}
                      style={{ left: x }}
                    >
                      {label ? (
                        <span
                          className={cn(
                            "absolute top-1/2 whitespace-nowrap px-1 text-micro tabular-nums",
                            tick.major ? "text-foreground" : "text-muted-foreground",
                          )}
                          style={{
                            left: position === 0 ? 0 : undefined,
                            right: position === visibleTicks.length - 1 ? 0 : undefined,
                            transform:
                              position === 0
                                ? "translate(0, -50%)"
                                : position === visibleTicks.length - 1
                                  ? "translate(-100%, -50%)"
                                  : "translate(-50%, -50%)",
                          }}
                        >
                          {label}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              {today != null && today >= range.start && today <= range.end ? (
                <span
                  data-gantt-today=""
                  aria-hidden
                  className="absolute top-0 bottom-0 w-px bg-brand"
                  style={{ left: xOf(today) }}
                />
              ) : null}
            </div>
            {rightWidth > 0 ? (
              <div
                className={cn(
                  "sticky right-0 z-chrome flex shrink-0 items-center justify-end border-l border-border px-3 text-caption text-muted-foreground",
                  surfaceClassName,
                )}
                style={{ width: rightWidth }}
              >
                {rightHeader}
              </div>
            ) : null}
          </div>

          <div className="relative">
            <div
              aria-hidden
              className="pointer-events-none absolute top-0 bottom-0"
              style={{ left: leftWidth, width: timelineWidth }}
            >
              {visibleTicks.map((tick, position) => (
                <span
                  key={`${tick.at}-${position}`}
                  className={cn(
                    "absolute top-0 bottom-0 w-px",
                    tick.major ? "bg-foreground/10" : "bg-border/70",
                  )}
                  style={{ left: xOf(tick.at) }}
                />
              ))}
              {today != null && today >= range.start && today <= range.end ? (
                <span
                  aria-hidden
                  className="absolute top-0 bottom-0 w-px bg-brand/70"
                  style={{ left: xOf(today) }}
                />
              ) : null}
            </div>

            <div role="list" aria-label={ariaLabel}>
              {rows.map((row) => {
                const onKeyDown = row.onActivate
                  ? (event: KeyboardEvent<HTMLDivElement>) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        row.onActivate?.();
                      }
                    }
                  : undefined;
                return (
                  <div key={row.id} role="listitem" className="border-b border-border last:border-b-0">
                    <div
                      role={row.onActivate ? "button" : undefined}
                      tabIndex={row.onActivate ? 0 : undefined}
                      aria-label={row.onActivate ? row.ariaLabel : undefined}
                      onClick={row.onActivate}
                      onKeyDown={onKeyDown}
                      className={cn(
                        "group flex",
                        row.onActivate &&
                          "cursor-pointer transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                      )}
                      style={{ height: rowHeight }}
                    >
                      <div
                        className={cn(
                          "sticky left-0 z-sticky flex shrink-0 items-center gap-2 overflow-hidden border-r border-border px-3",
                          surfaceClassName,
                          row.onActivate && "group-hover:bg-surface-hover",
                        )}
                        style={{ width: leftWidth }}
                      >
                        {row.label}
                      </div>
                      <div className="relative shrink-0" style={{ width: timelineWidth }}>
                        {row.segments.map((segment) => (
                          <GanttSegmentBar
                            key={segment.id}
                            segment={segment}
                            xOf={xOf}
                            timelineWidth={timelineWidth}
                            gap={segmentGap}
                            onHover={onSegmentHover}
                          />
                        ))}
                      </div>
                      {rightWidth > 0 ? (
                        <div
                          className={cn(
                            "sticky right-0 z-sticky flex shrink-0 items-center justify-end border-l border-border px-3",
                            surfaceClassName,
                            row.onActivate && "group-hover:bg-surface-hover",
                          )}
                          style={{ width: rightWidth }}
                        >
                          {row.right}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function GanttSegmentBar({
  segment,
  xOf,
  timelineWidth,
  gap,
  onHover,
}: {
  segment: GanttSegment;
  xOf: (at: number) => number;
  timelineWidth: number;
  gap: number;
  onHover?: (segment: GanttSegment | null) => void;
}) {
  const rawLeft = Math.max(0, xOf(segment.start));
  const rawRight = Math.min(timelineWidth, xOf(segment.end));
  if (rawRight <= 0 || rawLeft >= timelineWidth) return null;
  const rawWidth = Math.max(1, rawRight - rawLeft);
  const inset = Math.min(gap, Math.max(0, rawWidth - 1));
  const left = rawLeft + inset / 2;
  const width = Math.max(1, rawWidth - inset);
  const className = cn(
    "absolute top-1/2 h-5 -translate-y-1/2 rounded-xs transition-opacity duration-150 ease-ui-out motion-reduce:transition-none",
    segment.tone,
    segment.inProgress && "ring-1 ring-foreground/30",
    segment.dimmed && "opacity-15 grayscale",
    segment.highlighted && "ring-2 ring-foreground/40",
  );
  const marker = segment.inProgress ? (
    <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-foreground/70" />
  ) : null;

  if (!segment.tooltip) {
    return (
      <span
        data-gantt-segment={segment.id}
        className={className}
        style={{ left, width }}
        onMouseEnter={() => onHover?.(segment)}
        onMouseLeave={() => onHover?.(null)}
      >
        {marker}
      </span>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-gantt-segment={segment.id}
            aria-label={segment.ariaLabel}
            tabIndex={-1}
            className={className}
            style={{ left, width }}
            onMouseEnter={() => onHover?.(segment)}
            onMouseLeave={() => onHover?.(null)}
          />
        }
      >
        {marker}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" className="max-w-xs text-caption">
        {segment.tooltip}
      </TooltipContent>
    </Tooltip>
  );
}
