"use client";

import { useCallback, useMemo, useState } from "react";
import { ChartGantt } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@multica/ui/components/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@multica/ui/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { GanttChart, type GanttRow } from "@multica/ui/components/ui/gantt";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { useBoardDay } from "../use-board-day";
import { useBoardClock } from "../use-board-clock";
import { SegmentedToggle } from "../../common/segmented-toggle";
import { useLocale } from "../../i18n/use-locale";
import { formatWaitSpan } from "./task-board-format";
import {
  sortDeliveryRowsByStage,
  sortStagesByDuration,
  type DeliveryChartData,
} from "./task-delivery-chart-model";
import {
  buildDeliveryGanttSegments,
  buildDeliveryGanttTicks,
  deliveryGanttDefaultZoom,
  deliveryGanttRange,
  GANTT_ZOOM_PX_PER_DAY,
  type DeliveryGanttZoom,
} from "./task-delivery-gantt-model";
import { stageTone } from "./task-stage-data";

const DAY_MS = 86_400_000;

/**
 * Delivery efficiency as one Gantt chart: every task on a calendar axis with
 * its stages where they actually happened. The aggregate stage profile above
 * names the bottleneck; clicking a stage focuses and sorts by it, clicking a
 * task opens its detail drawer.
 */
export function TaskDeliveryGantt({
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
  const { calendar } = useBoardDay();
  const locale = useLocale();
  const [focusStage, setFocusStage] = useState<string | null>(null);
  const [zoom, setZoom] = useState<DeliveryGanttZoom | null>(null);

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
  const segmentsByRow = useMemo(
    () => new Map(data.rows.map((row) => [row.id, buildDeliveryGanttSegments(row)])),
    [data.rows],
  );
  const range = useMemo(() => deliveryGanttRange(data.rows, calendar), [calendar, data.rows]);
  const activeZoom = zoom ?? (range ? deliveryGanttDefaultZoom(range) : "day");
  const ticks = useMemo(
    () => (range ? buildDeliveryGanttTicks(range, activeZoom, calendar, locale) : []),
    [activeZoom, calendar, locale, range],
  );
  const nowMs = Date.parse(nowIso);
  const today = Number.isFinite(nowMs) ? nowMs : undefined;

  const summaryParts = summaryStages
    .filter((stage) => stage.durationMs > 0)
    .map((stage) => t(($) => $.task.delivery.summary_part, { stage: stageLabel(stage.statusKey), pct: stage.sharePct }));
  const summaryAria = t(($) => $.task.delivery.summary_aria, { parts: summaryParts.join(" · ") });

  const ganttRows: GanttRow[] = useMemo(
    () =>
      visibleRows.map((row) => {
        const longestLabel = row.longest ? stageLabel(row.longest.statusKey) : null;
        const longestText =
          row.longest && longestLabel
            ? `${longestLabel} ${row.longest.sharePct}%`
            : t(($) => $.task.delivery.no_longest);
        const sliceByKey = new Map(row.slices.map((slice) => [slice.statusKey, slice]));
        const rowAria = t(($) => $.task.delivery.row_aria, {
          identifier: row.identifier,
          title: row.title,
          total: formatWaitSpan(row.totalMs),
          stage: longestText,
        });
        return {
          id: row.id,
          ariaLabel: rowAria,
          onActivate: () => onOpenIssue(row.issueId),
          label: (
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 font-mono text-caption font-medium tabular-nums text-muted-foreground">
                  {row.identifier}
                </span>
                <span className="min-w-0 flex-1 truncate text-body text-foreground">{row.title}</span>
              </span>
              <span className="truncate text-caption tabular-nums text-muted-foreground">
                {t(($) => $.task.delivery.row_meta, {
                  total: formatWaitSpan(row.totalMs),
                  stage: longestText,
                })}
              </span>
            </span>
          ),
          segments: (segmentsByRow.get(row.id) ?? []).map((segment) => {
            const slice = sliceByKey.get(segment.statusKey);
            const sharePct = slice?.sharePct ?? 0;
            const label = stageLabel(segment.statusKey);
            return {
              id: segment.id,
              start: segment.startMs,
              end: segment.endMs,
              tone: toneFor(segment.statusKey),
              inProgress: segment.inProgress,
              dimmed: activeFocus != null && activeFocus !== segment.statusKey,
              ariaLabel: t(($) => $.task.delivery.tooltip_share, {
                stage: label,
                span: formatWaitSpan(segment.durationMs),
                pct: sharePct,
              }),
              tooltip: (
                <span className="flex flex-col gap-0.5 text-left">
                  <span className="font-medium">
                    {row.identifier} · {row.title}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span
                      className={cn("inline-block size-2.5 shrink-0 rounded-xs", toneFor(segment.statusKey))}
                      aria-hidden
                    />
                    <span className="font-medium">
                      {t(($) => $.task.delivery.tooltip_share, {
                        stage: label,
                        span: formatWaitSpan(segment.durationMs),
                        pct: sharePct,
                      })}
                    </span>
                  </span>
                  <span className="text-muted-foreground">
                    {clock.format(segment.startMs, Number.isFinite(nowMs) ? nowMs : Date.now())}
                    {" → "}
                    {segment.inProgress
                      ? t(($) => $.task.delivery.tooltip_current)
                      : clock.format(segment.endMs, Number.isFinite(nowMs) ? nowMs : Date.now())}
                  </span>
                  {slice && slice.visits > 1 ? (
                    <span className="text-muted-foreground">
                      {t(($) => $.task.delivery.tooltip_visits, { count: slice.visits })}
                    </span>
                  ) : null}
                  {row.stale ? (
                    <span className="text-warning">{t(($) => $.task.delivery.stale)}</span>
                  ) : null}
                </span>
              ),
            };
          }),
        };
      }),
    [activeFocus, clock, nowMs, onOpenIssue, segmentsByRow, stageLabel, t, toneFor, visibleRows],
  );

  const emptyState = (
    <Empty framed className="m-4 flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ChartGantt aria-hidden />
        </EmptyMedia>
        <EmptyTitle>
          {data.rows.length === 0 ? t(($) => $.task.delivery.empty) : t(($) => $.task.delivery.stage_empty)}
        </EmptyTitle>
      </EmptyHeader>
    </Empty>
  );

  return (
    <Card className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden py-0 shadow-none">
      <CardHeader className="flex-none gap-2 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <CardTitle>{t(($) => $.task.delivery.title)}</CardTitle>
            <CardDescription className="text-caption text-muted-foreground">
              {t(($) => $.task.delivery.cap)}
            </CardDescription>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <span className="text-caption tabular-nums text-muted-foreground">
              {t(($) => $.task.delivery.meta, {
                count: summary.taskCount,
                total: formatWaitSpan(summary.totalMs),
                median: summary.medianMs == null ? "—" : formatWaitSpan(summary.medianMs),
              })}
            </span>
            <SegmentedToggle
              size="board"
              value={activeZoom}
              options={(["day", "week", "month"] as const).map(
                (option) => [option, t(($) => $.task.delivery[`zoom_${option}`])] as const,
              )}
              onChange={setZoom}
              aria-label={t(($) => $.task.delivery.zoom_label)}
            />
          </div>
        </div>

        {summary.totalMs > 0 ? (
          <div className="space-y-2">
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
            <ul className="m-0 flex list-none flex-wrap items-center gap-x-2 gap-y-1 p-0 text-caption">
              {legendStages.map((stage) => {
                const focused = activeFocus === stage.statusKey;
                const label = stageLabel(stage.statusKey);
                return (
                  <li key={stage.statusKey}>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={`${label} ${stage.sharePct}%`}
                            aria-pressed={focused}
                            className={cn(
                              "h-6 gap-1.5 px-1.5 text-caption",
                              focused
                                ? "bg-surface-selected text-foreground hover:bg-surface-selected"
                                : "text-muted-foreground",
                            )}
                            onClick={() =>
                              setFocusStage((previous) => (previous === stage.statusKey ? null : stage.statusKey))
                            }
                          />
                        }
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
                        {stage.bottleneck ? (
                          <Badge variant="default">{t(($) => $.task.delivery.bottleneck_tag)}</Badge>
                        ) : null}
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs text-caption">
                        {t(($) => $.task.delivery.legend_title, {
                          stage: label,
                          share: stage.sharePct,
                          avg: formatWaitSpan(stage.avgMs),
                          longest: stage.longestCount,
                        })}
                      </TooltipContent>
                    </Tooltip>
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
        ) : null}
      </CardHeader>

      <CardContent className="flex min-h-0 flex-1 flex-col p-0">
        {range && summary.totalMs > 0 ? (
          <GanttChart
            range={range}
            pxPerMs={GANTT_ZOOM_PX_PER_DAY[activeZoom] / DAY_MS}
            ticks={ticks}
            rows={ganttRows}
            leftWidth={320}
            rowHeight={46}
            headerHeight={32}
            leftHeader={t(($) => $.task.delivery.col_task)}
            today={today}
            ariaLabel={t(($) => $.task.delivery.gantt_aria)}
            empty={emptyState}
            surfaceClassName="bg-card"
            scrollToToday
          />
        ) : (
          emptyState
        )}
      </CardContent>
    </Card>
  );
}
