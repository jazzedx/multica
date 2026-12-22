"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { ChevronDown, ChevronLeft, ChevronRight, Search } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { cn } from "@multica/ui/lib/utils";
import type { IssueWorkflow } from "@multica/core/types";
import { useStatusLabel } from "../../issues/utils/status-label";
import { SegmentedToggle } from "../../common/segmented-toggle";
import { BoardTableScroll } from "../board-table-scroll";
import type { CollaborationIndex, TaskRow } from "../boards-model";
import { useBoardsT } from "../i18n";
import { useBoardClock } from "../use-board-clock";
import { formatWaitSpan } from "./task-board-format";
import { isOpenTask } from "./task-flow-stats";
import { TaskStageMatrix } from "./task-stage-matrix";
import { TaskStageShareBar } from "./task-stage-share-bar";
import { TaskStaleSection } from "./task-stale-section";
import {
  buildSingleTaskStages,
  buildStageAggregates,
  columnAverage,
  stageEntriesForRow,
  stageOrder,
  valueTone,
  type StageAggregateRow,
  type StageTaskEntry,
  type ValueTone,
} from "./task-stage-data";
import { StageTag } from "./task-stage-tag";
import { ToneValue } from "./task-stage-value";
import type { WorkflowScope } from "./task-board-scope";

type StatsView = "summary" | "single";
const VIEWS: StatsView[] = ["summary", "single"];

