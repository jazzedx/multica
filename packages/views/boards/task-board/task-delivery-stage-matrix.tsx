"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { formatWaitSpan } from "./task-board-format";
import {
  buildStageCells,
  type DeliveryStageSummary,
} from "./task-delivery-chart-model";
import { stageTone } from "./task-stage-data";

export const DOT_MATRIX_ROWS = 12;
const CELL_PX = 14;
const GAP_PX = 4;
const MIN_COLS = 12;
const MAX_COLS = 100;

const ROW_COLUMNS = "grid-cols-[minmax(0,1fr)_2.75rem_3.75rem_3rem]";

/**
 * Stage share as a dot matrix whose columns follow the available width, so a
 * wide canvas is filled instead of leaving a blank tail; the legend is a tidy
 * table beside it. A focused stage or bottleneck analysis dims everything
 * else.
 */
export function TaskDeliveryStageMatrix({
  stages,
  stageTones,
  stageLabel,
  focusStage,
  hoverStage,
  bottleneckMode,
  bottleneckKey,
  onToggleStage,
  onHoverStage,
}: {
  stages: readonly DeliveryStageSummary[];
  stageTones: ReadonlyMap<string, string>;
  stageLabel: (statusKey: string) => string;
  focusStage: string | null;
  hoverStage?: string | null;
  bottleneckMode: boolean;
  bottleneckKey: string | null;
  onToggleStage: (statusKey: string) => void;
  onHoverStage?: (statusKey: string | null) => void;
}) {
  const { t } = useBoardsT();
  const matrixRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const cols =
    width > 0
      ? Math.min(MAX_COLS, Math.max(MIN_COLS, Math.floor((width + GAP_PX) / (CELL_PX + GAP_PX))))
      : 20;
  const totalCells = cols * DOT_MATRIX_ROWS;
  const cells = useMemo(() => buildStageCells(stages, totalCells), [stages, totalCells]);
  const visibleStages = useMemo(() => stages.filter((stage) => stage.durationMs > 0), [stages]);
  const toneFor = (statusKey: string) => stageTones.get(statusKey) ?? stageTone(stages.length);
  const highlighted = (statusKey: string) => {
    if (hoverStage) return hoverStage === statusKey;
    if (focusStage) return focusStage === statusKey;
    if (bottleneckMode && bottleneckKey) return bottleneckKey === statusKey;
    return true;
  };
  const summaryParts = visibleStages.map((stage) =>
    t(($) => $.task.delivery.summary_part, { stage: stageLabel(stage.statusKey), pct: stage.sharePct }),
  );
  const summaryAria = t(($) => $.task.delivery.summary_aria, { parts: summaryParts.join(" · ") });

  useEffect(() => {
    const element = matrixRef.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex flex-wrap items-start gap-6">
      <div ref={matrixRef} className="min-w-64 flex-1">
        <div
          className="grid"
          style={{ gridTemplateColumns: `repeat(${cols}, ${CELL_PX}px)`, gap: GAP_PX }}
          role="img"
          aria-label={summaryAria}
        >
          {cells.map((statusKey, index) => (
            <span
              key={index}
              data-stage={statusKey ?? "empty"}
              className={cn(
                "aspect-square rounded-xs transition-opacity duration-150 ease-ui-out motion-reduce:transition-none",
                statusKey ? toneFor(statusKey) : "bg-muted",
                statusKey && highlighted(statusKey)
                  ? "opacity-100"
                  : "opacity-15 grayscale",
              )}
            />
          ))}
        </div>
      </div>

      <ul className="m-0 grid w-80 max-w-full shrink-0 list-none content-start gap-y-0.5 p-0 text-caption">
        <li
          className={cn(
            "grid items-center gap-x-3 px-1.5 pb-1 text-muted-foreground",
            ROW_COLUMNS,
          )}
        >
          <span>{t(($) => $.task.delivery.matrix_stage)}</span>
          <span className="text-right">{t(($) => $.task.delivery.matrix_share)}</span>
          <span className="text-right">{t(($) => $.task.delivery.matrix_avg)}</span>
          <span className="text-right">{t(($) => $.task.delivery.matrix_longest)}</span>
        </li>
        {visibleStages.map((stage) => {
          const focused = focusStage === stage.statusKey;
          const label = stageLabel(stage.statusKey);
          const dim = !highlighted(stage.statusKey);
          return (
            <li key={stage.statusKey}>
              <button
                type="button"
                aria-pressed={focused}
                aria-label={`${label} ${stage.sharePct}%`}
                onClick={() => onToggleStage(stage.statusKey)}
                onMouseEnter={() => onHoverStage?.(stage.statusKey)}
                onMouseLeave={() => onHoverStage?.(null)}
                className={cn(
                  "grid w-full items-center gap-x-3 rounded-sm px-1.5 py-0.5 text-left transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                  ROW_COLUMNS,
                  focused && "bg-surface-selected",
                  hoverStage === stage.statusKey && "bg-surface-selected",
                  bottleneckMode && stage.bottleneck && !focusStage && !hoverStage && "bg-surface-selected",
                  dim && "opacity-30",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn("inline-block size-2.5 shrink-0 rounded-xs", toneFor(stage.statusKey))}
                    aria-hidden
                  />
                  <span className={cn("min-w-0 truncate text-foreground", stage.bottleneck && "font-medium")}>
                    {label}
                  </span>
                  {stage.bottleneck ? (
                    <Badge variant="default">{t(($) => $.task.delivery.bottleneck_tag)}</Badge>
                  ) : null}
                </span>
                <span className="text-right tabular-nums text-foreground">{stage.sharePct}%</span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {formatWaitSpan(stage.avgMs)}
                </span>
                <span className="text-right tabular-nums text-muted-foreground">{stage.longestCount}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
