"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Input } from "@multica/ui/components/ui/input";
import { cn } from "@multica/ui/lib/utils";
import { ArrowLeftRight } from "@multica/ui/icons";
import { formatTokenCount } from "../../../common/format-token-count";
import { useLocale, useT } from "../../../i18n";
import { dashboardWorkloadRangeOptions, type WorkloadScope } from "./queries";
import {
  activeWorkloadRows,
  reportRange,
  sortWorkloadRows,
  summarizeWorkload,
  workloadSnapshot,
  type ReportDates,
  type WorkloadRow,
  type WorkloadSummary,
} from "./workload-model";
import {
  compareMembers,
  comparePresetRanges,
  diffTasks,
  summaryDiffs,
  type ComparePreset,
  type CompareTask,
  type MemberDiff,
  type MemberDiffMetric,
  type MetricDiff,
  type SummaryDiffMetric,
  type TaskChange,
} from "./workload-compare";
import { useCutoff } from "./workload-details";

const PRESETS: ReadonlyArray<readonly [ComparePreset, "wl_compare_preset_today" | "wl_compare_preset_week" | "wl_compare_preset_month"]> = [
  ["today-yesterday", "wl_compare_preset_today"],
  ["this-week-last-week", "wl_compare_preset_week"],
  ["this-month-last-month", "wl_compare_preset_month"],
];

const PANE_METRICS: ReadonlyArray<SummaryDiffMetric> = [
  "activeMembers",
  "issues_created",
  "issues_completed",
  "priorityScoreCompleted",
  "runs",
  "tokens",
  "codeLines",
];

const MEMBER_COLUMNS: ReadonlyArray<MemberDiffMetric> = [
  "issues_created",
  "issues_completed",
  "priorityScoreCompleted",
  "runs",
  "tokens",
  "codeLines",
];

function summaryLabel(key: SummaryDiffMetric) {
  switch (key) {
    case "activeMembers": return "wl_people" as const;
    case "issues_created": return "wl_created" as const;
    case "issues_done": return "wl_done" as const;
    case "issues_completed": return "wl_completed" as const;
    case "issues_reopened": return "wl_trend_reopened" as const;
    case "priorityScoreCompleted": return "wl_priority_score_completed" as const;
    case "runs": return "wl_runs" as const;
    case "tokens": return "wl_tokens" as const;
    case "codeLines": return "wl_lines" as const;
    case "prs_merged": return "wl_compare_metric_prs" as const;
    case "comments": return "wl_comments" as const;
    case "completion": return "wl_completion" as const;
    case "success": return "wl_success" as const;
  }
}

function memberLabel(key: MemberDiffMetric) {
  switch (key) {
    case "issues_created": return "wl_created" as const;
    case "issues_completed": return "wl_completed" as const;
    case "priorityScoreCompleted": return "wl_priority_score_completed" as const;
    case "runs": return "wl_runs" as const;
    case "tokens": return "wl_tokens" as const;
    case "codeLines": return "wl_lines" as const;
  }
}

function statusLabelKey(category: string) {
  switch (category) {
    case "done": return "done" as const;
    case "closed":
    case "cancelled": return "closed" as const;
    case "started": return "started" as const;
    case "blocked": return "blocked" as const;
    case "unstarted": return "todo" as const;
    default: return null;
  }
}

function priorityLabelKey(priority: string | undefined) {
  return priority === "urgent" || priority === "high" || priority === "medium" || priority === "low"
    ? (`wl_priority_${priority}` as const)
    : ("wl_priority_none" as const);
}

function formatMetric(key: string, value: number | null | undefined, locale: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (key === "tokens") return formatTokenCount(value);
  if (key === "completion" || key === "success") return `${value}%`;
  return value.toLocaleString(locale);
}

function signed(delta: number): string {
  return delta > 0 ? `+${delta.toLocaleString()}` : delta.toLocaleString();
}

function deltaTone(delta: number | null): string {
  if (delta === null || delta === 0) return "text-muted-foreground";
  return delta > 0 ? "text-success" : "text-destructive";
}

