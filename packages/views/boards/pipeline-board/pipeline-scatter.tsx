"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@multica/ui/lib/utils";
import { SegmentedToggle } from "../../common/segmented-toggle";
import type { PipelineMergeRow } from "./pipeline-board-model";
import { SLOW_MERGE_HOURS, formatDurationHours } from "./pipeline-board-model";
import { useBoardsT } from "../i18n";

const LOG_LO = 0.2;
const LOG_HI = 240;

export type PipelineScatterFilter = "all" | "slow" | "unlinked" | "agent";

const SCATTER_FILTERS: PipelineScatterFilter[] = ["all", "slow", "unlinked", "agent"];

function logY(hours: number, height: number, top: number, bottom: number) {
  const h = Math.max(LOG_LO, Math.min(LOG_HI, hours));
  const ratio =
    (Math.log(h) - Math.log(LOG_LO)) / (Math.log(LOG_HI) - Math.log(LOG_LO));
  return top + (1 - ratio) * (height - top - bottom);
}

export function PipelineMergeScatter({
  merges,
  rangeSince,
  rangeUntil,
  selectedKey,
  onSelect,
  filter,
  onFilterChange,
}: {
  merges: PipelineMergeRow[];
  rangeSince: string;
  rangeUntil: string;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  filter: PipelineScatterFilter;
  onFilterChange: (next: PipelineScatterFilter) => void;
}) {
  const { t } = useBoardsT();
  const hostRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);

  const withWait = merges.filter((row) => row.waitHours != null);
  const canPlot = withWait.length > 0;

  const layout = useMemo(() => {
    const w = Math.max(320, width);
    const h = 190;
    const pad = { l: 44, r: 16, t: 14, b: 28 };
    const x0 = new Date(rangeSince).getTime();
    const x1 = new Date(rangeUntil).getTime();
    const xSpan = Math.max(1, x1 - x0);
    const xAt = (iso: string) => {
      const tms = new Date(iso).getTime();
      return pad.l + ((tms - x0) / xSpan) * (w - pad.l - pad.r);
    };
    return { w, h, pad, xAt };
  }, [rangeSince, rangeUntil, width]);

  useEffect(() => {
    const node = hostRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next) setWidth(Math.round(next));
    });
    ro.observe(node);
    setWidth(Math.round(node.clientWidth));
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onSelect(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSelect]);

  const toggleFilter = (key: PipelineScatterFilter) => {
    onFilterChange(filter === key && key !== "all" ? "all" : key);
  };

  return (
    <section className="space-y-1.5" aria-labelledby="pipeline-scatter-title">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="pipeline-scatter-title" className="text-label font-semibold">
            {t(($) => $.pipeline.scatter_title)}
          </h2>
          <p className="text-caption text-muted-foreground">{t(($) => $.pipeline.scatter_caption)}</p>
        </div>
        <SegmentedToggle
          size="board"
          value={filter}
          options={SCATTER_FILTERS.map(
            (key) => [key, t(($) => $.pipeline.scatter_filter[key])] as const,
          )}
          onChange={toggleFilter}
          aria-label={t(($) => $.pipeline.scatter_filter_label)}
        />
      </div>
      <div ref={hostRef} className="min-w-0 overflow-hidden">
        {!canPlot ? (
          <p className="px-1 py-8 text-center text-caption text-muted-foreground">
            {merges.length === 0
              ? t(($) => $.pipeline.scatter_empty)
              : t(($) => $.pipeline.scatter_wait_pending)}
          </p>
        ) : (
          <svg
            role="img"
            aria-label={t(($) => $.pipeline.scatter_title)}
            viewBox={`0 0 ${layout.w} ${layout.h}`}
            className="block h-[190px] w-full max-w-full text-muted-foreground"
            onClick={() => onSelect(null)}
          >
            <rect
              x={0}
              y={0}
              width={layout.w}
              height={layout.h}
              fill="transparent"
              className="cursor-default"
            />
            {[1, 6, 24, SLOW_MERGE_HOURS, 168].map((hours) => (
              <g key={hours}>
                <line
                  x1={layout.pad.l}
                  x2={layout.w - layout.pad.r}
                  y1={logY(hours, layout.h, layout.pad.t, layout.pad.b)}
                  y2={logY(hours, layout.h, layout.pad.t, layout.pad.b)}
                  className={cn("stroke-border", hours === SLOW_MERGE_HOURS && "stroke-warning")}
                  strokeDasharray={hours === SLOW_MERGE_HOURS ? "3 3" : undefined}
                />
                <text
                  x={layout.pad.l - 8}
                  y={logY(hours, layout.h, layout.pad.t, layout.pad.b) + 4}
                  textAnchor="end"
                  className="fill-muted-foreground text-[10px]"
                >
                  {hours < 24 ? `${hours}h` : hours === SLOW_MERGE_HOURS ? "3d" : hours === 168 ? "7d" : "1d"}
                </text>
              </g>
            ))}
            {withWait.map((row) => {
              const slow = (row.waitHours ?? 0) > SLOW_MERGE_HOURS;
              const plottedAt = row.createdAt ?? row.mergedAt;
              const cx = layout.xAt(plottedAt);
              const cy = logY(row.waitHours ?? LOG_LO, layout.h, layout.pad.t, layout.pad.b);
              const hit = selectedKey === row.key;
              return (
                <g
                  key={row.key}
                  tabIndex={0}
                  role="button"
                  className="cursor-pointer outline-none"
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect(hit ? null : row.key);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelect(hit ? null : row.key);
                    }
                  }}
                >
                  <title>
                    #{row.number} {row.title} · {formatDurationHours(row.waitHours ?? 0)}
                  </title>
                  <circle
                    cx={cx}
                    cy={cy}
                    r={hit ? 9 : 5}
                    className={cn(
                      row.isAgent ? "fill-brand stroke-background" : "fill-card stroke-brand",
                      slow && (row.isAgent ? "fill-warning stroke-background" : "stroke-warning"),
                      hit && "stroke-foreground stroke-2",
                    )}
                    strokeWidth={row.isAgent ? 1.5 : 2}
                  />
                </g>
              );
            })}
          </svg>
        )}
        <div className="mt-1.5 flex flex-wrap gap-x-3.5 gap-y-1 text-caption text-muted-foreground">
          <LegendChip
            active={filter === "agent"}
            onClick={() => toggleFilter("agent")}
            dotClassName="bg-brand"
          >
            {t(($) => $.pipeline.legend_agent)}
          </LegendChip>
          <LegendChip
            active={false}
            onClick={() => onFilterChange("all")}
            dotClassName="border-2 border-brand bg-card"
            ring
          >
            {t(($) => $.pipeline.legend_human)}
          </LegendChip>
          <LegendChip
            active={filter === "slow"}
            onClick={() => toggleFilter("slow")}
            dotClassName="bg-warning"
          >
            {t(($) => $.pipeline.legend_slow)}
          </LegendChip>
        </div>
      </div>
    </section>
  );
}

function LegendChip({
  children,
  dotClassName,
  active,
  onClick,
  ring,
}: {
  children: ReactNode;
  dotClassName: string;
  active: boolean;
  onClick: () => void;
  ring?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-surface-hover hover:text-foreground",
        active && "bg-surface-hover text-foreground",
      )}
      onClick={onClick}
    >
      <span
        className={cn(
          "inline-block size-2 shrink-0 align-middle",
          ring ? "rounded-full" : "rounded-full",
          dotClassName,
        )}
        aria-hidden
      />
      {children}
    </button>
  );
}