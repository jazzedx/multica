"use client";

import { useCallback, useMemo, useRef, useState, type MouseEvent } from "react";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { useBoardClock } from "../use-board-clock";
import { formatWaitSpan } from "./task-board-format";
import {
  formatAxisTick,
  niceTimeTicks,
  sortDeliveryRowsByStage,
  sortStagesByDuration,
  type DeliveryChartData,
  type DeliveryChartRow,
  type DeliveryStageSlice,
} from "./task-delivery-chart-model";
import { stageTone } from "./task-stage-data";
import { StageTag } from "./task-stage-tag";

type HoverState = {
  row: DeliveryChartRow;
  slice: DeliveryStageSlice;
  left: number;
  top: number;
};

/**
 * The delivery-efficiency chart: every task as one stacked bar on a shared
 * time axis, with the aggregate stage profile above it. One picture answers
 * which task is stuck, in which stage, and which stage dominates the process.
 */
export function TaskDeliveryChart({
  data,
  nowIso,
  order,
  stageTones,
  stageLabel,
  onOpenIssue,
}: {
  data: DeliveryChartData;
  nowIso: string;
  order: readonly string[];
  stageTones: ReadonlyMap<string, string>;
  stageLabel: (statusKey: string) => string;
  onOpenIssue: (issueId: string) => void;
}) {
  const { t } = useBoardsT();
  const clock = useBoardClock();
  const containerRef = useRef<HTMLElement>(null);
  const [focusStage, setFocusStage] = useState<string | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);

  const toneFor = useCallback(
    (statusKey: string) => stageTones.get(statusKey) ?? stageTone(order.length),
    [order.length, stageTones],
  );
  const summary = data.summary;
  const bottleneck = summary.bottleneck;
  const summaryStages = useMemo(
    () => sortStagesByDuration(summary.stages, order),
    [order, summary.stages],
  );
  const legendStages = useMemo(
    () => summaryStages.filter((stage) => stage.sharePct > 0 || stage.longestCount > 0),
    [summaryStages],
  );
  const activeFocus = focusStage && order.includes(focusStage) ? focusStage : null;
  const visibleRows = useMemo(
    () => (activeFocus ? sortDeliveryRowsByStage(data.rows, activeFocus) : data.rows),
    [activeFocus, data.rows],
  );
  const maxTotal = data.rows[0]?.totalMs ?? 0;
  const ticks = useMemo(() => niceTimeTicks(maxTotal), [maxTotal]);
  const domain = ticks[ticks.length - 1] ?? 1;

  const showHover = useCallback(
    (event: MouseEvent<HTMLElement>, row: DeliveryChartRow, slice: DeliveryStageSlice) => {
      const container = containerRef.current;
      if (!container) return;
      const bounds = container.getBoundingClientRect();
      const target = event.currentTarget.getBoundingClientRect();
      setHover({
        row,
        slice,
        left: target.left + target.width / 2 - bounds.left,
        top: target.top - bounds.top,
      });
    },
    [],
  );

  if (data.rows.length === 0) {
    return (
      <section className="overflow-hidden rounded-xl border bg-card">
        <p className="px-4 py-10 text-center text-caption text-muted-foreground">
          {t(($) => $.task.delivery.empty)}
        </p>
      </section>
    );
  }

  const summaryParts = summaryStages
    .filter((stage) => stage.durationMs > 0)
    .map((stage) => t(($) => $.task.delivery.summary_part, { stage: stageLabel(stage.statusKey), pct: stage.sharePct }));
  const summaryAria = t(($) => $.task.delivery.summary_aria, { parts: summaryParts.join(" · ") });
  const hoverLabel = hover ? stageLabel(hover.slice.statusKey) : "";
  const hoverTone = hover ? toneFor(hover.slice.statusKey) : undefined;
  const tooltipLeft = hover
    ? Math.min(Math.max(hover.left, 112), Math.max(112, (containerRef.current?.clientWidth ?? 320) - 112))
    : 0;

  return (
    <section ref={containerRef} className="relative rounded-xl border bg-card">
      <header className="px-4 pt-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <h2 className="text-label font-medium text-foreground">{t(($) => $.task.delivery.title)}</h2>
            <p className="text-caption text-muted-foreground">{t(($) => $.task.delivery.cap)}</p>
          </div>
          <p className="shrink-0 text-caption tabular-nums text-muted-foreground">
            {t(($) => $.task.delivery.meta, {
              count: summary.taskCount,
              total: formatWaitSpan(summary.totalMs),
              median: summary.medianMs == null ? "—" : formatWaitSpan(summary.medianMs),
            })}
          </p>
        </div>

        {summary.totalMs > 0 ? (
          <div className="mt-3 space-y-2">
            <p className="text-body text-foreground">
              {bottleneck
                ? bottleneck.longestCount > 0 && summary.timedTaskCount > 0
                  ? t(($) => $.task.delivery.headline, {
                      stage: stageLabel(bottleneck.statusKey),
                      longest: bottleneck.longestCount,
                      tasks: summary.timedTaskCount,
                      share: bottleneck.sharePct,
                      avg: formatWaitSpan(bottleneck.avgMs),
                    })
                  : t(($) => $.task.delivery.headline_share_only, {
                      stage: stageLabel(bottleneck.statusKey),
                      share: bottleneck.sharePct,
                      avg: formatWaitSpan(bottleneck.avgMs),
                    })
                : t(($) => $.task.delivery.stage_empty)}
            </p>
            <div
              className="flex h-3 w-full overflow-hidden rounded-sm bg-muted"
              role="img"
              aria-label={summaryAria}
            >
              {summaryStages
                .filter((stage) => stage.durationMs > 0)
                .map((stage) => (
                  <span
                    key={stage.statusKey}
                    data-stage={stage.statusKey}
                    className={cn(
                      "min-w-px transition-opacity duration-150 ease-ui-out motion-reduce:transition-none",
                      toneFor(stage.statusKey),
                      activeFocus && activeFocus !== stage.statusKey && "opacity-20",
                    )}
                    style={{ width: `${(stage.durationMs / summary.totalMs) * 100}%` }}
                  />
                ))}
            </div>
            <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-caption">
              {legendStages.map((stage) => {
                const focused = activeFocus === stage.statusKey;
                const label = stageLabel(stage.statusKey);
                return (
                  <li key={stage.statusKey}>
                    <button
                      type="button"
                      aria-pressed={focused}
                      aria-label={`${label} ${stage.sharePct}%`}
                      title={t(($) => $.task.delivery.legend_title, {
                        stage: label,
                        share: stage.sharePct,
                        avg: formatWaitSpan(stage.avgMs),
                        longest: stage.longestCount,
                      })}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-caption transition-colors duration-150 ease-ui-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring",
                        focused ? "bg-surface-selected text-foreground" : "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                      )}
                      onClick={() => setFocusStage((previous) => (previous === stage.statusKey ? null : stage.statusKey))}
                    >
                      <span
                        className={cn("inline-block size-2.5 shrink-0 rounded-xs", toneFor(stage.statusKey))}
                        aria-hidden
                      />
                      <span>{label}</span>
                      <span className="tabular-nums text-foreground">{stage.sharePct}%</span>
                      {stage.sharePct > 0 ? (
                        <span className="tabular-nums">
                          {t(($) => $.task.delivery.legend_avg, { span: formatWaitSpan(stage.avgMs) })}
                        </span>
                      ) : null}
                      {stage.longestCount > 0 ? (
                        <span className="tabular-nums">
                          {t(($) => $.task.delivery.legend_longest, { count: stage.longestCount })}
                        </span>
                      ) : null}
                      {stage.bottleneck ? <StageTag>{t(($) => $.task.delivery.bottleneck_tag)}</StageTag> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
            {activeFocus ? (
              <p className="text-caption text-muted-foreground">
                {t(($) => $.task.delivery.focus_hint, { stage: stageLabel(activeFocus) })}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="mt-3 text-body text-muted-foreground">{t(($) => $.task.delivery.stage_empty)}</p>
        )}
      </header>

      {summary.totalMs > 0 ? (
        <div className="mt-3 border-t border-border">
          <div
            className="max-h-[min(70vh,640px)] overflow-y-auto rounded-b-xl"
            onScroll={() => setHover(null)}
          >
            <div className="sticky top-0 z-sticky grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_4.5rem] items-center gap-x-3 border-b border-border bg-card px-4 py-1.5 text-caption text-muted-foreground @2xl:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_9rem_5rem]">
              <span>{t(($) => $.task.delivery.col_task)}</span>
              <div className="relative h-4">
                <span className="sr-only">{t(($) => $.task.delivery.axis)}</span>
                {ticks.map((tick, position) => (
                  <span
                    key={tick}
                    className={cn(
                      "absolute top-0 tabular-nums",
                      position === 0
                        ? "left-0"
                        : position === ticks.length - 1
                          ? "right-0"
                          : "-translate-x-1/2",
                    )}
                    style={position === 0 || position === ticks.length - 1 ? undefined : { left: `${(tick / domain) * 100}%` }}
                  >
                    {formatAxisTick(tick)}
                  </span>
                ))}
              </div>
              <span className="hidden text-right @2xl:block">{t(($) => $.task.delivery.col_bottleneck)}</span>
              <span className="text-right">{t(($) => $.task.delivery.col_total)}</span>
            </div>

            <div role="list">
              {visibleRows.map((row) => {
                const longestLabel = row.longest ? stageLabel(row.longest.statusKey) : null;
                const longestText =
                  row.longest && longestLabel
                    ? `${longestLabel} ${row.longest.sharePct}%`
                    : t(($) => $.task.delivery.no_longest);
                const barAria =
                  row.slices.length > 0
                    ? row.slices
                        .map((slice) =>
                          t(($) => $.task.delivery.tooltip_share, {
                            stage: stageLabel(slice.statusKey),
                            span: formatWaitSpan(slice.durationMs),
                            pct: slice.sharePct,
                          }),
                        )
                        .join(" · ")
                    : t(($) => $.task.delivery.stage_empty_aria);
                const rowAria = t(($) => $.task.delivery.row_aria, {
                  identifier: row.identifier,
                  title: row.title,
                  total: formatWaitSpan(row.totalMs),
                  stage: longestText,
                });
                return (
                  <div key={row.id} role="listitem" className="border-b border-border last:border-b-0">
                    <button
                      type="button"
                      aria-label={rowAria}
                      title={rowAria}
                      className="grid w-full grid-cols-[minmax(0,11rem)_minmax(0,1fr)_4.5rem] items-center gap-x-3 px-4 py-1.5 text-left transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none @2xl:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_9rem_5rem]"
                      onClick={() => onOpenIssue(row.issueId)}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="shrink-0 font-mono text-caption font-medium tabular-nums text-muted-foreground">
                          {row.identifier}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-body text-foreground">{row.title}</span>
                      </span>

                      <span className="relative flex h-6 items-center">
                        {ticks.slice(1).map((tick) => (
                          <span
                            key={tick}
                            aria-hidden
                            className="absolute inset-y-0 w-px bg-border"
                            style={{ left: `${(tick / domain) * 100}%` }}
                          />
                        ))}
                        <span
                          className="relative flex h-3.5 w-full items-stretch overflow-hidden rounded-sm bg-muted/40"
                          role="img"
                          aria-label={barAria}
                        >
                          {row.slices.map((slice) => (
                            <span
                              key={slice.statusKey}
                              data-task={row.id}
                              data-stage={slice.statusKey}
                              className={cn(
                                "relative h-full min-w-px transition-opacity duration-150 ease-ui-out motion-reduce:transition-none",
                                toneFor(slice.statusKey),
                                activeFocus && activeFocus !== slice.statusKey && "opacity-20",
                              )}
                              style={{ width: `${(slice.durationMs / domain) * 100}%` }}
                              onMouseEnter={(event) => showHover(event, row, slice)}
                              onMouseLeave={() => setHover(null)}
                            >
                              {slice.inProgress ? (
                                <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-foreground/70" />
                              ) : null}
                            </span>
                          ))}
                        </span>
                      </span>

                      <span className="hidden min-w-0 items-center justify-end gap-1.5 @2xl:flex">
                        {row.longest ? (
                          <>
                            <span
                              className={cn("inline-block size-2 shrink-0 rounded-full", toneFor(row.longest.statusKey))}
                              aria-hidden
                            />
                            <span className="min-w-0 truncate text-caption text-foreground">
                              {longestLabel}
                            </span>
                            <span className="shrink-0 text-caption tabular-nums text-muted-foreground">
                              {row.longest.sharePct}%
                            </span>
                          </>
                        ) : (
                          <span className="text-caption text-muted-foreground">{t(($) => $.task.delivery.no_longest)}</span>
                        )}
                      </span>

                      <span className="text-right font-mono text-caption font-medium tabular-nums text-foreground">
                        {formatWaitSpan(row.totalMs)}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {hover ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-popover w-max max-w-72 -translate-x-1/2 -translate-y-full rounded-lg border border-surface-border bg-surface-raised px-2.5 py-1.5 text-caption shadow-menu"
          style={{ left: tooltipLeft, top: hover.top - 8 }}
        >
          <p className="flex items-center gap-1.5 text-foreground">
            <span className="shrink-0 font-mono font-medium tabular-nums text-muted-foreground">{hover.row.identifier}</span>
            <span className="min-w-0 truncate">{hover.row.title}</span>
          </p>
          <p className="mt-0.5 flex items-center gap-1.5 text-foreground">
            <span className={cn("inline-block size-2.5 shrink-0 rounded-xs", hoverTone)} aria-hidden />
            <span className="font-medium">
              {t(($) => $.task.delivery.tooltip_share, {
                stage: hoverLabel,
                span: formatWaitSpan(hover.slice.durationMs),
                pct: hover.slice.sharePct,
              })}
            </span>
          </p>
          <p className="mt-0.5 flex flex-wrap gap-x-2 text-muted-foreground">
            {hover.slice.enteredAt ? (
              <span>{t(($) => $.task.delivery.tooltip_entered, { time: clock.format(hover.slice.enteredAt, Date.parse(nowIso)) })}</span>
            ) : null}
            {hover.slice.inProgress ? (
              <span>{t(($) => $.task.delivery.tooltip_current)}</span>
            ) : hover.slice.leftAt ? (
              <span>{t(($) => $.task.delivery.tooltip_left, { time: clock.format(hover.slice.leftAt, Date.parse(nowIso)) })}</span>
            ) : null}
            {hover.slice.visits > 1 ? (
              <span>{t(($) => $.task.delivery.tooltip_visits, { count: hover.slice.visits })}</span>
            ) : null}
            {hover.row.stale ? (
              <span className="text-warning">{t(($) => $.task.delivery.stale)}</span>
            ) : null}
          </p>
        </div>
      ) : null}
    </section>
  );
}