function DeltaChip({ diff }: { diff: MetricDiff }) {
  if (diff.delta === null) return null;
  return (
    <span className={cn("text-caption tabular-nums", deltaTone(diff.delta))}>
      {signed(diff.delta)}
      {diff.percent !== null ? ` (${diff.percent > 0 ? "+" : ""}${diff.percent}%)` : ""}
    </span>
  );
}

function ComparePane({
  side,
  dates,
  onDates,
  today,
  snapshot,
  isLoading,
  isError,
  isFetching,
  invalid,
  onRetry,
  summaryDeltas,
  cutoff,
  retryLabel,
}: {
  side: "left" | "right";
  dates: ReportDates;
  onDates: (next: ReportDates) => void;
  today: string;
  snapshot: { rows: WorkloadRow[]; summary: WorkloadSummary } | null;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  invalid: boolean;
  onRetry: () => void;
  summaryDeltas: Map<string, MetricDiff>;
  cutoff: string;
  retryLabel: string;
}) {
  const { t } = useT("overview");
  const locale = useLocale();
  const rows = useMemo(
    () => (snapshot ? sortWorkloadRows(activeWorkloadRows(snapshot.rows), "issues_created", "desc") : []),
    [snapshot],
  );
  const label = side === "left" ? t(($) => $.wl_compare_base) : t(($) => $.wl_compare_target);
  return (
    <section
      aria-label={label}
      data-compare-side={side}
      className={cn(
        "min-w-0 rounded-xl border bg-card p-4",
        side === "left" ? "border-border/70" : "border-brand/30",
      )}
    >
      <header className="space-y-2 border-b border-border/60 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-caption font-medium",
              side === "left" ? "bg-muted text-muted-foreground" : "bg-brand/10 text-brand",
            )}
          >
            {label}
          </span>
          <span className="text-caption tabular-nums text-muted-foreground">
            {dates.fromDate} — {dates.toDate}
          </span>
        </div>
        <div className="flex flex-wrap items-end gap-2" data-export-ignore>
          <label className="min-w-0 space-y-1">
            <span className="block text-caption text-muted-foreground">{t(($) => $.wl_report_from)}</span>
            <Input
              type="date"
              value={dates.fromDate}
              max={dates.toDate || today}
              onChange={(event) => onDates({ ...dates, fromDate: event.target.value })}
            />
          </label>
          <label className="min-w-0 space-y-1">
            <span className="block text-caption text-muted-foreground">{t(($) => $.wl_report_to)}</span>
            <Input
              type="date"
              value={dates.toDate}
              min={dates.fromDate}
              max={today}
              onChange={(event) => onDates({ ...dates, toDate: event.target.value })}
            />
          </label>
        </div>
        {cutoff ? <p className="text-caption text-muted-foreground">{cutoff}</p> : null}
      </header>
      <div className="mt-3 space-y-3">
        {invalid ? (
          <p role="alert" className="text-caption text-destructive">{t(($) => $.wl_report_invalid_range)}</p>
        ) : isLoading || (isFetching && !snapshot) ? (
          <p className="text-caption text-muted-foreground">{t(($) => $.wl_compare_loading)}</p>
        ) : isError || !snapshot ? (
          <div role="alert" className="flex items-center gap-2 text-caption text-destructive">
            <span>{t(($) => $.wl_compare_failed)}</span>
            <Button size="sm" variant="outline" onClick={onRetry}>{retryLabel}</Button>
          </div>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PANE_METRICS.map((key) => {
                const value = snapshot.summary[key];
                const diff = summaryDeltas.get(key);
                return (
                  <div key={key} className="min-w-0 rounded-lg border border-border/60 bg-surface px-2.5 py-2">
                    <dt className="truncate text-caption text-muted-foreground">{t(($) => $[summaryLabel(key)])}</dt>
                    <dd className="flex flex-wrap items-baseline gap-x-1.5 text-label font-semibold tabular-nums">
                      <span>{formatMetric(key, value, locale)}</span>
                      {side === "right" && diff ? <DeltaChip diff={diff} /> : null}
                    </dd>
                  </div>
                );
              })}
            </dl>
            {rows.length === 0 ? (
              <p className="text-caption text-muted-foreground">{t(($) => $.wl_empty)}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[32rem] border-collapse text-caption">
                  <thead>
                    <tr className="border-b border-border/70 text-muted-foreground">
                      <th scope="col" className="px-1 py-1.5 text-left font-medium">{t(($) => $.wl_member)}</th>
                      {MEMBER_COLUMNS.map((column) => (
                        <th key={column} scope="col" className="px-1 py-1.5 text-right font-medium">
                          {t(($) => $[memberLabel(column)])}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.member_id} className="border-b border-border/40 last:border-b-0">
                        <th scope="row" className="max-w-40 truncate px-1 py-1.5 text-left font-medium" title={row.name}>
                          {row.name}
                        </th>
                        {MEMBER_COLUMNS.map((column) => (
                          <td key={column} className="px-1 py-1.5 text-right tabular-nums">
                            {formatMetric(column, row[column], locale)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function TaskChangeRow({ change }: { change: TaskChange }) {
  const { t } = useT("overview");
  const statusText = (task: CompareTask) => {
    const key = statusLabelKey(task.statusCategory);
    return key ? t(($) => $[key]) : task.status;
  };
  const kindClass =
    change.kind === "added"
      ? "bg-success/15 text-success"
      : change.kind === "removed"
        ? "bg-destructive/15 text-destructive"
        : "bg-warning/15 text-warning";
  const kindLabel =
    change.kind === "added"
      ? t(($) => $.wl_compare_task_added)
      : change.kind === "removed"
        ? t(($) => $.wl_compare_task_removed)
        : t(($) => $.wl_compare_task_changed);
  const task = change.right ?? change.left;
  const before = change.left;
  const after = change.right;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 px-3 py-2 text-caption">
      <span className={cn("shrink-0 rounded-full px-2 py-0.5", kindClass)}>{kindLabel}</span>
      <span className="shrink-0 font-mono tabular-nums text-muted-foreground">{change.identifier}</span>
      <span className="min-w-0 flex-1 truncate font-medium" title={change.title}>{change.title}</span>
      <span className="shrink-0 text-muted-foreground">{task?.owner}</span>
      {change.kind === "changed" && before && after ? (
        <span className="flex shrink-0 flex-wrap items-center gap-2">
          {change.fields.includes("status") ? (
            <span>
              <span className="text-muted-foreground">{t(($) => $.wl_compare_field_status)} </span>
              <span className="text-muted-foreground">{statusText(before)}</span>
              {" → "}
              <span className="font-medium">{statusText(after)}</span>
            </span>
          ) : null}
          {change.fields.includes("priority") ? (
            <span>
              <span className="text-muted-foreground">{t(($) => $.wl_compare_field_priority)} </span>
              <span className="text-muted-foreground">{t(($) => $[priorityLabelKey(before.priority)])}</span>
              {" → "}
              <span className="font-medium">{t(($) => $[priorityLabelKey(after.priority)])}</span>
            </span>
          ) : null}
          {change.fields.includes("owner") ? (
            <span>
              <span className="text-muted-foreground">{t(($) => $.wl_compare_field_owner)} </span>
              <span className="text-muted-foreground">{before.owner}</span>
              {" → "}
              <span className="font-medium">{after.owner}</span>
            </span>
          ) : null}
        </span>
      ) : task ? (
        <span className="shrink-0 text-muted-foreground">{statusText(task)}</span>
      ) : null}
    </li>
  );
}

function MemberDiffTable({ rows }: { rows: MemberDiff[] }) {
  const { t } = useT("overview");
  const locale = useLocale();
  const changed = rows.filter((row) => row.magnitude > 0 || row.state !== "both");
  if (changed.length === 0) {
    return <p className="text-caption text-muted-foreground">{t(($) => $.wl_compare_no_diff)}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[42rem] border-collapse text-caption">
        <thead>
          <tr className="border-b border-border/70 text-muted-foreground">
            <th scope="col" className="px-1 py-2 text-left font-medium">{t(($) => $.wl_member)}</th>
            {MEMBER_COLUMNS.map((column) => (
              <th key={column} scope="col" className="px-1 py-2 text-right font-medium">
                {t(($) => $[memberLabel(column)])}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {changed.map((row) => (
            <tr key={row.id} className="border-b border-border/50 last:border-b-0">
              <th scope="row" className="max-w-44 px-1 py-2 text-left">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium" title={row.name}>{row.name}</span>
                  {row.state !== "both" ? (
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-1.5 py-0.5 text-caption",
                        row.state === "right-only"
                          ? "bg-success/15 text-success"
                          : "bg-destructive/15 text-destructive",
                      )}
                    >
                      {row.state === "right-only"
                        ? t(($) => $.wl_compare_only_right)
                        : t(($) => $.wl_compare_only_left)}
                    </span>
                  ) : null}
                </span>
              </th>
              {MEMBER_COLUMNS.map((column) => {
                const diff = row.metrics[column];
                return (
                  <td key={column} className="px-1 py-2 text-right tabular-nums">
                    <span>{formatMetric(column, diff.left, locale)}</span>
                    <span className="text-muted-foreground"> → </span>
                    <span>{formatMetric(column, diff.right, locale)}</span>
                    {diff.delta !== null && diff.delta !== 0 ? (
                      <span className={cn("ml-1.5", deltaTone(diff.delta))}>{signed(diff.delta)}</span>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WorkloadCompareView({
  scope,
  today,
  initialPreset,
  unknownLabel,
}: {
  scope: WorkloadScope;
  today: string;
  initialPreset: ComparePreset;
  unknownLabel: string;
}) {
  const { t } = useT("overview");
  const locale = useLocale();
  const [preset, setPreset] = useState<ComparePreset | "custom">(initialPreset);
  const [dates, setDates] = useState(() => comparePresetRanges(initialPreset, today));
  const choosePreset = (next: ComparePreset) => {
    setPreset(next);
    setDates(comparePresetRanges(next, today));
  };
  const setSide = (side: "left" | "right", next: ReportDates) => {
    setPreset("custom");
    setDates((current) => ({ ...current, [side]: next }));
  };
  const leftRange = useMemo(
    () => reportRange(dates.left.fromDate, dates.left.toDate, scope.timeZone, today),
    [dates.left, scope.timeZone, today],
  );
  const rightRange = useMemo(
    () => reportRange(dates.right.fromDate, dates.right.toDate, scope.timeZone, today),
    [dates.right, scope.timeZone, today],
  );
  const leftQuery = useQuery(dashboardWorkloadRangeOptions(scope, leftRange?.from ?? "", leftRange?.to ?? ""));
  const rightQuery = useQuery(dashboardWorkloadRangeOptions(scope, rightRange?.from ?? "", rightRange?.to ?? ""));
  const leftCutoff = useCutoff(leftQuery.data?.to, scope.timeZone);
  const rightCutoff = useCutoff(rightQuery.data?.to, scope.timeZone);
  const leftSnap = useMemo(
    () => (leftQuery.data ? workloadSnapshot(leftQuery.data, "", unknownLabel) : null),
    [leftQuery.data, unknownLabel],
  );
  const rightSnap = useMemo(
    () => (rightQuery.data ? workloadSnapshot(rightQuery.data, "", unknownLabel) : null),
    [rightQuery.data, unknownLabel],
  );
  const leftSummary = leftSnap?.summary ?? summarizeWorkload([]);
  const rightSummary = rightSnap?.summary ?? summarizeWorkload([]);
  const diffs = useMemo(() => summaryDiffs(leftSummary, rightSummary), [leftSummary, rightSummary]);
  const diffByKey = useMemo(() => new Map(diffs.map((diff) => [diff.key, diff])), [diffs]);
  const memberDiffs = useMemo(
    () => (leftSnap && rightSnap ? compareMembers(leftSnap.rows, rightSnap.rows) : []),
    [leftSnap, rightSnap],
  );
  const taskChanges = useMemo(
    () => (leftSnap && rightSnap ? diffTasks(leftSnap.rows, rightSnap.rows) : []),
    [leftSnap, rightSnap],
  );
  const bothReady = Boolean(leftSnap && rightSnap);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" data-export-ignore>
        {PRESETS.map(([id, labelKey]) => (
          <Button
            key={id}
            size="sm"
            variant={preset === id ? "secondary" : "outline"}
            aria-pressed={preset === id}
            onClick={() => choosePreset(id)}
          >
            {t(($) => $[labelKey])}
          </Button>
        ))}
      </div>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <ComparePane
          side="left"
          dates={dates.left}
          onDates={(next) => setSide("left", next)}
          today={today}
          snapshot={leftSnap}
          isLoading={leftQuery.isPending}
          isError={leftQuery.isError}
          isFetching={leftQuery.isFetching}
          invalid={!leftRange}
          onRetry={() => void leftQuery.refetch()}
          summaryDeltas={diffByKey}
          cutoff={leftCutoff}
          retryLabel={t(($) => $.retry)}
        />
        <ComparePane
          side="right"
          dates={dates.right}
          onDates={(next) => setSide("right", next)}
          today={today}
          snapshot={rightSnap}
          isLoading={rightQuery.isPending}
          isError={rightQuery.isError}
          isFetching={rightQuery.isFetching}
          invalid={!rightRange}
          onRetry={() => void rightQuery.refetch()}
          summaryDeltas={diffByKey}
          cutoff={rightCutoff}
          retryLabel={t(($) => $.retry)}
        />
      </div>
      {bothReady ? (
        <Card className="min-w-0 gap-3 shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ArrowLeftRight className="size-4 text-muted-foreground" aria-hidden="true" />
              {t(($) => $.wl_compare_diff_title)}
            </CardTitle>
          </CardHeader>
          <CardContent className="min-w-0 space-y-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] border-collapse text-body">
                <thead>
                  <tr className="border-b border-border/70 text-caption text-muted-foreground">
                    <th scope="col" className="px-2 py-2 text-left font-medium">{t(($) => $.wl_compare_metric_column)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_compare_base)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_compare_target)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_compare_delta_column)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_compare_percent_column)}</th>
                  </tr>
                </thead>
                <tbody>
                  {diffs.map((diff) => (
                    <tr key={diff.key} className="border-b border-border/50 last:border-b-0">
                      <th scope="row" className="px-2 py-2 text-left font-medium">
                        {t(($) => $[summaryLabel(diff.key as SummaryDiffMetric)])}
                      </th>
                      <td className="px-2 py-2 text-right tabular-nums">{formatMetric(diff.key, diff.left, locale)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{formatMetric(diff.key, diff.right, locale)}</td>
                      <td className={cn("px-2 py-2 text-right tabular-nums", deltaTone(diff.delta))}>
                        {diff.delta === null ? "—" : signed(diff.delta)}
                      </td>
                      <td className={cn("px-2 py-2 text-right tabular-nums", deltaTone(diff.delta))}>
                        {diff.percent === null ? "—" : `${diff.percent > 0 ? "+" : ""}${diff.percent}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <section className="space-y-2">
              <h3 className="text-label font-medium">{t(($) => $.wl_compare_members_title)}</h3>
              <MemberDiffTable rows={memberDiffs} />
            </section>
            <section className="space-y-2">
              <h3 className="text-label font-medium">{t(($) => $.wl_compare_tasks_title)}</h3>
              <p className="text-caption text-muted-foreground">{t(($) => $.wl_compare_tasks_note)}</p>
              {taskChanges.length === 0 ? (
                <p className="text-caption text-muted-foreground">{t(($) => $.wl_compare_tasks_empty)}</p>
              ) : (
                <ul className="space-y-1.5">
                  {taskChanges.map((change) => (
                    <TaskChangeRow key={`${change.kind}-${change.id}`} change={change} />
                  ))}
                </ul>
              )}
            </section>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
