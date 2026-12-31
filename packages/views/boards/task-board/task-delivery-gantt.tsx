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
import { GanttChart, type GanttRow, type GanttTick } from "@multica/ui/components/ui/gantt";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { useBoardClock } from "../use-board-clock";
import { SegmentedToggle } from "../../common/segmented-toggle";
import { formatWaitSpan } from "./task-board-format";
import {
  sortDeliveryRowsByStage,
  sortStagesByDuration,
  type DeliveryChartData,
} from "./task-delivery-chart-model";
import { buildNormalizedDeliveryGanttSegments } from "./task-delivery-gantt-model";
import { TaskDeliveryStageSummary } from "./task-delivery-stage-summary";
import { TaskDeliveryStageTable } from "./task-delivery-stage-table";
import { stageTone } from "./task-stage-data";

const PERCENT_TICKS: GanttTick[] = [0, 20, 40, 60, 80, 100].map((percent) => ({
  at: percent,
  label: `${percent}%`,
  major: percent === 0 || percent === 100,
}));

/**
 * Delivery efficiency as one normalized Gantt chart: every task fills the
 * 0..100% timeline with its stages in chronological order, so tasks of very
 * different magnitudes stay comparable. Hovering a stage highlights that
 * stage across every task; clicking a task opens its detail drawer.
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
  const [focusStage, setFocusStage] = useState<string | null>(null);
  const [bottleneckMode, setBottleneckMode] = useState(false);
  const [hoverStage, setHoverStage] = useState<string | null>(null);
  const [view, setView] = useState<"timeline" | "matrix">("timeline");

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
  const activeHover = hoverStage && order.includes(hoverStage) ? hoverStage : null;
  const visibleRows = useMemo(
    () => (activeFocus ? sortDeliveryRowsByStage(data.rows, activeFocus) : data.rows),
    [activeFocus, data.rows],
  );
  const segmentsByRow = useMemo(
    () => new Map(data.rows.map((row) => [row.id, buildNormalizedDeliveryGanttSegments(row)])),
    [data.rows],
  );
  const nowMs = Date.parse(nowIso);
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();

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
            const dimmed = activeHover
              ? activeHover !== segment.statusKey
              : activeFocus
                ? activeFocus !== segment.statusKey
                : bottleneckMode && bottleneckKey != null
                  ? segment.statusKey !== bottleneckKey
                  : false;
            const highlighted = activeHover
              ? activeHover === segment.statusKey
              : bottleneckMode && !activeFocus && bottleneckKey != null && segment.statusKey === bottleneckKey;
            return {
              id: segment.id,
              start: segment.startPct,
              end: segment.endPct,
              tone: toneFor(segment.statusKey),
              group: segment.statusKey,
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
                    {t(($) => $.task.delivery.tooltip_span, {
                      from: clock.format(segment.startMs, now),
                      to: segment.inProgress
                        ? t(($) => $.task.delivery.tooltip_current)
                        : clock.format(segment.endMs, now),
                    })}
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
      activeHover,
      bottleneckMode,
      clock,
      now,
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
            <SegmentedToggle
              size="board"
              value={view}
              options={[
                ["timeline", t(($) => $.task.delivery.view_timeline)],
                ["matrix", t(($) => $.task.delivery.view_matrix)],
              ]}
              onChange={(next) => {
                setView(next);
                setHoverStage(null);
              }}
              aria-label={t(($) => $.task.delivery.view_label)}
            />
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
          </div>
        </div>

        {summary.totalMs > 0 ? (
          <div className="space-y-2">
            <TaskDeliveryStageSummary
              stages={summaryStages}
              stageTones={stageTones}
              stageLabel={stageLabel}
              focusStage={activeFocus}
              hoverStage={activeHover}
              bottleneckMode={bottleneckMode}
              bottleneckKey={bottleneck?.statusKey ?? null}
              onToggleStage={(statusKey) =>
                setFocusStage((previous) => (previous === statusKey ? null : statusKey))
              }
              onHoverStage={setHoverStage}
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
        {summary.totalMs > 0 && view === "matrix" ? (
          <TaskDeliveryStageTable
            data={data}
            nowIso={nowIso}
            order={order}
            stages={summaryStages}
            stageTones={stageTones}
            stageLabel={stageLabel}
            focusStage={activeFocus}
            hoverStage={activeHover}
            bottleneckMode={bottleneckMode}
            onHoverStage={setHoverStage}
            onToggleStage={(statusKey) =>
              setFocusStage((previous) => (previous === statusKey ? null : statusKey))
            }
            onOpenIssue={onOpenIssue}
          />
        ) : summary.totalMs > 0 ? (
          <GanttChart
            range={{ start: 0, end: 100 }}
            pxPerMs={1}
            ticks={PERCENT_TICKS}
            minLabelGap={40}
            rows={ganttRows}
            leftWidth={300}
            rightWidth={96}
            rightHeader={t(($) => $.task.delivery.col_total)}
            rowHeight={36}
            headerHeight={32}
            leftHeader={t(($) => $.task.delivery.col_task)}
            ariaLabel={t(($) => $.task.delivery.gantt_aria)}
            empty={emptyState}
            surfaceClassName="bg-card"
            fitWidth
            segmentGap={2}
            onSegmentHover={(segment) => setHoverStage(segment?.group ?? null)}
          />
        ) : (
          emptyState
        )}
      </CardContent>
    </Card>
  );
}
