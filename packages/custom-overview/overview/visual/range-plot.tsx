"use client";

import { useId, useMemo, useRef, type PointerEvent } from "react";
import { area, curveMonotoneX, line } from "d3-shape";
import { useT } from "@multica/views/i18n";
import { usePlotSize } from "@multica/views/common/plot-frame";
import { axisCeiling, nextSpan, spanEdges, type Span } from "./usage-series";

export type RangePoint = { date: string; value: number | null; label: string };

const LEFT = 54;
const RIGHT = 22;

export function RangePlot({
  points,
  title,
  color,
  bars,
  pinned,
  hovered,
  onHover,
  onPin,
  tick,
}: {
  points: RangePoint[];
  title: string;
  color: string;
  bars: boolean;
  pinned: Span | null;
  hovered: number | null;
  onHover: (index: number | null) => void;
  onPin: (selection: Span | null) => void;
  tick: (value: number) => string;
}) {
  const { t } = useT("overview");
  const { ref, width, height } = usePlotSize();
  const id = useId();
  const drag = useRef<{ pointer: number; anchor: number; previous: Span | null } | null>(null);
  const base = Math.max(80, height - 30);
  const top = 28;
  const step = Math.max(1, (width - LEFT - RIGHT) / Math.max(1, points.length));
  const ceiling = useMemo(() => axisCeiling(Math.max(0, ...points.map((d) => d.value ?? 0))), [points]);
  const rows = useMemo(
    () =>
      points.map((item, i) => ({
        ...item,
        x: LEFT + (0.5 + i) * step,
        y: base - ((item.value ?? 0) / ceiling) * (base - top),
      })),
    [points, step, base, ceiling],
  );
  const paths = useMemo(() => {
    type Row = (typeof rows)[number];
    const filled = area<Row>()
      .x((d) => d.x)
      .y0(base)
      .y1((d) => d.y)
      .defined((d) => d.value !== null)
      .curve(curveMonotoneX);
    const edge = line<Row>()
      .x((d) => d.x)
      .y((d) => d.y)
      .defined((d) => d.value !== null)
      .curve(curveMonotoneX);
    return { fill: filled(rows) ?? "", stroke: edge(rows) ?? "" };
  }, [rows, base]);
  const focus = pinned?.end ?? hovered;
  const point = focus == null ? null : rows[focus];
  const [lo, hi] = pinned ? spanEdges(pinned, rows.length) : [0, rows.length - 1];
  const barWidth = Math.max(1, Math.min(38, step * 0.68));
  const tickEvery = Math.ceil(rows.length / Math.max(2, Math.floor((width - LEFT - RIGHT) / 77)));
  const position = (event: PointerEvent<HTMLDivElement>) =>
    Math.min(
      rows.length - 1,
      Math.max(
        0,
        Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left - LEFT) / step),
      ),
    );
  const today = rows.at(-1);
  const text = point ?? today;
  const clearDrag = () => {
    const start = drag.current;
    drag.current = null;
    if (start) onPin(start.previous);
  };
  const tipWidth = Math.min(
    width - 4,
    Math.max(125, (point?.label.replace(/[^\x20-\x7E]/g, "xx").length ?? 0) * 7.8 + 73),
  );
  return (
    <div
      ref={ref}
      className="viz-range"
      tabIndex={0}
      role="slider"
      aria-label={title}
      aria-describedby={id + "-keys"}
      aria-valuemin={1}
      aria-valuemax={rows.length}
      aria-valuenow={(focus ?? rows.length - 1) + 1}
      aria-valuetext={text && text.date + " · " + text.label}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || !rows.length) return;
        const anchor = position(e);
        drag.current = { anchor, previous: pinned, pointer: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
        onPin({ anchor, end: anchor });
        onHover(null);
      }}
      onPointerMove={(e) => {
        const index = position(e);
        if (drag.current?.pointer === e.pointerId) {
          if (index !== pinned?.end) onPin({ anchor: drag.current.anchor, end: index });
        } else if (!pinned && e.pointerType !== "touch") onHover(index);
      }}
      onPointerUp={(e) => {
        if (drag.current?.pointer !== e.pointerId) return;
        const { anchor, previous } = drag.current;
        const end = position(e);
        drag.current = null;
        onPin(
          previous?.anchor === anchor && previous.end === anchor && anchor === end ? null : { anchor, end },
        );
      }}
      onPointerCancel={clearDrag}
      onLostPointerCapture={clearDrag}
      onPointerLeave={() => onHover(null)}
      onKeyDown={(event) => {
        if (!["ArrowRight", "ArrowLeft", "Home", "End", "Escape"].includes(event.key)) return;
        if (event.key === "Escape" && !pinned) return;
        event.preventDefault();
        event.stopPropagation();
        drag.current = null;
        onHover(null);
        onPin(nextSpan(event.key, rows.length, pinned, event.shiftKey));
      }}
    >
      <span className="sr-only" id={id + "-keys"}>
        {t(($) => $.viz_usage_keys)}
      </span>
      {width > 0 && (
        <svg aria-hidden="true" width={width} height={height}>
          <defs>
            <linearGradient id={id + "-area"} x2="0%" y2="100%">
              <stop stopColor={color} stopOpacity=".46" />
              <stop offset=".62" stopColor={color} stopOpacity=".12" />
              <stop offset="1" stopColor={color} stopOpacity=".015" />
            </linearGradient>
            <linearGradient id={id + "-stroke"} x1="0%" x2="100%">
              <stop stopColor="var(--viz-blue)" />
              <stop offset=".45" stopColor={color} />
              <stop offset="1" stopColor={color} />
            </linearGradient>
            <linearGradient id={id + "-bar"} x2="0%" y2="100%">
              <stop stopColor={color} />
              <stop offset="1" stopColor={color} stopOpacity=".25" />
            </linearGradient>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = base - (base - top) * ratio;
            return (
              <g key={ratio}>
                <line
                  x1={LEFT}
                  x2={width - 8}
                  y1={y}
                  y2={y}
                  stroke="var(--viz-line)"
                  strokeDasharray={ratio ? "3 5" : undefined}
                />
                <text x={LEFT - 10} y={y} dy=".32em" textAnchor="end" fill="var(--viz-muted)">
                  {tick(ceiling * ratio)}
                </text>
              </g>
            );
          })}
          {pinned && (
            <rect
              x={LEFT + lo * step}
              width={(hi - lo + 1) * step}
              y={top - 10}
              height={base - top + 10}
              rx={4}
              fill={color}
              fillOpacity=".115"
            />
          )}
          {!bars && (
            <g key={title} className="viz-plot-enter">
              <path d={paths.fill} fill={`url(#${id}-area)`} />
              <path d={paths.stroke} stroke={color} strokeOpacity=".09" fill="none" strokeWidth="9" />
              <path
                d={paths.stroke}
                stroke={`url(#${id}-stroke)`}
                fill="none"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            </g>
          )}
          {rows.map((p, index) => {
            const dim = pinned && (index < lo || index > hi);
            const solitary = rows[index - 1]?.value == null && rows[index + 1]?.value == null;
            return (
              <g key={p.date} data-date={p.date}>
                {p.value === null ? (
                  <circle cx={p.x} cy={base} r="1.75" fill="var(--viz-dim)" />
                ) : bars || solitary ? (
                  <rect
                    className="viz-value-bar"
                    x={p.x - barWidth / 2}
                    y={Math.min(p.y, base - 2)}
                    height={Math.max(2, base - p.y)}
                    width={barWidth}
                    rx={Math.min(4, barWidth / 3)}
                    opacity={dim ? 0.35 : 1}
                    fill={`url(#${id}-bar)`}
                  />
                ) : (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={step < 10 ? 1 : 2.5}
                    fill="var(--viz-bg)"
                    stroke={color}
                    strokeWidth="1.5"
                    opacity={dim ? 0.25 : 0.96}
                  />
                )}
                {(index === rows.length - 1 ||
                  (index % tickEvery === 0 && (rows.length - 1 - index) * step > 48)) && (
                  <text x={p.x} y={height - 8} textAnchor="middle" fill="var(--viz-muted)">
                    {p.date.slice(5).replace("-", "/")}
                  </text>
                )}
              </g>
            );
          })}
          {point && (
            <g>
              <path d={`M${point.x} ${top - 8}V${base}`} stroke={color} strokeDasharray="3 3" />
              {pinned && lo !== hi && (
                <path
                  d={`M${rows[pinned.anchor]!.x} ${top - 8}V${base}`}
                  stroke={color}
                  strokeDasharray="3 3"
                />
              )}
              <circle cx={point.x} cy={point.y} r="11" fill={color} fillOpacity=".19" />
              <circle cx={point.x} cy={point.y} r="5" stroke={color} strokeWidth="2.5" fill="var(--viz-bg)" />
              <g
                transform={`translate(${Math.max(0, Math.min(width - tipWidth - 2, point.x - tipWidth / 2))},${point.y < 70 ? point.y + 16 : point.y - 45})`}
              >
                <rect
                  width={tipWidth}
                  height={30}
                  rx={7}
                  fill="var(--viz-surface)"
                  stroke={color}
                  strokeOpacity=".65"
                />
                <text x={10} y={19} fill="var(--viz-muted)">
                  {point.date.slice(5).replace("-", "/")}
                </text>
                <text x={tipWidth - 9} y={19} textAnchor="end" fontWeight={600} fill="var(--viz-ink)">
                  {point.label}
                </text>
              </g>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}
