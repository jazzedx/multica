"use client";

import { useState, type PointerEvent } from "react";
import { Activity } from "@multica/ui/icons";
import { useT } from "../../../i18n";
import { PlotFrame, usePlotSize } from "../../../common/plot-frame";
import {
  TREND_TOTAL_ID,
  trendAxisTicks,
  trendDateLabel,
  trendDateTitle,
  trendXTickIndices,
  workloadTrendChart,
  type WorkloadTrendChart,
  type WorkloadTrendGranularity,
} from "./workload-model";
import type { DashboardWorkloadProjectTrend, DashboardWorkloadTrendPoint } from "@multica/core/types";

const LEFT = 40;
const RIGHT = 16;
const TOP = 14;
const BOTTOM = 24;

function TrendPlot({
  chart,
  granularity,
}: {
  chart: WorkloadTrendChart;
  granularity: WorkloadTrendGranularity;
}) {
  const { t } = useT("overview");
  const { ref, width, height } = usePlotSize();
  const [hovered, setHovered] = useState<number | null>(null);
  const count = chart.data.length;
  const plotWidth = Math.max(0, width - LEFT - RIGHT);
  const base = Math.max(40, height - BOTTOM);
  const { ceiling, ticks } = trendAxisTicks(chart.peak);
  const xOf = (index: number) =>
    count <= 1 ? LEFT + plotWidth / 2 : LEFT + (index / (count - 1)) * plotWidth;
  const yOf = (value: number) => base - (Math.max(0, value) / ceiling) * (base - TOP);
  const rows = chart.data.map((day, index) => ({
    date: String(day.date ?? ""),
    x: xOf(index),
    values: chart.series.map((series) => ({
      series,
      value: Number(day[series.id] ?? 0),
    })),
  }));
  const point = hovered === null ? null : rows[hovered];
  const tipWidth = 168;
  const tipX = point ? Math.min(Math.max(point.x - tipWidth / 2, 0), Math.max(0, width - tipWidth)) : 0;
  const position = (event: PointerEvent<HTMLDivElement>) => {
    if (!count) return 0;
    if (count <= 1) return 0;
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - box.left - LEFT) / Math.max(1, plotWidth);
    return Math.min(count - 1, Math.max(0, Math.round(ratio * (count - 1))));
  };
  // Every bucket gets a label when the plot is wide enough; dense ranges
  // (30/90 days) fall back to evenly spaced labels that keep both ends.
  const labelWidth = granularity === "hour" ? 44 : 40;
  const xTicks = trendXTickIndices(count, Math.floor(plotWidth / labelWidth));
  // A handful of points reads better with a dot on every value.
  const showDots = count <= 24;
  return (
    <div
      ref={ref}
      className="viz-trend-plot"
      role="img"
      aria-label={`${t(($) => $.wl_trend_title)} · ${t(($) => $.wl_trend_note)}`}
      onPointerMove={(event) => {
        if (event.pointerType === "touch") return;
        setHovered(position(event));
      }}
      onPointerLeave={() => setHovered(null)}
    >
      {width > 0 && height > 0 ? (
        <svg width={width} height={height} aria-hidden="true">
          {ticks.map((value) => {
            const y = yOf(value);
            return (
              <g key={value}>
                <line
                  x1={LEFT}
                  x2={width - RIGHT}
                  y1={y}
                  y2={y}
                  stroke="var(--viz-line)"
                  strokeDasharray={value ? "3 5" : undefined}
                />
                <text x={LEFT - 10} y={y} dy=".32em" textAnchor="end" fill="var(--viz-muted)">
                  {value}
                </text>
              </g>
            );
          })}
          {xTicks.map((index) => {
            const row = rows[index]!;
            const anchor = count === 1 ? "middle" : index === 0 ? "start" : index === count - 1 ? "end" : "middle";
            return (
              <text key={index} x={row.x} y={height - 6} textAnchor={anchor} fill="var(--viz-muted)">
                {trendDateLabel(row.date, granularity)}
              </text>
            );
          })}
          {point && (
            <line
              x1={point.x}
              x2={point.x}
              y1={TOP - 4}
              y2={base}
              stroke="var(--viz-ink)"
              strokeOpacity=".28"
              strokeDasharray="3 3"
            />
          )}
          {chart.series.map((series) => {
            const points = rows.map((row) => ({
              x: row.x,
              y: yOf(row.values.find((item) => item.series.id === series.id)?.value ?? 0),
            }));
            const d = points.length === 0
              ? ""
              : points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(" ");
            return (
              <g key={series.id}>
                <path
                  d={d}
                  fill="none"
                  stroke={series.color}
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {showDots &&
                  points.map((point, index) => (
                    <circle key={index} cx={point.x} cy={point.y} r={2.2} fill={series.color} />
                  ))}
              </g>
            );
          })}
          {point &&
            point.values.map(({ series, value }) => (
              <circle
                key={series.id}
                cx={point.x}
                cy={yOf(value)}
                r={3}
                fill="var(--viz-bg)"
                stroke={series.color}
                strokeWidth={1.8}
              />
            ))}
        </svg>
      ) : null}
      {point ? (
        <div
          className="viz-trend-tip"
          style={{ width: tipWidth, transform: `translateX(${tipX}px)` }}
        >
          <b>{trendDateTitle(point.date, granularity)}</b>
          {[...point.values]
            .sort((a, b) => b.value - a.value)
            .map(({ series, value }) => (
              <span key={series.id}>
                <span className="viz-swatch" style={{ color: series.color }} />
                <span className="truncate">{series.name}</span>
                <b>{value}</b>
              </span>
            ))}
        </div>
      ) : null}
    </div>
  );
}

