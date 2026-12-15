"use client";

import { useMemo } from "react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@multica/ui/components/ui/chart";
import {
  formatActivityChartDay,
  formatActivityChartTooltipDay,
} from "./activity-time";
export type ModePoint = {
  date: string;
  values: (number | null)[];
  total: number | null;
};

function compactTick(value: number) {
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

export function ActivityTrendChart({
  mode,
  points,
  locale,
  timeZone,
  labels,
}: {
  mode: "trend_events" | "trend_lines";
  points: ModePoint[];
  locale: string;
  timeZone: string;
  labels: {
    events: string;
    added: string;
    removed: string;
    trend: string;
    trendLine: string;
    unknown: string;
  };
}) {
  const chartData = useMemo(
    () =>
      points.map((p) => {
        const events = p.values[0] ?? null;
        const added = mode === "trend_lines" ? (p.values[0] ?? null) : null;
        const removed = mode === "trend_lines" ? (p.values[1] ?? null) : null;
        const toPlot = (v: number | null) => v;
        return {
          date: p.date,
          label: formatActivityChartDay(p.date, locale),
          events: toPlot(events),
          eventsLine: toPlot(events),
          added: toPlot(added),
          removed: toPlot(removed),
          total: toPlot(p.total),
        };
      }),
    [locale, mode, points],
  );

  const config = useMemo((): ChartConfig => {
    if (mode === "trend_events") {
      return {
        events: { label: labels.events, color: "var(--chart-2)" },
        eventsLine: { label: labels.trendLine, color: "var(--chart-4)" },
      };
    }
    return {
      added: { label: labels.added, color: "var(--success)" },
      removed: { label: labels.removed, color: "var(--destructive)" },
      total: { label: labels.trend, color: "var(--chart-1)" },
    };
  }, [labels, mode]);

  const dualAxis = mode === "trend_lines";

  return (
    <ChartContainer config={config} className="aspect-[3/1] h-56 w-full min-w-0">
      <ComposedChart
        data={chartData}
        margin={{ top: 8, right: dualAxis ? 4 : 0, left: 0, bottom: 0 }}
      >
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="label"
          tickLine={false}
          axisLine={false}
          tickMargin={10}
          interval="preserveStartEnd"
          minTickGap={24}
        />
        <YAxis
          yAxisId="left"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          width="auto"
          allowDecimals={false}
          tickFormatter={compactTick}
        />
        {dualAxis && (
          <YAxis
            yAxisId="right"
            orientation="right"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            width="auto"
            allowDecimals={false}
            tickFormatter={compactTick}
          />
        )}
        <ChartTooltip
          cursor={{ stroke: "var(--border)", strokeWidth: 1, strokeDasharray: "4 4" }}
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) => {
                const row = payload?.[0]?.payload as { date?: string } | undefined;
                return row?.date
                  ? formatActivityChartTooltipDay(row.date, locale, timeZone)
                  : null;
              }}
              formatter={(value, name) => {
                const label =
                  config[String(name)]?.label ?? String(name);
                if (value == null || value === "")
                  return `${labels.unknown} ${label}`;
                const formatted =
                  typeof value === "number"
                    ? value.toLocaleString()
                    : String(value);
                return `${formatted} ${label}`;
              }}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        {mode === "trend_events" ? (
          <>
            <Bar
              yAxisId="left"
              dataKey="events"
              fill="var(--color-events)"
              radius={[4, 4, 0, 0]}
              maxBarSize={36}
              isAnimationActive={false}
            />
            <Line
              yAxisId="left"
              type="monotone"
              dataKey="eventsLine"
              stroke="var(--color-eventsLine)"
              strokeWidth={2}
              dot={false}
              activeDot={{
                r: 5,
                strokeWidth: 2,
                fill: "var(--background)",
                stroke: "var(--color-eventsLine)",
              }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </>
        ) : (
          <>
            <Bar
              yAxisId="left"
              dataKey="added"
              fill="var(--color-added)"
              radius={[4, 4, 0, 0]}
              maxBarSize={22}
              isAnimationActive={false}
            />
            <Bar
              yAxisId="left"
              dataKey="removed"
              fill="var(--color-removed)"
              radius={[4, 4, 0, 0]}
              maxBarSize={22}
              isAnimationActive={false}
            />
            <Line
              yAxisId="right"
              type="monotone"
              dataKey="total"
              stroke="var(--color-total)"
              strokeWidth={2}
              dot={false}
              activeDot={{
                r: 5,
                strokeWidth: 2,
                fill: "var(--background)",
                stroke: "var(--color-total)",
              }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </>
        )}
      </ComposedChart>
    </ChartContainer>
  );
}