"use client";
import { useId, useMemo } from "react";
import { linkHorizontal } from "d3-shape";
import { useReducedMotion } from "@multica/core/appearance";
import { usePlotSize } from "@multica/views/common/plot-frame";
import {
  bandPath,
  flowLayout,
  matchesFlow,
  type FlowEdge,
  type FlowNode,
  type FlowSelection,
} from "./flow-layout";
const trace = linkHorizontal();

export function FlowMap({
  left,
  right,
  links,
  selected,
  preview,
  choose,
  hover,
}: {
  left: FlowNode[];
  right: FlowNode[];
  links: FlowEdge[];
  selected: FlowSelection | null;
  preview: FlowSelection | null;
  choose: (value: FlowSelection) => void;
  hover: (value: FlowSelection | null) => void;
}) {
  const id = useId();
  const reduce = useReducedMotion();
  const { ref, width, height } = usePlotSize();
  const { bands, sources, targets } = useMemo(
    () => flowLayout(left, right, links, height),
    [left, right, links, height],
  );
  const active = preview ?? selected;
  const x = Math.min(172, Math.max(88, width * 0.24)),
    x2 = width - Math.min(126, Math.max(73, width * 0.18));
  const related = (from: boolean, key: string) =>
    !active || bands.some((b) => (from ? b.from : b.to) === key && matchesFlow(b, active));
  const edgeName = (a: string, b: string, count: number) => [a, "→", b, "·", count].join(" ");
  return (
    <div
      ref={ref}
      className="viz-flow-map viz-dots"
      style={{ minHeight: Math.max(240, left.length * 40, right.length * 40) }}
    >
      {width > 0 && height > 0 && (
        <>
          <svg width={width} height={height} className="viz-flow-svg">
            {bands.map((b, i) => {
              const filter = { from: b.from, to: b.to };
              const match = matchesFlow(b, active);
              const locked = selected?.from === b.from && selected.to === b.to;
              const label = edgeName(b.source.label, b.target.label, b.count);
              const key = id + "-" + i;
              const d = trace({
                source: [x, b.start + b.thickness / 2],
                target: [x2, b.end + b.thickness / 2],
              })!;
              return (
                <g
                  key={b.from + "|" + b.to}
                  role="button"
                  tabIndex={0}
                  aria-label={label}
                  aria-pressed={locked}
                  onFocus={() => hover(filter)}
                  onBlur={() => hover(null)}
                  onPointerEnter={(e) => {
                    if (e.pointerType !== "touch") hover(filter);
                  }}
                  onPointerLeave={() => hover(null)}
                  onClick={() => choose(filter)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      choose(filter);
                    }
                  }}
                  className="viz-flow-band"
                  style={{ opacity: match ? (active ? 0.92 : 0.57) : 0.105 }}
                >
                  <defs>
                    <linearGradient id={key} gradientUnits="userSpaceOnUse" x1={x} x2={x2}>
                      <stop stopColor={b.source.color} stopOpacity=".86" />
                      <stop offset=".55" stopColor={b.target.color} stopOpacity=".68" />
                      <stop offset="1" stopColor={b.target.color} />
                    </linearGradient>
                  </defs>
                  <path fill={`url(#${key})`} d={bandPath(x, b.start, x2, b.end, b.thickness)} />
                  {b.thickness < 6 && (
                    <path d={d} stroke={b.target.color} strokeOpacity=".28" fill="none" strokeWidth="6" />
                  )}
                  {active && match && (
                    <path
                      d={d}
                      stroke="var(--viz-ink)"
                      fill="none"
                      strokeOpacity=".45"
                      strokeWidth="1"
                      strokeDasharray="3 5"
                    />
                  )}
                  {active && match && !reduce && (
                    <circle r="2.5" fill="var(--viz-ink)" pointerEvents="none">
                      <animateMotion path={d} dur="1.55s" repeatCount="indefinite" />
                    </circle>
                  )}
                  <title>{label}</title>
                </g>
              );
            })}
            {[sources, targets].map((side, index) =>
              side.map((n) => (
                <rect
                  key={index + n.id}
                  x={index === 0 ? x - 4 : x2 - 1}
                  y={n.y - Math.max(4, n.length) / 2}
                  width="5"
                  height={Math.max(4, n.length)}
                  rx="2"
                  fill={n.color}
                  opacity={related(!index, n.id) ? 1 : 0.3}
                />
              )),
            )}
          </svg>
          {[sources, targets].map((side, index) =>
            side.map((n) => {
              const source = index === 0;
              const value = source ? { from: n.id } : { to: n.id };
              const pinned =
                !!selected &&
                (source ? selected.from === n.id && !selected.to : selected.to === n.id && !selected.from);
              return (
                <button
                  type="button"
                  key={index + n.id}
                  className="viz-flow-node"
                  data-side={source ? "left" : "right"}
                  aria-pressed={pinned}
                  title={n.label + " · " + n.count}
                  aria-label={n.label + " · " + n.count}
                  style={{
                    width: (source ? x : width - x2) - 8,
                    top: n.y,
                    opacity: related(source, n.id) ? 1 : 0.48,
                  }}
                  onClick={() => choose(value)}
                  onPointerEnter={(e) => {
                    if (e.pointerType !== "touch") hover(value);
                  }}
                  onPointerLeave={() => hover(null)}
                  onFocus={() => hover(value)}
                  onBlur={() => hover(null)}
                >
                  <span className="truncate">{n.label}</span>
                  <b style={{ color: n.color }}>{n.count}</b>
                </button>
              );
            }),
          )}
        </>
      )}
    </div>
  );
}
