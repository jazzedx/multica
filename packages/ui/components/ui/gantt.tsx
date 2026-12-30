"use client";

import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

export type GanttRange = { start: number; end: number };

export type GanttTick = {
  at: number;
  /** Omitted on gridlines that only mark a day/week boundary. */
  label?: string;
  major?: boolean;
};

export type GanttSegment = {
  id: string;
  start: number;
  end: number;
  /** A background token class (for example `bg-chart-cat-1`). */
  tone?: string;
  tooltip?: ReactNode;
  ariaLabel?: string;
  inProgress?: boolean;
  dimmed?: boolean;
};

export type GanttRow = {
  id: string;
  label: ReactNode;
  segments: readonly GanttSegment[];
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
  rowHeight = 44,
  headerHeight = 32,
  leftHeader,
  today,
  ariaLabel,
  empty,
  surfaceClassName = "bg-card",
  scrollToToday = false,
  className,
}: {
  range: GanttRange;
  /** Pixels per millisecond; the caller owns the zoom level. */
  pxPerMs: number;
  ticks: readonly GanttTick[];
  rows: readonly GanttRow[];
  leftWidth?: number;
  rowHeight?: number;
  headerHeight?: number;
  leftHeader?: ReactNode;
  /** "Now" on the axis, when it falls inside the range. */
  today?: number;
  ariaLabel?: string;
  empty?: ReactNode;
  /** Background of the sticky header and label column; match the surface it sits on. */
  surfaceClassName?: string;
  /** On mount and range changes, bring "today" near the right edge. */
  scrollToToday?: boolean;
  className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const span = Math.max(1, range.end - range.start);
  const timelineWidth = Math.max(1, Math.ceil(span * pxPerMs));
  const xOf = (at: number) => (at - range.start) * pxPerMs;

  useLayoutEffect(() => {
    if (!scrollToToday || today == null) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const visible = scroller.clientWidth - leftWidth;
    if (visible <= 0) return;
    const todayX = (today - range.start) * pxPerMs;
    scroller.scrollLeft = Math.max(0, Math.min(timelineWidth - visible, todayX - visible * 0.7));
  }, [leftWidth, pxPerMs, range.start, scrollToToday, timelineWidth, today]);

  if (rows.length === 0) {
    return (
      <div className={cn("flex min-h-0 flex-1 items-center justify-center", className)}>
        {empty}
      </div>
    );
  }

  const visibleTicks = ticks.filter((tick) => tick.at >= range.start && tick.at <= range.end);

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", className)}>
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]"
        aria-label={ariaLabel}
      >
        <div style={{ minWidth: leftWidth + timelineWidth }}>
          <div
            className="sticky top-0 z-chrome flex border-b border-border"
            style={{ height: headerHeight }}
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
              {visibleTicks.map((tick, position) => {
                const x = xOf(tick.at);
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
                    {tick.label ? (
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
                              ? "translate(4px, -50%)"
                              : position === visibleTicks.length - 1
                                ? "translate(-100%, -50%)"
                                : "translate(-50%, -50%)",
                        }}
                      >
                        {tick.label}
                      </span>
                    ) : null}
                  </div>
                );
              })}
              {today != null && today >= range.start && today <= range.end ? (
                <span
                  data-gantt-today=""
                  aria-hidden
                  className="absolute top-0 bottom-0 w-px bg-brand"
                  style={{ left: xOf(today) }}
                />
              ) : null}
            </div>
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
                          />
                        ))}
                      </div>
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
}: {
  segment: GanttSegment;
  xOf: (at: number) => number;
  timelineWidth: number;
}) {
  const left = Math.max(0, xOf(segment.start));
  const right = Math.min(timelineWidth, xOf(segment.end));
  if (right <= 0 || left >= timelineWidth) return null;
  const width = Math.max(1, right - left);
  const className = cn(
    "absolute top-1/2 h-5 -translate-y-1/2 rounded-sm transition-opacity duration-150 ease-ui-out motion-reduce:transition-none",
    segment.tone,
    segment.inProgress && "ring-1 ring-foreground/30",
    segment.dimmed && "opacity-20",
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
