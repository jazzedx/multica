"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { curveMonotoneX, line as d3Line } from "d3-shape";
import type { TrendKey, TrendPoint } from "./platform-board-model";
import { dateTickIndexesForWidth, niceAxis, shortDate, trendValues } from "./platform-board-model";
import { formatTokenCount } from "@multica/views/common/format-token-count";
import { usePlatformBoardT } from "./i18n";

// The board's charts are drawn in the same SVG grammar as the mock and the
// code pipeline board: light grid, nice ticks, no tooltip chrome beyond a
// small label row.

const DESIGN_WIDTH = 1160;
const MAX_HEIGHT_SCALE = 1.75;
const TREND_HEIGHT = 186;
const TREND_TOP = 16;
const TREND_BOTTOM = 18;

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * Draw a chart at its container's real pixel width instead of stretching a
 * fixed design-width viewBox. Labels, strokes and markers keep their size on
 * wide screens, the plot grows taller up to a cap so it does not flatten, and
 * the date axis adds ticks as the canvas widens. Falls back to the design
 * width before measurement (SSR, tests, hidden panels).
 */
function useChartLayout(baseHeight: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DESIGN_WIDTH);
  useIsomorphicLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setWidth((old) => (old === next ? old : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const height = Math.round(
    Math.min(baseHeight * MAX_HEIGHT_SCALE, Math.max(baseHeight, (width * baseHeight) / DESIGN_WIDTH)),
  );
  return { ref, width, height };
}

// The prototype's categorical palette: four distinct hues so the four
// dimensions read apart in the multi-line state (the sequential chart ramp
// sits too close on one hue).
export const TREND_COLORS: Record<TrendKey, string> = {
  members: "var(--chart-cat-1)",
  created: "var(--chart-cat-3)",
  completed: "var(--chart-cat-6)",
  commits: "var(--chart-cat-2)",
};

function linePath(
  values: readonly (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number,
): string {
  let path = "";
  let penDown = false;
  values.forEach((value, index) => {
    if (value === null) {
      penDown = false;
      return;
    }
    path += `${penDown ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)} `;
    penDown = true;
  });
  return path.trim();
}

function areaPath(
  values: readonly (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number,
  base: number,
): string {
  const line = linePath(values, x, y);
  if (!line) return "";
  const known = values.map((value, index) => (value === null ? -1 : index)).filter((index) => index >= 0);
  if (known.length === 0) return "";
  const first = known[0]!;
  const last = known[known.length - 1]!;
  return `${line} L ${x(last).toFixed(1)} ${base} L ${x(first).toFixed(1)} ${base} Z`;
}

function lastKnown(values: readonly (number | null)[]): { index: number; value: number } | null {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = values[index];
    if (value !== null && value !== undefined) return { index, value };
  }
  return null;
}

export interface TrendChartProps {
  current: readonly TrendPoint[];
  previous: readonly TrendPoint[];
  /** The one dimension shown alone; null is the multi-line state. */
  solo: TrendKey | null;
  /** Show the four real values of one day; tests and the page can pin one. */
  hoveredIndex?: number | null;
}

export function TrendChart({ current, previous, solo, hoveredIndex = null }: TrendChartProps) {
  const { t } = usePlatformBoardT();
  const { ref, width, height } = useChartLayout(TREND_HEIGHT);
  const [hover, setHover] = useState<number | null>(null);
  const activeIndex = hoveredIndex ?? hover;
  const days = current.length;
  const labels = {
    members: t(($) => $.trend.dimensions.members),
    created: t(($) => $.trend.dimensions.created),
    completed: t(($) => $.trend.dimensions.completed),
    commits: t(($) => $.trend.dimensions.commits),
  };
  const units = {
    members: t(($) => $.trend.units.members),
    created: t(($) => $.trend.units.created),
    completed: t(($) => $.trend.units.completed),
    commits: t(($) => $.trend.units.commits),
  };

  if (days === 0) return null;

  const keys: TrendKey[] = solo ? [solo] : ["members", "created", "completed", "commits"];
  const padLeft = solo ? 46 : 8;
  const padRight = solo ? 54 : 8;
  const base = height - TREND_BOTTOM;
  const plotWidth = Math.max(width - padLeft - padRight, 1);
  const x = (index: number) => (days === 1 ? padLeft : padLeft + (index * plotWidth) / (days - 1));
  const ticks = dateTickIndexesForWidth(days, plotWidth, DESIGN_WIDTH - padLeft - padRight);
  const soloValues = solo ? trendValues(current, solo) : [];
  const soloPrevious = solo ? trendValues(previous, solo) : [];
  const rawMax = solo
    ? Math.max(0, ...soloValues.filter((v): v is number => v !== null), ...soloPrevious.filter((v): v is number => v !== null))
    : 0;
  const axis = niceAxis(rawMax);
  const ySolo = (value: number) => base - (value / axis.max) * (base - TREND_TOP - 6);
  const yMulti = (value: number, peak: number) =>
    base - (peak > 0 ? value / peak : 0) * 0.92 * (base - TREND_TOP - 6);

  const hovered = activeIndex !== null && activeIndex >= 0 && activeIndex < days ? activeIndex : null;
  const hoverPoint = hovered !== null ? current[hovered] : null;
  const hoverLeft = hovered !== null ? (x(hovered) / width) * 100 : 0;

  return (
    <div ref={ref} className="relative w-full" data-testid="trend-chart" data-state={solo ? "solo" : "multi"}>
      <svg
        role="img"
        aria-label={t(($) => $.trend.chart_label)}
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        onMouseMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          if (box.width <= 0) return;
          const fraction = (event.clientX - box.left) / box.width;
          const svgX = fraction * width;
          const index =
            days === 1 ? 0 : Math.round(((svgX - padLeft) / plotWidth) * (days - 1));
          setHover(Math.min(days - 1, Math.max(0, index)));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {ticks.map((index) => (
          <text
            key={`x-${index}`}
            x={x(index)}
            y={height - 4}
            textAnchor={index === 0 ? "start" : index === days - 1 ? "end" : "middle"}
            fill="var(--muted-foreground)"
            fontSize={10}
          >
            {shortDate(current[index]!.date)}
          </text>
        ))}

        {solo ? (
          <g data-testid="trend-axis">
            {axis.ticks.map((value) => (
              <g key={`y-${value}`}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={ySolo(value)}
                  y2={ySolo(value)}
                  stroke="var(--border)"
                  strokeDasharray={value === 0 ? undefined : "2 4"}
                />
                <text
                  x={padLeft - 6}
                  y={ySolo(value) + 3}
                  textAnchor="end"
                  fill="var(--muted-foreground)"
                  fontSize={10}
                >
                  {value.toLocaleString()}
                </text>
              </g>
            ))}
            <text x={padLeft - 6} y={TREND_TOP - 4} textAnchor="end" fill="var(--muted-foreground)" fontSize={10}>
              {units[solo]}
            </text>
            {soloPrevious.length > 0 ? (
              <path
                data-testid="trend-previous"
                d={linePath(soloPrevious, x, ySolo)}
                fill="none"
                stroke="var(--muted-foreground)"
                strokeWidth={1.5}
                strokeDasharray="4 4"
              />
            ) : null}
            <path
              d={areaPath(soloValues, x, ySolo, base)}
              fill={TREND_COLORS[solo]}
              fillOpacity={0.08}
            />
            <path
              data-testid="trend-current"
              d={linePath(soloValues, x, ySolo)}
              fill="none"
              stroke={TREND_COLORS[solo]}
              strokeWidth={2}
            />
            {(() => {
              const last = lastKnown(soloValues);
              if (!last) return null;
              return (
                <g>
                  <circle
                    cx={x(last.index)}
                    cy={ySolo(last.value)}
                    r={3.5}
                    fill={TREND_COLORS[solo]}
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                  <text
                    data-testid="trend-end-current"
                    x={width - 4}
                    y={ySolo(last.value) - 10}
                    textAnchor="end"
                    fill="var(--foreground)"
                    fontSize={12}
                    fontWeight={500}
                  >
                    {last.value.toLocaleString()}
                  </text>
                </g>
              );
            })()}
            {(() => {
              const lastPrev = lastKnown(soloPrevious);
              if (!lastPrev) return null;
              return (
                <text
                  data-testid="trend-end-previous"
                  x={width - 4}
                  y={ySolo(lastPrev.value) - 10}
                  textAnchor="end"
                  fill="var(--muted-foreground)"
                  fontSize={11}
                >
                  {t(($) => $.trend.previous_value, { value: lastPrev.value.toLocaleString() })}
                </text>
              );
            })()}
          </g>
        ) : (
          <g data-testid="trend-multi">
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={TREND_TOP + (base - TREND_TOP) * 0.5}
              y2={TREND_TOP + (base - TREND_TOP) * 0.5}
              stroke="var(--border)"
              strokeDasharray="2 4"
            />
            {keys.map((key) => {
              const values = trendValues(current, key);
              const peak = Math.max(0, ...values.filter((v): v is number => v !== null));
              return (
                <path
                  key={key}
                  data-testid={`trend-line-${key}`}
                  d={linePath(values, x, (value) => yMulti(value, peak))}
                  fill="none"
                  stroke={TREND_COLORS[key]}
                  strokeWidth={2}
                />
              );
            })}
          </g>
        )}

        <line
          x1={padLeft}
          x2={width - padRight}
          y1={base + 0.5}
          y2={base + 0.5}
          stroke="var(--border)"
        />
        {hovered !== null ? (
          <g data-testid="trend-hover-line">
            <line
              x1={x(hovered)}
              x2={x(hovered)}
              y1={TREND_TOP}
              y2={base}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.4}
              strokeDasharray="2 3"
            />
          </g>
        ) : null}
      </svg>
      {hoverPoint ? (
        <div
          role="status"
          data-testid="trend-hover-values"
          className="pointer-events-none absolute top-2 z-10 min-w-32 rounded-md border border-border bg-surface-raised px-2.5 py-2 text-caption shadow-menu"
          style={{
            left: `${Math.min(80, Math.max(0, hoverLeft))}%`,
            transform: "translateX(-50%)",
          }}
        >
          <div className="mb-1 font-medium text-foreground">{shortDate(hoverPoint.date)}</div>
          {(Object.keys(labels) as TrendKey[]).map((key) => (
            <div key={key} className="flex items-center justify-between gap-3 text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-full" style={{ background: TREND_COLORS[key] }} />
                {labels[key]}
              </span>
              <span className="tabular-nums text-foreground">
                {hoverPoint[key] === null ? t(($) => $.unavailable) : hoverPoint[key]!.toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const TASK_HEIGHT = 210;
const TASK_TOP = 26;
const TASK_LEFT = 34;
const TASK_RIGHT = 8;
const TASK_BOTTOM = 22;

export interface TaskCompletionChartProps {
  points: readonly TrendPoint[];
}

/** Daily bars (created beside completed) with a smooth line and dots per series. */
export function TaskCompletionChart({ points }: TaskCompletionChartProps) {
  const { t } = usePlatformBoardT();
  const { ref, width, height } = useChartLayout(TASK_HEIGHT);
  const days = points.length;
  if (days === 0) return null;
  const created = points.map((point) => point.created);
  const completed = points.map((point) => point.completed);
  const rawMax = Math.max(0, ...created.filter((v): v is number => v !== null), ...completed.filter((v): v is number => v !== null));
  const axis = niceAxis(rawMax);
  const base = height - TASK_BOTTOM;
  const plotHeight = base - TASK_TOP;
  const plotWidth = Math.max(width - TASK_LEFT - TASK_RIGHT, 1);
  const step = plotWidth / days;
  const barWidth = Math.max(step * 0.26, 2);
  const cx = (index: number) => TASK_LEFT + index * step + step / 2;
  const y = (value: number) => base - (value / axis.max) * plotHeight;

  const smooth = (values: readonly (number | null)[], color: string) => {
    const path = d3Line<number | null>()
      .defined((value) => value !== null)
      .x((_, index) => cx(index))
      .y((value) => y(value ?? 0))
      .curve(curveMonotoneX)(values as (number | null)[]) ?? "";
    return (
      <g>
        <path d={path} fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
        {values.map((value, index) =>
          value !== null && value > 0 ? (
            <circle
              key={`dot-${index}`}
              cx={cx(index)}
              cy={y(value)}
              r={2}
              fill={color}
              stroke="var(--card)"
              strokeWidth={1}
            />
          ) : null,
        )}
      </g>
    );
  };

  const bars = (values: readonly (number | null)[], color: string, side: "left" | "right") =>
    values.map((value, index) => {
      if (value === null || value <= 0) return null;
      const barX = side === "left" ? cx(index) - barWidth - 1 : cx(index) + 1;
      const barHeight = (value / axis.max) * plotHeight;
      return (
        <g key={`bar-${side}-${index}`}>
          <rect
            x={barX}
            y={base - barHeight}
            width={barWidth}
            height={barHeight}
            rx={1.5}
            fill={color}
            fillOpacity={0.75}
          />
          <text
            x={barX + barWidth / 2}
            y={base - barHeight - 3}
            textAnchor="middle"
            fill={color}
            fontSize={8}
            fontWeight={500}
          >
            {value}
          </text>
        </g>
      );
    });

  const dateTicks =
    days <= 7
      ? points.map((_, index) => index)
      : dateTickIndexesForWidth(days, plotWidth, DESIGN_WIDTH - TASK_LEFT - TASK_RIGHT);

  return (
    <div ref={ref} className="w-full">
      <svg
        role="img"
        aria-label={t(($) => $.tasks.chart_label)}
        data-testid="task-chart"
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        {axis.ticks.map((value) => (
          <g key={`ty-${value}`}>
            <line
              x1={TASK_LEFT}
              x2={width - TASK_RIGHT}
              y1={y(value)}
              y2={y(value)}
              stroke="var(--border)"
              strokeDasharray={value === 0 ? undefined : "2 4"}
            />
            <text x={TASK_LEFT - 6} y={y(value) + 3} textAnchor="end" fill="var(--muted-foreground)" fontSize={10}>
              {value.toLocaleString()}
            </text>
          </g>
        ))}
        <text x={TASK_LEFT - 6} y={14} textAnchor="end" fill="var(--muted-foreground)" fontSize={10}>
          {t(($) => $.trend.units.created)}
        </text>
        {bars(created, "var(--info)", "left")}
        {bars(completed, "var(--success)", "right")}
        {smooth(created, "var(--info)")}
        {smooth(completed, "var(--success)")}
        {dateTicks.map((index) => (
          <text
            key={`tx-${index}`}
            x={cx(index)}
            y={height - 5}
            textAnchor={index === 0 ? "start" : index === days - 1 ? "end" : "middle"}
            fill="var(--muted-foreground)"
            fontSize={10}
          >
            {shortDate(points[index]!.date)}
          </text>
        ))}
      </svg>
    </div>
  );
}

const AGENT_HEIGHT = 200;
const AGENT_TOP = 24;
const AGENT_LEFT = 34;
const AGENT_RIGHT = 8;
const AGENT_BOTTOM = 22;

export interface AgentRunsChartProps {
  daily: readonly {
    date: string;
    runs: number | null;
    runs_succeeded: number | null;
    runs_failed: number | null;
    runs_cancelled: number | null;
  }[];
}

/** Daily agent runs as stacked bars: succeeded, failed and cancelled. */
export function AgentRunsChart({ daily }: AgentRunsChartProps) {
  const { t } = usePlatformBoardT();
  const { ref, width, height } = useChartLayout(AGENT_HEIGHT);
  const days = daily.length;
  if (days === 0) return null;
  const totalOf = (row: AgentRunsChartProps["daily"][number]) =>
    (row.runs_succeeded ?? 0) + (row.runs_failed ?? 0) + (row.runs_cancelled ?? 0);
  const rawMax = Math.max(0, ...daily.map(totalOf));
  const axis = niceAxis(rawMax);
  const base = height - AGENT_BOTTOM;
  const plotHeight = base - AGENT_TOP;
  const plotWidth = Math.max(width - AGENT_LEFT - AGENT_RIGHT, 1);
  const step = plotWidth / days;
  const barWidth = Math.max(step * 0.52, 2);
  const cx = (index: number) => AGENT_LEFT + index * step + step / 2;
  const y = (value: number) => base - (value / axis.max) * plotHeight;
  const dateTicks = dateTickIndexesForWidth(days, plotWidth, DESIGN_WIDTH - AGENT_LEFT - AGENT_RIGHT);
  const parts = [
    { key: "succeeded", value: (row: AgentRunsChartProps["daily"][number]) => row.runs_succeeded ?? 0, color: "var(--success)" },
    { key: "failed", value: (row: AgentRunsChartProps["daily"][number]) => row.runs_failed ?? 0, color: "var(--warning)" },
    { key: "cancelled", value: (row: AgentRunsChartProps["daily"][number]) => row.runs_cancelled ?? 0, color: "var(--muted-foreground)" },
  ];

  return (
    <div ref={ref} className="w-full">
      <svg
        role="img"
        aria-label={t(($) => $.agents.daily_chart_label)}
        data-testid="agent-runs-chart"
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        {axis.ticks.map((value) => (
          <g key={`ay-${value}`}>
            <line
              x1={AGENT_LEFT}
              x2={width - AGENT_RIGHT}
              y1={y(value)}
              y2={y(value)}
              stroke="var(--border)"
              strokeDasharray={value === 0 ? undefined : "2 4"}
            />
            <text x={AGENT_LEFT - 6} y={y(value) + 3} textAnchor="end" fill="var(--muted-foreground)" fontSize={10}>
              {value.toLocaleString()}
            </text>
          </g>
        ))}
        {daily.map((row, index) => {
          let offset = 0;
          return (
            <g key={`ab-${row.date}`}>
              {parts.map((part) => {
                const value = part.value(row);
                if (value <= 0) return null;
                const segmentHeight = (value / axis.max) * plotHeight;
                const top = base - ((offset + value) / axis.max) * plotHeight;
                offset += value;
                return (
                  <rect
                    key={`ab-${row.date}-${part.key}`}
                    x={cx(index) - barWidth / 2}
                    y={top}
                    width={barWidth}
                    height={segmentHeight}
                    fill={part.color}
                    fillOpacity={0.85}
                  />
                );
              })}
            </g>
          );
        })}
        {dateTicks.map((index) => (
          <text
            key={`ax-${index}`}
            x={cx(index)}
            y={height - 5}
            textAnchor={index === 0 ? "start" : index === days - 1 ? "end" : "middle"}
            fill="var(--muted-foreground)"
            fontSize={10}
          >
            {shortDate(daily[index]!.date)}
          </text>
        ))}
      </svg>
    </div>
  );
}

const USAGE_HEIGHT = 160;
const USAGE_TOP = 20;
const USAGE_LEFT = 52;
const USAGE_RIGHT = 8;
const USAGE_BOTTOM = 22;

export interface UsageTrendChartProps {
  points: readonly { date: string; tokens: number }[];
}

/** A workspace's daily token consumption as bars. */
export function UsageTrendChart({ points }: UsageTrendChartProps) {
  const { t } = usePlatformBoardT();
  const { ref, width, height } = useChartLayout(USAGE_HEIGHT);
  const days = points.length;
  if (days === 0) return null;
  const rawMax = Math.max(0, ...points.map((point) => point.tokens));
  const axis = niceAxis(rawMax);
  const base = height - USAGE_BOTTOM;
  const plotHeight = base - USAGE_TOP;
  const plotWidth = Math.max(width - USAGE_LEFT - USAGE_RIGHT, 1);
  const step = plotWidth / days;
  const barWidth = Math.max(step * 0.52, 2);
  const cx = (index: number) => USAGE_LEFT + index * step + step / 2;
  const y = (value: number) => base - (value / axis.max) * plotHeight;
  const dateTicks = dateTickIndexesForWidth(days, plotWidth, DESIGN_WIDTH - USAGE_LEFT - USAGE_RIGHT);

  return (
    <div ref={ref} className="w-full">
      <svg
        role="img"
        aria-label={t(($) => $.models.usage_trend)}
        data-testid="usage-trend-chart"
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        {axis.ticks.map((value) => (
          <g key={`uy-${value}`}>
            <line
              x1={USAGE_LEFT}
              x2={width - USAGE_RIGHT}
              y1={y(value)}
              y2={y(value)}
              stroke="var(--border)"
              strokeDasharray={value === 0 ? undefined : "2 4"}
            />
            <text x={USAGE_LEFT - 6} y={y(value) + 3} textAnchor="end" fill="var(--muted-foreground)" fontSize={10}>
              {formatTokenCount(value)}
            </text>
          </g>
        ))}
        {points.map((point, index) =>
          point.tokens > 0 ? (
            <rect
              key={`ub-${point.date}`}
              x={cx(index) - barWidth / 2}
              y={y(point.tokens)}
              width={barWidth}
              height={base - y(point.tokens)}
              rx={1.5}
              fill="var(--info)"
              fillOpacity={0.75}
            />
          ) : null,
        )}
        {dateTicks.map((index) => (
          <text
            key={`ux-${index}`}
            x={cx(index)}
            y={height - 5}
            textAnchor={index === 0 ? "start" : index === days - 1 ? "end" : "middle"}
            fill="var(--muted-foreground)"
            fontSize={10}
          >
            {shortDate(points[index]!.date)}
          </text>
        ))}
      </svg>
    </div>
  );
}