export function TaskStatsPanel({
  index,
  nowIso,
  scope,
  workflows,
  scopedTasks,
  onOpenIssue,
}: {
  index: CollaborationIndex;
  nowIso: string;
  scope: WorkflowScope;
  workflows: readonly IssueWorkflow[] | undefined;
  scopedTasks: TaskRow[];
  onOpenIssue: (issueId: string) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId() ?? "";
  const statusLabel = useStatusLabel(wsId);
  const { categoryOf } = useIssueStatuses(wsId);
  const [view, setView] = useState<StatsView>("summary");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [drillStage, setDrillStage] = useState<string | null>(null);

  const order = useMemo(
    () => stageOrder(scope, workflows, scopedTasks, index, categoryOf),
    [categoryOf, index, scope, scopedTasks, workflows],
  );
  const aggregates = useMemo(
    () => buildStageAggregates(scopedTasks, index, order, nowIso),
    [index, nowIso, order, scopedTasks],
  );
  const stageLabel = useCallback(
    (statusKey: string) => statusLabel(statusKey) || statusKey,
    [statusLabel],
  );

  const tasks = scopedTasks;
  const selectedIndex = Math.max(
    0,
    tasks.findIndex((row) => row.id === selectedTaskId),
  );
  const selectedTask = tasks[selectedIndex] ?? null;

  useEffect(() => {
    if (selectedTaskId && tasks.some((row) => row.id === selectedTaskId)) return;
    setSelectedTaskId(tasks[0]?.id ?? null);
  }, [selectedTaskId, tasks]);

  useEffect(() => {
    if (drillStage && !aggregates.some((a) => a.statusKey === drillStage)) setDrillStage(null);
  }, [aggregates, drillStage]);

  const openSingle = useCallback((taskId: string) => {
    setSelectedTaskId(taskId);
    setView("single");
  }, []);

  return (
    <div className="space-y-3">
      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-col gap-2 px-4 pt-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <h3 className="text-label font-semibold">{t(($) => $.task.stats.stage_title)}</h3>
            <p className="text-caption text-muted-foreground">
              {view === "summary"
                ? t(($) => $.task.stats.stage_cap)
                : t(($) => $.task.stats.single_cap)}
            </p>
          </div>
          <SegmentedToggle
            size="board"
            label={t(($) => $.task.stats.view_label)}
            value={view}
            options={VIEWS.map(
              (key) => [key, t(($) => $.task.stats.views[key])] as const,
            )}
            onChange={setView}
            aria-label={t(($) => $.task.stats.view_label)}
            className="shrink-0 sm:max-w-full"
          />
        </div>
        {view === "summary" ? (
          <SummaryView
            tasks={tasks}
            index={index}
            nowIso={nowIso}
            aggregates={aggregates}
            stageLabel={stageLabel}
            drillStage={drillStage}
            onToggleDrill={(key) => setDrillStage((prev) => (prev === key ? null : key))}
            onSelectTask={openSingle}
          />
        ) : (
          <SingleTaskView
            task={selectedTask}
            tasks={tasks}
            taskIndex={selectedIndex}
            onPickTask={(taskId) => setSelectedTaskId(taskId)}
            index={index}
            nowIso={nowIso}
            order={order}
            aggregates={aggregates}
            stageLabel={stageLabel}
          />
        )}
      </section>

      <TaskStageMatrix aggregates={aggregates} stageLabel={stageLabel} />

      <TaskStaleSection scoped={scopedTasks} nowIso={nowIso} onOpenIssue={onOpenIssue} />
    </div>
  );
}

function SummaryView({
  tasks,
  index,
  nowIso,
  aggregates,
  stageLabel,
  drillStage,
  onToggleDrill,
  onSelectTask,
}: {
  tasks: readonly TaskRow[];
  index: CollaborationIndex;
  nowIso: string;
  aggregates: readonly StageAggregateRow[];
  stageLabel: (statusKey: string) => string;
  drillStage: string | null;
  onToggleDrill: (statusKey: string) => void;
  onSelectTask: (taskId: string) => void;
}) {
  const { t } = useBoardsT();
  const totalMs = aggregates.reduce((sum, a) => sum + a.durationMs, 0);
  const segments = aggregates.map((a) => ({
    statusKey: a.statusKey,
    label: stageLabel(a.statusKey),
    durationMs: a.durationMs,
    sharePct: a.sharePct,
    bottleneck: a.bottleneck,
  }));
  const rowById = new Map(tasks.map((row) => [row.id, row]));
  const stageMsByTask = new Map(
    tasks.map((row) => [
      row.id,
      new Map(stageEntriesForRow(row, index, nowIso).map((entry) => [entry.statusKey, entry.durationMs])),
    ]),
  );
  const avgAllMs = tasks.length > 0 ? totalMs / tasks.length : 0;
  const visible = aggregates.filter((a) => a.durationMs > 0);
  const avgShare = columnAverage(visible.map((a) => (totalMs > 0 ? (a.durationMs / totalMs) * 100 : null)));
  const avgDuration = columnAverage(visible.map((a) => a.durationMs));
  const avgPerTask = columnAverage(
    visible.filter((a) => a.taskCount > 0).map((a) => a.avgMs),
  );

  return (
    <div>
      <div className="px-4 pt-2">
        <p className="text-caption tabular-nums text-muted-foreground">
          {t(($) => $.task.stats.summary_meta, {
            count: tasks.length,
            total: formatWaitSpan(totalMs),
          })}
        </p>
        <TaskStageShareBar segments={segments} className="pt-2" />
      </div>
      <div className="mt-3 border-t">
      <BoardTableScroll
        tableClassName="min-w-[52rem]"
        colGroup={
          <colgroup>
            <col className="w-[22%]" />
            <col className="w-[10%]" />
            <col className="w-[13%]" />
            <col className="w-[13%]" />
            <col className="w-[9%]" />
            <col className="w-[33%]" />
          </colgroup>
        }
        headerRow={
          <>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_stage)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_share)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_total)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_avg)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_tasks)}</th>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_drill)}</th>
          </>
        }
        footer={
          aggregates.length === 0 || totalMs === 0 ? (
            <p className="px-4 py-10 text-center text-caption text-muted-foreground">
              {t(($) => $.task.stats.stage_empty)}
            </p>
          ) : null
        }
      >
        {aggregates.map((row) => {
          const open = drillStage === row.statusKey;
          const stageTasks = row.taskIds
            .map((id) => rowById.get(id))
            .filter((r): r is TaskRow => r != null)
            .map((r) => ({
              row: r,
              ms: stageMsByTask.get(r.id)?.get(row.statusKey) ?? 0,
            }))
            .sort((a, b) => b.ms - a.ms);
          return (
            <SummaryStageRow
              key={row.statusKey}
              row={row}
              label={stageLabel(row.statusKey)}
              open={open}
              stageTasks={stageTasks}
              shareTone={
                row.durationMs > 0 && totalMs > 0
                  ? valueTone((row.durationMs / totalMs) * 100, avgShare)
                  : null
              }
              durationTone={row.durationMs > 0 ? valueTone(row.durationMs, avgDuration) : null}
              perTaskTone={row.taskCount > 0 ? valueTone(row.avgMs, avgPerTask) : null}
              onToggleDrill={() => onToggleDrill(row.statusKey)}
              onSelectTask={onSelectTask}
            />
          );
        })}
        {totalMs > 0 ? (
          <tr className="border-t bg-muted/40 font-medium">
            <td className="px-3 py-2.5">{t(($) => $.task.stats.total)}</td>
            <td className="px-3 py-2.5 text-right tabular-nums">100%</td>
            <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatWaitSpan(totalMs)}</td>
            <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatWaitSpan(avgAllMs)}</td>
            <td className="px-3 py-2.5 text-right tabular-nums">{tasks.length}</td>
            <td className="px-3 py-2.5" />
          </tr>
        ) : null}
      </BoardTableScroll>
      </div>
    </div>
  );
}

