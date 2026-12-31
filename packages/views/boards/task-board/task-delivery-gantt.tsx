"use client";

import { useCallback, useMemo, useState } from "react";
import { ChartGantt, Target } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Card,
  CardContent,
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
  buildDeliveryGanttAxis,
  buildDeliveryGanttSegments,
  deliveryGanttDefaultZoom,
  deliveryGanttRange,
  GANTT_ZOOM_PX_PER_DAY,
  type DeliveryGanttZoom,
} from "./task-delivery-gantt-model";
import { TaskDeliveryStageMatrix } from "./task-delivery-stage-matrix";
import { stageTone } from "./task-stage-data";

const DAY_MS = 86_400_000;

/**
 * Delivery efficiency as one Gantt chart: every task on a calendar axis with
 * its stages where they actually happened. The dot matrix above shows the
 * aggregate stage share; clicking a stage focuses and sorts by it, clicking a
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
  const [bottleneckMode, setBottleneckMode] = useState(false);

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
  const axis = useMemo(
    () => (range ? buildDeliveryGanttAxis(range, activeZoom, calendar, locale) : { ticks: [], bands: [] }),
    [activeZoom, calendar, locale, range],
  );
  const nowMs = Date.parse(nowIso);
  const today = Number.isFinite(nowMs) ? nowMs : undefined;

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
        const bottleneckKey = row.longest?.statusKey ?? null;
        return {
          id: row.id,
          ariaLabel: rowAria,
          onActivate: () => onOpenIssue(row.issueId),
          label: (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 font-mono text-caption font-medium tabular-nums text-muted-foreground">
                {row.identifier}
              </span>
              <span className="min-w-0 flex-1 truncate text-body text-foreground">{row.title}</span>
            </span>
          ),
          right: (
            <span className="font-mono text-caption font-medium tabular-nums text-foreground">
              {formatWaitSpan(row.totalMs)}
            </span>
          ),
          segments: (segmentsByRow.get(row.id) ?? []).map((segment) => {
            const slice = sliceByKey.get(segment.statusKey);
            const sharePct = slice?.sharePct ?? 0;
            const label = stageLabel(segment.statusKey);
            const dimmed = activeFocus
              ? activeFocus !== segment.statusKey
              : bottleneckMode && bottleneckKey != null
                ? segment.statusKey !== bottleneckKey
                : false;
            const highlighted =
              bottleneckMode && !activeFocus && bottleneckKey != null && segment.statusKey === bottleneckKey;
            return {
              id: segment.id,
              start: segment.startMs,
              end: segment.endMs,
              tone: toneFor(segment.statusKey),
              inProgress: segment.inProgress,
              dimmed,
              highlighted,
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
    [
      activeFocus,
      bottleneckMode,
      clock,
      nowMs,
      onOpenIssue,
      segmentsByRow,
      stageLabel,
      t,
      toneFor,
      visibleRows,
    ],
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
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <CardTitle>{t(($) => $.task.delivery.title)}</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-caption tabular-nums text-muted-foreground">
              {t(($) => $.task.delivery.meta, {
                count: summary.taskCount,
                total: formatWaitSpan(summary.totalMs),
                median: summary.medianMs == null ? "—" : formatWaitSpan(summary.medianMs),
              })}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant={bottleneckMode ? "secondary" : "outline"}
                    size="sm"
                    aria-pressed={bottleneckMode}
                    className="gap-1.5"
                    onClick={() => setBottleneckMode((value) => !value)}
                  />
                }
              >
                <Target className="size-3.5" aria-hidden />
                {t(($) => $.task.delivery.bottleneck_mode)}
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-xs text-caption">
                {t(($) => $.task.delivery.bottleneck_mode_hint)}
              </TooltipContent>
            </Tooltip>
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
            <TaskDeliveryStageMatrix
              stages={summaryStages}
              stageTones={stageTones}
              stageLabel={stageLabel}
              focusStage={activeFocus}
              bottleneckMode={bottleneckMode}
              bottleneckKey={bottleneck?.statusKey ?? null}
              onToggleStage={(statusKey) =>
                setFocusStage((previous) => (previous === statusKey ? null : statusKey))
              }
            />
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
            ticks={axis.ticks}
            bands={axis.bands}
            bandHeight={24}
            minLabelGap={46}
            rows={ganttRows}
            leftWidth={300}
            rightWidth={96}
            rightHeader={t(($) => $.task.delivery.col_total)}
            rowHeight={40}
            headerHeight={28}
            leftHeader={t(($) => $.task.delivery.col_task)}
            today={today}
            ariaLabel={t(($) => $.task.delivery.gantt_aria)}
            empty={emptyState}
            surfaceClassName="bg-card"
            scrollToToday
            fitWidth
            segmentGap={2}
          />
        ) : (
          emptyState
        )}
      </CardContent>
    </Card>
  );
}
