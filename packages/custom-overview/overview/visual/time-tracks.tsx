"use client";
import { useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { useT, useLocale } from "@multica/views/i18n";
import { useWorkspaceId } from "@multica/core/hooks";
import { useStatusLabel } from "@multica/views/issues/utils/status-label";
import { useReducedMotion } from "@multica/core/appearance";
import type { GraphEvent } from "../../graph-data";
import { eventTone, useActivityText } from "./activity-content";
import { limit } from "./camera";
import { usePlotSize } from "@multica/views/common/plot-frame";
import {
  clusterTimes,
  isSmallTrack,
  portion,
  trackAxis,
  trackRowHeight,
  tracksHeight,
  lastKnownStatus,
  throughCursor,
  type TimeRange,
  type Track,
} from "./task-timeline";

export type Moment = { track: string; items?: GraphEvent[] };
export function sameMoment(a: Moment | null, b: Moment | null) {
  return a?.track === b?.track && a?.items?.[0] === b?.items?.[0];
}
type Props = {
  tracks: Track[];
  range: TimeRange;
  timeZone: string;
  cursor: number | null;
  current?: GraphEvent;
  positions: Map<GraphEvent, number>;
  picked: Moment | null;
  active: Moment | null;
  choose: (selection: Moment) => void;
  hover: (selection: Moment | null) => void;
  zoom: (range: TimeRange | null) => void;
  zoomed: boolean;
};

function EventDot({ items }: { items: GraphEvent[] }) {
  const tones = new Map<string, number>();
  for (const e of items) {
    const color = eventTone(e);
    tones.set(color, (tones.get(color) ?? 0) + 1);
  }
  const r = items.length >= 100 ? 14 : 11;
  let start = 0;
  return items.length === 1 ? (
    <g>
      <circle r={10} fill={eventTone(items[0]!)} opacity=".19" />
      <circle r={5.5} fill={eventTone(items[0]!)} stroke="var(--viz-bg)" strokeWidth="1.5" />
    </g>
  ) : (
    <>
      <circle r={r} fill="var(--viz-surface)" />
      <g transform="rotate(-90)">
        {[...tones].map(([tone, n]) => {
          const dash = (100 * n) / items.length,
            offset = start;
          start += dash;
          return (
            <circle
              key={tone}
              r={r}
              pathLength={100}
              fill="none"
              stroke={tone}
              strokeWidth={2.5}
              strokeDasharray={dash + " " + (100 - dash)}
              strokeDashoffset={-offset}
            />
          );
        })}
      </g>
      <text textAnchor="middle" dominantBaseline="central" fill="var(--viz-ink)" className="viz-event-count">
        {items.length > 999 ? "999+" : items.length}
      </text>
    </>
  );
}

export function TimeTracks({
  tracks,
  range,
  timeZone,
  cursor,
  current,
  positions,
  picked,
  active,
  choose,
  hover,
  zoom,
  zoomed,
}: Props) {
  const { ref, width } = usePlotSize();
  const { t } = useT("overview");
  const locale = useLocale();
  const { label, stamp, eventTitle } = useActivityText(timeZone);
  const status = useStatusLabel(useWorkspaceId());
  const id = useId();
  const reduce = useReducedMotion();
  const small = isSmallTrack(width);
  const left = small ? Math.min(114, width * 0.34) : Math.min(204, width * 0.27);
  const first = left + 18;
  const length = Math.max(1, width - first - 21);
  const rowHeight = trackRowHeight(small);
  const top = trackAxis;
  const height = tracksHeight(tracks.length, small);
  const span = range.to - range.from;
  const xOf = (stamp: number) => first + portion(stamp, range) * length;
  const numTicks = Math.max(1, Math.floor(length / (span < 86400000 ? 88 : 71)));
  const format = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        timeZone,
        ...(span < 86400000
          ? {
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
              ...(span < 120000 ? { second: "2-digit" } : {}),
            }
          : { month: "numeric", day: "numeric", ...(span > 300 * 86400000 ? { year: "2-digit" } : {}) }),
      }),
    [timeZone, locale, span],
  );
  const series = useMemo(
    () =>
      tracks.map((track) => {
        const visible = throughCursor(track, positions, cursor);
        const clusters = clusterTimes(visible, range, length, small ? 31 : 29);
        return { track, clusters, visible };
      }),
    [tracks, positions, cursor, range, length, small],
  );
  const drag = useRef<{ x: number; range: TimeRange; pointer: number } | null>(null);
  const [selection, setSelection] = useState<{ x: number; to: number } | null>(null);
  const point = (e: PointerEvent<SVGSVGElement>) =>
    limit(e.clientX - e.currentTarget.getBoundingClientRect().left, first, first + length);
  const end = () => {
    drag.current = null;
    setSelection(null);
  };
  const playhead = active?.items?.at(-1)?.at ?? current?.at;
  const lineX = playhead != null ? xOf(playhead) : null;
  return (
    <div ref={ref} className="viz-tracks" style={{ height }}>
      {width > 0 && (
        <>
          <svg
            width={width}
            height={height}
            className="viz-history"
            data-zoomed={zoomed || undefined}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest('[role="button"]')) return;
              drag.current = { x: point(e), range, pointer: e.pointerId };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const start = drag.current;
              if (!start || e.pointerId !== start.pointer) return;
              const x = point(e);
              const delta = ((start.x - x) * span) / length;
              if (zoomed) zoom({ from: start.range.from + delta, to: start.range.to + delta });
              else setSelection({ x: Math.min(start.x, x), to: Math.max(start.x, x) });
            }}
            onPointerUp={(e) => {
              const start = drag.current;
              if (!start || e.pointerId !== start.pointer) return;
              const x = point(e);
              if (!zoomed && Math.abs(x - start.x) > 10)
                zoom({
                  from: range.from + ((Math.min(x, start.x) - first) * span) / length,
                  to: range.from + ((Math.max(x, start.x) - first) * span) / length,
                });
              end();
            }}
            onPointerCancel={end}
            onLostPointerCapture={end}
            onDoubleClick={(e) => {
              if (!(e.target as Element).closest('[role="button"]')) zoom(null);
            }}
          >
            {Array.from({ length: numTicks + 1 }, (_, i) => {
              const x = first + (length * i) / numTicks;
              return (
                <g key={i} className="viz-time-tick">
                  <text
                    x={x}
                    y={22}
                    textAnchor={!i ? "start" : i === numTicks ? "end" : "middle"}
                    fill="var(--viz-muted)"
                  >
                    {format.format(range.from + (span * i) / numTicks)}
                  </text>
                  <path
                    d={`M${x},32V${height - 8}`}
                    fill="none"
                    stroke="var(--viz-line)"
                    strokeDasharray="3 5"
                  />
                </g>
              );
            })}
            {series.map(({ track, clusters, visible }, i) => {
              const y = top + rowHeight * (i + 0.5);
              const key = id + "-track" + i;
              const selected = active?.track === track.id;
              const start = visible[0],
                last = visible.at(-1);
              const a = start ? Math.max(first, xOf(start.at)) : first;
              const b = last ? Math.min(first + length, xOf(last.at)) : first;
              const hasSpan = b > a;
              const path = `M${a},0H${b}`;
              const name = track.kind ? label[track.kind] : track.task?.identifier;
              return (
                <g
                  key={track.id}
                  transform={`translate(0 ${y})`}
                  className="viz-time-line"
                  style={{ opacity: active && !selected ? 0.46 : 1 }}
                >
                  {selected && (
                    <rect
                      width={width}
                      y={-rowHeight / 2 + 3}
                      height={rowHeight - 6}
                      rx={8}
                      fill="var(--viz-active)"
                    />
                  )}
                  <path
                    d={`M${first},0h${length}`}
                    stroke="var(--viz-line)"
                    strokeLinecap="round"
                    strokeWidth="2"
                  />
                  {hasSpan && start && last && (
                    <>
                      <defs>
                        <linearGradient id={key} gradientUnits="userSpaceOnUse" x1={a} x2={b}>
                          <stop stopColor={eventTone(start)} />
                          <stop offset="1" stopColor={eventTone(last)} />
                        </linearGradient>
                      </defs>
                      <path
                        d={path}
                        stroke={`url(#${key})`}
                        strokeWidth={selected ? 12 : 8}
                        strokeOpacity=".16"
                        strokeLinecap="round"
                      />
                      <path
                        d={path}
                        stroke={`url(#${key})`}
                        strokeWidth={selected ? 2.5 : 1.6}
                        strokeOpacity=".88"
                        strokeLinecap="round"
                      />
                      {selected && !reduce && (
                        <circle r={3.5} pointerEvents="none" fill="var(--viz-ink)">
                          <animateMotion path={path} dur="1.9s" repeatCount="indefinite" />
                        </circle>
                      )}
                    </>
                  )}
                  {clusters.map(({ x, items }, j) => {
                    const value = { track: track.id, items };
                    const dot = items[0]!;
                    const caption = [
                      name,
                      stamp(dot.at),
                      items.length > 1 ? t(($) => $.viz_record_count) + " " + items.length : eventTitle(dot),
                    ].join(" · ");
                    const mark = selected && !!active?.items?.some((e) => items.includes(e));
                    return (
                      <g
                        key={j}
                        transform={`translate(${first + x} 0)`}
                        role="button"
                        tabIndex={0}
                        className="viz-time-dot"
                        aria-pressed={sameMoment(picked, value)}
                        aria-label={caption}
                        onClick={() => choose(value)}
                        onFocus={() => hover(value)}
                        onBlur={() => hover(null)}
                        onPointerEnter={(e) => {
                          if (e.pointerType !== "touch") hover(value);
                        }}
                        onPointerLeave={() => hover(null)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            choose(value);
                          }
                        }}
                      >
                        <title>{caption}</title>
                        <circle fill="transparent" r={14} />
                        {(mark || (current && items.includes(current))) && (
                          <circle r={15} fill="var(--viz-active)" stroke="var(--viz-ink)" strokeWidth="1.5" />
                        )}
                        <EventDot items={items} />
                      </g>
                    );
                  })}
                </g>
              );
            })}
            {lineX != null && lineX >= first && lineX <= first + length && (
              <g className="viz-time-pointer" pointerEvents="none">
                <path
                  d={`M${lineX},31V${height - 7}`}
                  stroke="var(--viz-amber)"
                  strokeWidth="1.25"
                  strokeDasharray="3 4"
                />
                <path d={`M${lineX},37l-5,-7h10Z`} fill="var(--viz-amber)" />
              </g>
            )}
            {selection && (
              <rect
                x={selection.x}
                width={selection.to - selection.x}
                y="28"
                height={height - 29}
                fill="var(--viz-active)"
                stroke="var(--viz-blue)"
                rx="4"
              />
            )}
          </svg>
          {series.map(({ track, visible }, i) => {
            const task = track.task,
              kind = track.kind;
            const title = task?.title ?? (kind ? label[kind] : "");
            const known = lastKnownStatus(visible, task, cursor != null);
            const value = { track: track.id };
            const info = kind
              ? String(visible.length)
              : [task?.identifier, known && status(known)].filter(Boolean).join(" · ");
            return (
              <button
                type="button"
                className="viz-track-name"
                key={track.id}
                style={{ width: left, top: top + i * rowHeight, height: rowHeight }}
                aria-label={task ? task.identifier + " · " + title : title}
                title={[title, info].join(" · ")}
                aria-pressed={picked?.track === track.id}
                data-active={active?.track === track.id || undefined}
                onPointerEnter={(e) => {
                  if (e.pointerType !== "touch") hover(value);
                }}
                onPointerLeave={() => hover(null)}
                onFocus={() => hover(value)}
                onBlur={() => hover(null)}
                onClick={() => choose(value)}
              >
                <span className="truncate">{title}</span>
                <span className="viz-note truncate">{info}</span>
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}