function SummaryStageRow({
  row,
  label,
  open,
  stageTasks,
  shareTone,
  durationTone,
  perTaskTone,
  onToggleDrill,
  onSelectTask,
}: {
  row: StageAggregateRow;
  label: string;
  open: boolean;
  stageTasks: { row: TaskRow; ms: number }[];
  shareTone: ValueTone | null;
  durationTone: ValueTone | null;
  perTaskTone: ValueTone | null;
  onToggleDrill: () => void;
  onSelectTask: (taskId: string) => void;
}) {
  const { t } = useBoardsT();
  return (
    <>
      <tr className={cn("border-b last:border-b-0", open && "bg-surface-hover")}>
        <td className="px-3 py-2.5">
          <span className="text-body font-medium">{label}</span>
          {row.bottleneck ? <StageTag>{t(($) => $.task.stats.bottleneck)}</StageTag> : null}
        </td>
        <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
          {row.durationMs > 0 ? (
            <ToneValue tone={shareTone}>{`${row.sharePct}%`}</ToneValue>
          ) : (
            "—"
          )}
        </td>
        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
          {row.durationMs > 0 ? (
            <ToneValue tone={durationTone}>{formatWaitSpan(row.durationMs)}</ToneValue>
          ) : (
            "—"
          )}
        </td>
        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
          {row.taskCount > 0 ? (
            <ToneValue tone={perTaskTone}>{formatWaitSpan(row.avgMs)}</ToneValue>
          ) : (
            "—"
          )}
        </td>
        <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
          {row.taskCount > 0 ? row.taskCount : "—"}
        </td>
        <td className="px-3 py-2.5 text-left">
          {row.taskCount > 0 ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-caption font-medium text-brand hover:underline"
              aria-expanded={open}
              onClick={onToggleDrill}
            >
              {t(($) => $.task.stats.drill)}
              <ChevronDown
                className={cn("size-3.5 transition-transform motion-reduce:transition-none", open && "rotate-180")}
                aria-hidden
              />
            </button>
          ) : (
            <span className="text-caption text-muted-foreground">—</span>
          )}
        </td>
      </tr>
      {open ? (
        <tr className="border-b last:border-b-0 bg-card">
          <td colSpan={6} className="px-4 py-2.5">
            <ul className="m-0 grid list-none grid-cols-1 gap-1 p-0 @md:grid-cols-2 @2xl:grid-cols-3">
              {stageTasks.map(({ row: taskRow, ms }) => (
                <li key={taskRow.id}>
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-hover"
                    onClick={() => onSelectTask(taskRow.id)}
                  >
                    <span className="font-mono text-caption font-semibold tabular-nums text-foreground">
                      {taskRow.issue.identifier}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-body text-foreground">
                      {taskRow.issue.title}
                    </span>
                    <span className="shrink-0 font-mono text-caption tabular-nums text-muted-foreground">
                      {formatWaitSpan(ms)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </td>
        </tr>
      ) : null}
    </>
  );
}

function SingleTaskView({
  task,
  tasks,
  taskIndex,
  onPickTask,
  index,
  nowIso,
  order,
  aggregates,
  stageLabel,
}: {
  task: TaskRow | null;
  tasks: readonly TaskRow[];
  taskIndex: number;
  onPickTask: (taskId: string) => void;
  index: CollaborationIndex;
  nowIso: string;
  order: readonly string[];
  aggregates: readonly StageAggregateRow[];
  stageLabel: (statusKey: string) => string;
}) {
  const { t } = useBoardsT();
  const clock = useBoardClock();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);

  if (!task) {
    return (
      <p className="px-4 py-10 text-center text-caption text-muted-foreground">
        {t(($) => $.task.stats.stage_empty)}
      </p>
    );
  }

  const rows = buildSingleTaskStages(task, index, order, aggregates, nowIso);
  const openTask = isOpenTask(task);
  const visited = rows.filter((r) => r.visited);
  const totalMs = rows.reduce((sum, r) => sum + r.durationMs, 0);
  const longest = [...visited].sort((a, b) => b.durationMs - a.durationMs)[0];
  const lastVisitedIndex = rows.reduce((last, r, i) => (r.visited ? i : last), -1);
  const shownRows = openTask ? rows.slice(0, Math.max(0, lastVisitedIndex + 1)) : rows;
  const enteredAt = visited.map((r) => r.enteredAt).filter((v): v is string => !!v).sort()[0] ?? null;
  const leftAt = visited
    .map((r) => r.leftAt)
    .filter((v): v is string => !!v)
    .sort()
    .pop() ?? null;
  const doneAt = !openTask
    ? (leftAt ?? (task.issue.updated_at || null))
    : null;

  const filtered = tasks.filter((row) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      row.issue.identifier.toLowerCase().includes(q) ||
      row.issue.title.toLowerCase().includes(q)
    );
  });

  const step = (delta: number) => {
    if (tasks.length === 0) return;
    const next = (taskIndex + delta + tasks.length) % tasks.length;
    const target = tasks[next];
    if (target) onPickTask(target.id);
  };

  const segments = shownRows.map((r) => ({
    statusKey: r.statusKey,
    label: stageLabel(r.statusKey),
    durationMs: r.durationMs,
    sharePct: r.sharePct,
  }));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-label"
          onClick={() => step(-1)}
          disabled={tasks.length <= 1}
        >
          <ChevronLeft className="size-3.5" aria-hidden />
          {t(($) => $.task.stats.prev_task)}
        </Button>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                className="h-7 min-w-0 max-w-full flex-1 justify-start gap-2 text-label sm:max-w-[28rem]"
              >
                <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="font-mono tabular-nums">{task.issue.identifier}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{task.issue.title}</span>
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              </Button>
            }
          />
          <PopoverContent align="start" className="w-[min(32rem,90vw)] p-2">
            <div className="flex items-center gap-2 border-b pb-2">
              <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t(($) => $.task.stats.task_pick_search)}
                className="h-7 border-0 px-0 shadow-none focus-visible:ring-0"
                autoFocus
              />
            </div>
            <ul className="m-0 mt-1 max-h-72 list-none overflow-y-auto p-0">
              {filtered.length === 0 ? (
                <li className="px-2 py-3 text-caption text-muted-foreground">
                  {t(($) => $.task.empty)}
                </li>
              ) : (
                filtered.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      className={cn(
                        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-hover",
                        row.id === task.id && "bg-surface-selected",
                      )}
                      onClick={() => {
                        onPickTask(row.id);
                        setOpen(false);
                        setSearch("");
                      }}
                    >
                      <span className="font-mono text-caption font-semibold tabular-nums text-foreground">
                        {row.issue.identifier}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-body text-foreground">
                        {row.issue.title}
                      </span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          </PopoverContent>
        </Popover>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-label"
          onClick={() => step(1)}
          disabled={tasks.length <= 1}
        >
          {t(($) => $.task.stats.next_task)}
          <ChevronRight className="size-3.5" aria-hidden />
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border @md:grid-cols-4 mx-4 mt-3">
        <SingleMetric
          label={t(($) => $.task.stats.single_total)}
          value={formatWaitSpan(totalMs)}
        />
        <SingleMetric
          label={t(($) => $.task.stats.single_longest)}
          value={
            longest
              ? t(($) => $.task.stats.single_longest_value, {
                  stage: stageLabel(longest.statusKey),
                  span: formatWaitSpan(longest.durationMs),
                  pct: totalMs > 0 ? Math.round((longest.durationMs / totalMs) * 100) : 0,
                })
              : "—"
          }
        />
        <SingleMetric
          label={t(($) => $.task.stats.single_stages)}
          value={t(($) => $.task.stats.single_stages_value, {
            visited: visited.length,
            total: order.length,
          })}
        />
        <SingleMetric
          label={t(($) => $.task.stats.single_done_at)}
          value={doneAt ? clock.format(doneAt, Date.parse(nowIso)) : "—"}
        />
      </div>

      <div className="px-4 pt-3">
        <TaskStageShareBar segments={segments} />
        {openTask ? (
          <p className="pt-2 text-caption text-muted-foreground">
            {t(($) => $.task.stats.stage_in_progress_hint)}
          </p>
        ) : null}
      </div>

      <div className="mt-3 border-t">
      <BoardTableScroll
        tableClassName="min-w-[56rem]"
        colGroup={
          <colgroup>
            <col className="w-[16%]" />
            <col className="w-[13%]" />
            <col className="w-[13%]" />
            <col className="w-[11%]" />
            <col className="w-[8%]" />
            <col className="w-[18%]" />
            <col className="w-[21%]" />
          </colgroup>
        }
        headerRow={
          <>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_stage)}</th>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_entered)}</th>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_left)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_duration)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_share)}</th>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_vs_avg)}</th>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_stage_status)}</th>
          </>
        }
      >
        {shownRows.map((row) => (
          <SingleStageRow
            key={row.statusKey}
            row={row}
            label={stageLabel(row.statusKey)}
            isLongest={longest?.statusKey === row.statusKey && row.durationMs > 0}
            clock={clock}
            nowMs={Date.parse(nowIso)}
          />
        ))}
        {totalMs > 0 ? (
          <tr className="border-t bg-muted/40 font-medium">
            <td className="px-3 py-2.5">{t(($) => $.task.stats.total)}</td>
            <td className="px-3 py-2.5 font-mono text-caption tabular-nums text-muted-foreground">
              {enteredAt ? clock.format(enteredAt, Date.parse(nowIso)) : "—"}
            </td>
            <td className="px-3 py-2.5 font-mono text-caption tabular-nums text-muted-foreground">
              {openTask ? "—" : leftAt ? clock.format(leftAt, Date.parse(nowIso)) : "—"}
            </td>
            <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatWaitSpan(totalMs)}</td>
            <td className="px-3 py-2.5 text-right tabular-nums">100%</td>
            <td className="px-3 py-2.5 text-muted-foreground">—</td>
            <td className="px-3 py-2.5 text-body">
              {openTask
                ? t(($) => $.task.stats.stage_status.active)
                : t(($) => $.task.stats.stage_status.done)}
            </td>
          </tr>
        ) : null}
      </BoardTableScroll>
      </div>
    </div>
  );
}

function SingleMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-card px-3 py-2.5">
      <span className="text-caption text-muted-foreground">{label}</span>
      <span className="truncate text-body font-medium tabular-nums text-foreground" title={value}>
        {value}
      </span>
    </div>
  );
}

function SingleStageRow({
  row,
  label,
  isLongest,
  clock,
  nowMs,
}: {
  row: StageTaskEntry;
  label: string;
  isLongest: boolean;
  clock: ReturnType<typeof useBoardClock>;
  nowMs: number;
}) {
  const { t } = useBoardsT();
  if (!row.visited) {
    return (
      <tr className="border-b last:border-b-0 text-muted-foreground">
        <td className="px-3 py-2.5">{label}</td>
        <td className="px-3 py-2.5">—</td>
        <td className="px-3 py-2.5">—</td>
        <td className="px-3 py-2.5 text-right">—</td>
        <td className="px-3 py-2.5 text-right">—</td>
        <td className="px-3 py-2.5">—</td>
        <td className="px-3 py-2.5">{t(($) => $.task.stats.stage_status.skipped)}</td>
      </tr>
    );
  }
  const vsAvg =
    row.vsAvg && row.avgMs != null
      ? row.vsAvg === "below"
        ? t(($) => $.task.stats.vs_avg_below, { span: formatWaitSpan(row.avgMs) })
        : row.vsAvg === "above"
          ? t(($) => $.task.stats.vs_avg_above, { span: formatWaitSpan(row.avgMs) })
          : t(($) => $.task.stats.vs_avg_near, { span: formatWaitSpan(row.avgMs) })
      : "—";
  return (
    <tr className="border-b last:border-b-0">
      <td className="px-3 py-2.5">
        <span className="text-body font-medium">{label}</span>
        {isLongest ? (
          <StageTag>{t(($) => $.task.stats.longest_badge)}</StageTag>
        ) : null}
      </td>
      <td className="px-3 py-2.5 font-mono text-caption tabular-nums text-muted-foreground">
        {row.enteredAt ? clock.format(row.enteredAt, nowMs) : "—"}
      </td>
      <td className="px-3 py-2.5 font-mono text-caption tabular-nums text-muted-foreground">
        {row.leftAt ? clock.format(row.leftAt, nowMs) : "—"}
      </td>
      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
        {formatWaitSpan(row.durationMs)}
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{row.sharePct}%</td>
      <td className="px-3 py-2.5 text-caption text-muted-foreground">{vsAvg}</td>
      <td className="px-3 py-2.5 text-body">
        {row.inProgress
          ? t(($) => $.task.stats.stage_status.active)
          : t(($) => $.task.stats.stage_status.done)}
      </td>
    </tr>
  );
}
