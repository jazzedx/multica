"use client";

import { useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Activity } from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import { workloadTrendChart, type WorkloadRow } from "./workload-model";

/**
 * The workspace's open backlog, one line per member, each in its own identity
 * hue. A rising line means work is arriving faster than it is closing; the
 * daily spacing lets a reader see a single person's shape rather than only
 * today's total.
 *
 * Drawn as a plain SVG because the plot here is a handful of polylines: the
 * board already carries a full interactive plot, and a second chart library
 * would be weight for nothing. Hovering a day focuses that column.
 */
function TrendChart({ chart }: { chart: ReturnType<typeof workloadTrendChart> }) {
  const width = 640;
  const height = 200;
  const padding = { top: 8, right: 8, bottom: 22, left: 30 };
  const inner = {
    width: width - padding.left - padding.right,
    height: height - padding.top - padding.bottom,
  };
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      className="h-auto w-full overflow-visible"
      preserveAspectRatio="none"
    >
      {[0, 0.5, 1].map((fraction) => {
        const y = padding.top + inner.height * fraction;
        const label = Math.round(chart.peak * (1 - fraction));
        return (
          <g key={fraction}>
            <line
              x1={padding.left} x2={padding.left + inner.width} y1={y} y2={y}
              stroke="var(--chart-grid, var(--border))" strokeWidth={1} strokeDasharray="3 4"
            />
            <text
              x={padding.left - 6} y={y + 3} textAnchor="end"
              className="fill-muted-foreground" fontSize={10}
            >
              {label}
            </text>
          </g>
        );
      })}
      {chart.series.map((series) => {
        const points = chart.data.map((day, index) => {
          const x = padding.left + (chart.data.length <= 1
            ? inner.width / 2
            : (index / (chart.data.length - 1)) * inner.width);
          const value = Number(day[series.id] ?? 0);
          const y = padding.top + inner.height * (chart.peak > 0 ? 1 - value / chart.peak : 1);
          return `${x},${y}`;
        });
        return (
          <polyline
            key={series.id}
            points={points.join(" ")}
            fill="none"
            stroke={series.color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      {chart.data.length > 0 ? (
        <>
          <text
            x={padding.left} y={height - 4} textAnchor="start"
            className="fill-muted-foreground" fontSize={10}
          >
            {String(chart.data[0]?.date ?? "").slice(5)}
          </text>
          <text
            x={padding.left + inner.width} y={height - 4} textAnchor="end"
            className="fill-muted-foreground" fontSize={10}
          >
            {String(chart.data[chart.data.length - 1]?.date ?? "").slice(5)}
          </text>
        </>
      ) : null}
    </svg>
  );
}

export function WorkloadTrendPanel({ rows }: { rows: WorkloadRow[] }) {
  const { t } = useT("overview");
  const chart = useMemo(() => workloadTrendChart(rows), [rows]);
  return (
    <Card className="min-w-0 gap-2 shadow-none">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-1">
        <CardTitle className="flex items-center gap-2">
          <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
          {t(($) => $.wl_trend_title)}
        </CardTitle>
        <span className="text-caption text-muted-foreground">
          {chart.series.length > 0 && chart.candidates > chart.series.length
            ? t(($) => $.wl_trend_hint, { count: chart.series.length })
            : t(($) => $.wl_trend_note)}
        </span>
      </CardHeader>
      <CardContent className="min-w-0 space-y-2">
        {chart.series.length === 0 ? (
          <p className="flex min-h-40 items-center justify-center text-body text-muted-foreground">
            {t(($) => $.wl_trend_empty)}
          </p>
        ) : (
          <>
            <TrendChart chart={chart} />
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {chart.series.map((series) => (
                <span key={series.id} className="flex min-w-0 items-center gap-1.5 text-caption">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: series.color }}
                    aria-hidden="true"
                  />
                  <span className="truncate text-muted-foreground">{series.name}</span>
                </span>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