export function WorkloadTrendPanel({
  total,
  projects,
  granularity = "day",
}: {
  total: DashboardWorkloadTrendPoint[];
  projects: DashboardWorkloadProjectTrend[];
  granularity?: WorkloadTrendGranularity;
}) {
  const { t } = useT("overview");
  const chart = workloadTrendChart(
    { total, projects },
    { total: t(($) => $.wl_trend_total), noProject: t(($) => $.usage_no_project) },
  );
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const visibleSeries = chart.series.filter((series) => !hidden.has(series.id));
  const visibleChart = visibleSeries.length === chart.series.length
    ? chart
    : (() => {
        let peak = 0;
        for (const row of chart.data) {
          for (const series of visibleSeries) {
            const value = Number(row[series.id] ?? 0);
            if (Number.isFinite(value) && value > peak) peak = value;
          }
        }
        return { ...chart, series: visibleSeries, peak };
      })();
  const last = chart.data[chart.data.length - 1];
  const plottedProjects = chart.series.filter((series) => series.id !== TREND_TOTAL_ID).length;
  return (
    <PlotFrame
      id="trend"
      title={t(($) => $.wl_trend_title)}
      icon={<Activity />}
      className="min-w-0"
      caption={
        <span className="viz-note">
          {plottedProjects > 0 && chart.candidates > plottedProjects
            ? t(($) => $.wl_trend_hint, { count: plottedProjects })
            : t(($) => $.wl_trend_note)}
        </span>
      }
    >
      <div className="viz-trend-body">
        {chart.series.length === 0 || !last ? (
          <p className="viz-trend-empty">{t(($) => $.wl_trend_empty)}</p>
        ) : (
          <>
            <TrendPlot chart={visibleChart} granularity={granularity} />
            <div className="viz-trend-legend">
              {chart.series.map((series) => (
                <button
                  key={series.id}
                  type="button"
                  aria-pressed={!hidden.has(series.id)}
                  onClick={() => toggle(series.id)}
                >
                  <span className="viz-swatch" style={{ color: series.color }} />
                  <span className="truncate">{series.name}</span>
                  <b>{Number(last[series.id] ?? 0)}</b>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </PlotFrame>
  );
}
