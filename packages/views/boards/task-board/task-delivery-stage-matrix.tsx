"use client";

import { useMemo } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { formatWaitSpan } from "./task-board-format";
import {
  buildStageCells,
  type DeliveryStageSummary,
} from "./task-delivery-chart-model";
import { stageTone } from "./task-stage-data";

export const DOT_MATRIX_COLS = 20;
export const DOT_MATRIX_ROWS = 12;
const DOT_MATRIX_CELLS = DOT_MATRIX_COLS * DOT_MATRIX_ROWS;

const ROW_COLUMNS = "grid-cols-[minmax(0,1fr)_3.25rem_4.5rem_3.5rem]";

/**
 * Stage share as a dot matrix (each cell is half a percent of all stage
 * time), with the legend as a tidy table beside it. A focused stage or the
 * bottleneck-analysis mode dims everything that is not in focus.
 */
export function TaskDeliveryStageMatrix({
  stages,
  stageTones,
  stageLabel,
  focusStage,
  bottleneckMode,
  bottleneckKey,
  onToggleStage,
}: {
  stages: readonly DeliveryStageSummary[];
  stageTones: ReadonlyMap<string, string>;
  stageLabel: (statusKey: string) => string;
  focusStage: string | null;
  bottleneckMode: boolean;
  bottleneckKey: string | null;
  onToggleStage: (statusKey: string) => void;
}) {
  const { t } = useBoardsT();
  const cells = useMemo(() => buildStageCells(stages, DOT_MATRIX_CELLS), [stages]);
  const visibleStages = useMemo(() => stages.filter((stage) => stage.durationMs > 0), [stages]);
  const toneFor = (statusKey: string) => stageTones.get(statusKey) ?? stageTone(stages.length);
  const highlighted = (statusKey: string) => {
    if (focusStage) return focusStage === statusKey;
    if (bottleneckMode && bottleneckKey) return bottleneckKey === statusKey;
    return true;
  };
  const summaryParts = visibleStages.map((stage) =>
    t(($) => $.task.delivery.summary_part, { stage: stageLabel(stage.statusKey), pct: stage.sharePct }),
  );
  const summaryAria = t(($) => $.task.delivery.summary_aria, { parts: summaryParts.join(" · ") });

  return (
    <div className="flex flex-wrap items-start gap-6">
      <div
        className="grid w-full max-w-96 shrink-0 grid-cols-[repeat(20,minmax(0,1fr))] gap-1"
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
              statusKey && highlighted(statusKey) ? "opacity-100" : "opacity-20",
            )}
          />
        ))}
      </div>

      <ul className="m-0 grid min-w-72 max-w-112 flex-1 list-none content-start gap-y-0.5 p-0 text-caption">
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
                className={cn(
                  "grid w-full items-center gap-x-3 rounded-sm px-1.5 py-0.5 text-left transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                  ROW_COLUMNS,
                  focused && "bg-surface-selected",
                  dim && "opacity-35",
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
