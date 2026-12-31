"use client";

import { useMemo } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { useBoardClock } from "../use-board-clock";
import { formatWaitSpan } from "./task-board-format";
import {
  sortDeliveryRowsByStage,
  type DeliveryChartData,
  type DeliveryStageSummary,
} from "./task-delivery-chart-model";
import { stageTone } from "./task-stage-data";

const TASK_MIN = 120;
const TASK_MAX = "15rem";
const STAGE_MIN = 28;
const TOTAL_COL = "7.5rem";
const TOTAL_MIN = 120;
const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 44;

/**
 * Stage-aligned matrix view: one row per task, one column per stage, each
 * cell a small share bar plus its percentage. The alignment makes it easy to
 * compare the same stage across tasks and spot the bottleneck column; the
 * total column keeps absolute durations comparable.
 */
export function TaskDeliveryStageTable({
  data,
  nowIso,
  order,
  stages,
  stageTones,
  stageLabel,
  focusStage,
  hoverStage,
  bottleneckMode,
  onHoverStage,
  onToggleStage,
  onOpenIssue,
}: {
  data: DeliveryChartData;
  nowIso: string;
  order: readonly string[];
  stages: readonly DeliveryStageSummary[];
  stageTones: ReadonlyMap<string, string>;
  stageLabel: (statusKey: string) => string;
  focusStage: string | null;
  hoverStage: string | null;
  bottleneckMode: boolean;
  onHoverStage: (statusKey: string | null) => void;
  onToggleStage: (statusKey: string) => void;
  onOpenIssue: (issueId: string) => void;
}) {
  const { t } = useBoardsT();
  const clock = useBoardClock();
  const rows = useMemo(
    () => (focusStage ? sortDeliveryRowsByStage(data.rows, focusStage) : data.rows),
    [data.rows, focusStage],
  );
  const maxTotal = useMemo(
    () => Math.max(1, ...data.rows.map((row) => row.totalMs)),
    [data.rows],
  );
  const toneFor = (statusKey: string) => stageTones.get(statusKey) ?? stageTone(order.length);
  const nowMs = Date.parse(nowIso);
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const template = `minmax(${TASK_MIN}px, ${TASK_MAX}) repeat(${stages.length}, minmax(0, 1fr)) ${TOTAL_COL}`;
  const minWidth = TASK_MIN + stages.length * STAGE_MIN + TOTAL_MIN;

  const columnActive = (statusKey: string) => {
    if (hoverStage) return hoverStage === statusKey;
    if (focusStage) return focusStage === statusKey;
    if (bottleneckMode && data.summary.bottleneck) {
      return data.summary.bottleneck.statusKey === statusKey;
    }
    return true;
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]">
      <div style={{ minWidth }}>
        <div
          className="sticky top-0 z-chrome grid border-b border-border bg-card"
          style={{ height: HEADER_HEIGHT, gridTemplateColumns: template }}
        >
          <div className="sticky left-0 z-chrome flex min-w-0 items-center border-r border-border bg-card px-3 text-caption text-muted-foreground">
            {t(($) => $.task.delivery.col_task)}
          </div>
          {stages.map((stage) => {
            const label = stageLabel(stage.statusKey);
            const focused = focusStage === stage.statusKey;
            return (
              <button
                key={stage.statusKey}
                type="button"
                aria-pressed={focused}
                aria-label={`${label} ${stage.sharePct}%`}
                onClick={() => onToggleStage(stage.statusKey)}
                onMouseEnter={() => onHoverStage(stage.statusKey)}
                onMouseLeave={() => onHoverStage(null)}
                className={cn(
                  "flex min-w-0 flex-col justify-center gap-0.5 border-r border-border px-1 text-left transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none @6xl:px-2",
                  focused && "bg-surface-selected",
                  !columnActive(stage.statusKey) && "opacity-35",
                )}
              >
                <span className="flex min-w-0 items-center gap-1 @6xl:gap-1.5">
                  <span
                    className={cn("hidden size-2 shrink-0 rounded-xs @6xl:inline-block", toneFor(stage.statusKey))}
                    aria-hidden
                  />
                  <span className="min-w-0 truncate text-caption font-medium text-foreground">{label}</span>
                </span>
                <span className="hidden text-micro tabular-nums text-muted-foreground @6xl:block">
                  {t(($) => $.task.delivery.matrix_share)} {stage.sharePct}%
                </span>
              </button>
            );
          })}
          <div className="sticky right-0 z-chrome flex min-w-0 items-center justify-end border-l border-border bg-card px-2 text-caption text-muted-foreground">
            {t(($) => $.task.delivery.col_total)}
          </div>
        </div>

        <div role="list" aria-label={t(($) => $.task.delivery.stage_table_aria)}>
          {rows.map((row) => {
            const rowAria = t(($) => $.task.delivery.row_aria, {
              identifier: row.identifier,
              title: row.title,
              total: formatWaitSpan(row.totalMs),
              stage: row.longest
                ? `${stageLabel(row.longest.statusKey)} ${row.longest.sharePct}%`
                : t(($) => $.task.delivery.no_longest),
            });
            const sliceByKey = new Map(row.slices.map((slice) => [slice.statusKey, slice]));
            return (
              <div key={row.id} role="listitem" className="border-b border-border last:border-b-0">
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={rowAria}
                  onClick={() => onOpenIssue(row.issueId)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onOpenIssue(row.issueId);
                    }
                  }}
                  className="group grid cursor-pointer transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                  style={{ height: ROW_HEIGHT, gridTemplateColumns: template }}
                >
                  <div className="sticky left-0 z-sticky flex min-w-0 items-center gap-1.5 border-r border-border bg-card px-2 group-hover:bg-surface-hover @6xl:px-3">
                    <span className="shrink-0 font-mono text-caption font-medium tabular-nums text-muted-foreground">
                      {row.identifier}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-body text-foreground">{row.title}</span>
                  </div>

                  {stages.map((stage) => {
                    const slice = sliceByKey.get(stage.statusKey);
                    const share = slice?.sharePct ?? 0;
                    if (!slice || share <= 0) {
                      return (
                        <span
                          key={stage.statusKey}
                          className={cn(
                            "flex min-w-0 items-center justify-center border-r border-border/50 text-caption",
                            columnActive(stage.statusKey) ? "text-muted-foreground" : "text-faint-foreground",
                          )}
                        >
                          ·
                        </span>
                      );
                    }
                    const isLongest = row.longest?.statusKey === stage.statusKey;
                    const dim = hoverStage
                      ? hoverStage !== stage.statusKey
                      : focusStage
                        ? focusStage !== stage.statusKey
                        : bottleneckMode
                          ? !isLongest
                          : false;
                    const label = stageLabel(stage.statusKey);
                    return (
                      <span
                        key={stage.statusKey}
                        className={cn(
                          "flex min-w-0 items-center border-r border-border/50",
                          dim && "opacity-20",
                        )}
                      >
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <span
                                data-task={row.id}
                                data-stage={stage.statusKey}
                                className="flex h-full w-full min-w-0 items-center gap-1 px-1.5 @6xl:gap-1.5 @6xl:px-2"
                                onMouseEnter={() => onHoverStage(stage.statusKey)}
                                onMouseLeave={() => onHoverStage(null)}
                              />
                            }
                          >
                            <span className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted/50">
                              <span
                                className={cn(
                                  "absolute inset-y-0 left-0 rounded-full",
                                  toneFor(stage.statusKey),
                                )}
                                style={{ width: `${share}%` }}
                              />
                            </span>
                            <span
                              className={cn(
                                "hidden w-8 shrink-0 text-right text-caption tabular-nums @6xl:inline",
                                isLongest ? "font-medium text-foreground" : "text-muted-foreground",
                              )}
                            >
                              {share}%
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="top" className="max-w-xs text-caption">
                            <span className="flex flex-col gap-0.5 text-left">
                              <span className="font-medium">
                                {row.identifier} · {row.title}
                              </span>
                              <span className="flex items-center gap-1.5">
                                <span
                                  className={cn("inline-block size-2.5 shrink-0 rounded-xs", toneFor(stage.statusKey))}
                                  aria-hidden
                                />
                                <span className="font-medium">
                                  {t(($) => $.task.delivery.tooltip_share, {
                                    stage: label,
                                    span: formatWaitSpan(slice.durationMs),
                                    pct: share,
                                  })}
                                </span>
                              </span>
                              {slice.spans[0] ? (
                                <span className="text-muted-foreground">
                                  {t(($) => $.task.delivery.tooltip_span, {
                                    from: clock.format(slice.spans[0].startedAt, now),
                                    to: slice.inProgress
                                      ? t(($) => $.task.delivery.tooltip_current)
                                      : clock.format(slice.spans[slice.spans.length - 1]!.endedAt, now),
                                  })}
                                </span>
                              ) : null}
                              {slice.visits > 1 ? (
                                <span className="text-muted-foreground">
                                  {t(($) => $.task.delivery.tooltip_visits, { count: slice.visits })}
                                </span>
                              ) : null}
                              {row.stale ? (
                                <span className="text-warning">{t(($) => $.task.delivery.stale)}</span>
                              ) : null}
                            </span>
                          </TooltipContent>
                        </Tooltip>
                      </span>
                    );
                  })}

                  <div className="sticky right-0 z-sticky flex min-w-0 items-center justify-end border-l border-border bg-card px-2 group-hover:bg-surface-hover">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="flex min-w-0 flex-1 items-center gap-2" />
                        }
                      >
                        <span className="hidden h-1 min-w-0 max-w-9 flex-1 overflow-hidden rounded-full bg-muted @5xl:block">
                          <span
                            className="block h-full rounded-full bg-foreground/30"
                            style={{ width: `${(row.totalMs / maxTotal) * 100}%` }}
                          />
                        </span>
                        <span className="ml-auto shrink-0 font-mono text-caption font-medium tabular-nums text-foreground">
                          {formatWaitSpan(row.totalMs)}
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs text-caption">
                        {t(($) => $.task.delivery.tooltip_total_bar, {
                          total: formatWaitSpan(row.totalMs),
                          pct: Math.round((row.totalMs / maxTotal) * 100),
                        })}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
