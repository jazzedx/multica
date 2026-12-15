"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, BarChart3, MessageSquare, Users } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useAuthStore } from "@multica/core/auth";
import { projectListOptions } from "@multica/core/projects/queries";
import { useBoardDay } from "@multica/views/boards/use-board-day";
import { useT } from "@multica/views/i18n";
import { dashboardWorkloadOptions } from "../queries";
import { formatTokenCount } from "./usage-model";
import {
  activeWorkloadRows,
  sortWorkloadRows,
  summarizeWorkload,
  workloadSnapshot,
  type WorkloadMetricKey,
} from "./workload-model";
import { WorkloadCosts, useCutoff, useWorkloadDetails } from "./workload-details";
import { WeeklyReportDialog } from "./weekly-report-dialog";

const RANGES = [7, 30, 90] as const;
const STATUS_COLORS = {
  done: "var(--success)",
  active: "var(--chart-2)",
  closed: "var(--border)",
} as const;

function Meter({ value, max, color }: { value: number; max: number; color: string }) {
  const width = max > 0 ? Math.min(100, Math.max(value > 0 ? 3 : 0, (value / max) * 100)) : 0;
  return (
    <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
      <div className="h-full rounded-full" style={{ width: `${width}%`, background: color }} />
    </div>
  );
}

function StatusDonut({ parts }: { parts: Array<{ value: number; color: string }> }) {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  const r = 46;
  const c = 2 * Math.PI * r;
  let cursor = 0;
  const slices = total === 0
    ? []
    : parts.filter((part) => part.value > 0).map((part) => {
      const length = (part.value / total) * c;
      const slice = (
        <circle
          key={`${part.color}-${cursor}`}
          cx="60"
          cy="60"
          r={r}
          fill="none"
          stroke={part.color}
          strokeWidth="14"
          strokeDasharray={`${length} ${c - length}`}
          strokeDashoffset={-cursor}
          transform="rotate(-90 60 60)"
        />
      );
      cursor += length;
      return slice;
    });
  return (
    <svg viewBox="0 0 120 120" className="size-28 shrink-0" aria-hidden="true">
      <circle cx="60" cy="60" r={r} fill="none" stroke="var(--muted)" strokeWidth="14" />
      {slices}
    </svg>
  );
}

function MetricTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border/70 bg-surface px-3 py-2.5">
      <div className="truncate text-caption text-muted-foreground">{label}</div>
      <div className="mt-1 font-heading text-title-lg font-semibold tracking-tight tabular-nums">{value}</div>
      {hint ? <div className="mt-0.5 text-caption text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

interface SortState {
  key: WorkloadMetricKey;
  direction: "asc" | "desc";
}

export function WorkloadBoard({ wsId, workspaceName }: { wsId: string; workspaceName: string }) {
  const { t } = useT("overview");
  const viewerId = useAuthStore((s) => s.user?.id ?? "");
  const { calendar, today } = useBoardDay();
  const [projectId, setProjectId] = useState<string | null>(null);
  const projects = useQuery({ ...projectListOptions(wsId), enabled: !!wsId });
  const project = projects.data?.find((p) => p.id === projectId);
  const scope = { wsId, viewerId, projectId, timeZone: calendar.timeZone };
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const [sort, setSort] = useState<SortState>({ key: "issues_created", direction: "desc" });
  const workload = useQuery(dashboardWorkloadOptions(scope, days, today));
  const snapshot = useMemo(() => workload.data
    ? workloadSnapshot(workload.data, "", t(($) => $.wl_unknown))
    : { rows: [], summary: summarizeWorkload([]) }, [workload.data, t]);
  const { rows, summary } = snapshot;
  const details = useWorkloadDetails(snapshot);
  const cutoff = useCutoff(workload.data?.to, calendar.timeZone);
  const sorted = useMemo(() => sortWorkloadRows(rows, sort.key, sort.direction), [rows, sort]);
  const activeRows = useMemo(() => activeWorkloadRows(rows), [rows]);
  const ranked = useMemo(
    () => sortWorkloadRows(activeRows.filter((row) => row.issues_created > 0), "issues_created", "desc").slice(0, 8),
    [activeRows],
  );
  const peakCreated = Math.max(1, ...ranked.map((row) => row.issues_created));
  const topRuns = useMemo(
    () => sortWorkloadRows(activeRows.filter((row) => row.runs > 0), "runs", "desc").slice(0, 5),
    [activeRows],
  );
  const closed = Math.max(0, summary.issues_created - summary.issues_done - summary.issues_active);
  const codeVisible = rows.some((row) => row.lines > 0);

  const toggleSort = (key: WorkloadMetricKey) => {
    setSort((prev) => prev.key === key
      ? { key, direction: prev.direction === "desc" ? "asc" : "desc" }
      : { key, direction: "desc" });
  };

  if (workload.isPending || (projectId && projects.isPending)) {
    return (
      <div className="@container/workload space-y-4" aria-label={t(($) => $.wl_loading)}>
        <div className="grid grid-cols-2 gap-2 @md/workload:grid-cols-3 @4xl/workload:grid-cols-6">
          {[0, 1, 2, 3, 4, 5].map((item) => <Skeleton key={item} className="h-20 rounded-lg" />)}
        </div>
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
    );
  }

  if (workload.isError || (projectId && !project)) {
    return (
      <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-body">
        <p>{t(($) => $.wl_failed)}</p>
        <button
          type="button"
          className="mt-3 rounded-md border bg-surface px-3 py-1.5 text-label hover:bg-muted"
          onClick={() => { void workload.refetch(); void projects.refetch(); }}
        >
          {t(($) => $.retry)}
        </button>
        {projectId ? <Button variant="ghost" size="sm" onClick={() => setProjectId(null)}>{t(($) => $.usage_back_global)}</Button> : null}
      </div>
    );
  }

  const headers: Array<{ key: WorkloadMetricKey | null; label: string; numeric?: boolean }> = [
    { key: null, label: t(($) => $.wl_member) },
    { key: "issues_created", label: t(($) => $.wl_created), numeric: true },
    { key: "issues_completed", label: t(($) => $.wl_completed), numeric: true },
    { key: "issues_done", label: t(($) => $.wl_done), numeric: true },
    { key: "completion", label: t(($) => $.wl_completion), numeric: true },
    { key: "comments", label: t(($) => $.wl_comments), numeric: true },
    { key: "runs", label: t(($) => $.wl_runs), numeric: true },
    { key: "tokens", label: t(($) => $.wl_tokens), numeric: true },
    ...(codeVisible ? [{ key: "lines" as WorkloadMetricKey, label: t(($) => $.wl_code), numeric: true }] : []),
  ];

  return (
    <div className="@container/workload space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1 text-caption text-muted-foreground">
          <p>{t(($) => $.wl_hint, { days })}</p>
          <p>{cutoff}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {projects.isError ? (
            <Button variant="outline" size="sm" onClick={() => void projects.refetch()}>{t(($) => $.retry)} · {t(($) => $.usage_by_project)}</Button>
          ) : (
            <select aria-label={t(($) => $.usage_by_project)} value={projectId ?? ""} onChange={(event) => setProjectId(event.target.value || null)}
              className="h-8 max-w-full rounded-md border border-input bg-surface px-2 text-body sm:max-w-52">
              <option value="">{t(($) => $.wl_all_projects)}</option>
              {projects.data?.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          )}
          <div className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label={t(($) => $.usage_range)}>
            {RANGES.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={days === option}
                onClick={() => setDays(option)}
                className={cn(
                  "rounded-sm px-2.5 py-1 text-body font-medium tabular-nums transition-colors motion-reduce:transition-none",
                  days === option ? "bg-background text-foreground shadow-surface" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(($) => $.wl_days, { days: option })}
              </button>
            ))}
          </div>
          <WeeklyReportDialog scope={scope} workspaceName={workspaceName}
            projectName={project?.title} today={today} members={workload.data.people} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 @md/workload:grid-cols-3 @4xl/workload:grid-cols-6">
        <MetricTile
          label={t(($) => $.wl_people)}
          value={String(summary.activeMembers)}
          hint={t(($) => $.wl_of_members, { total: summary.members })}
        />
        <MetricTile label={t(($) => $.wl_created)} value={String(summary.issues_created)}
          hint={t(($) => $.wl_done) + " " + String(summary.issues_done)} />
        <MetricTile label={t(($) => $.wl_completed)} value={String(summary.issues_completed ?? "—")}
          hint={summary.issues_carried === undefined ? undefined : t(($) => $.wl_carried, { total: summary.issues_carried })} />
        <MetricTile
          label={t(($) => $.wl_completion)}
          value={summary.completion === null ? "—" : `${summary.completion}%`}
          hint={`${summary.issues_done} / ${summary.issues_created}`}
        />
        <MetricTile
          label={t(($) => $.wl_runs)}
          value={String(summary.runs)}
          hint={`${t(($) => $.wl_success)} ${summary.success === null ? t(($) => $.wl_no_result) : `${summary.success}%`}`}
        />
        <MetricTile
          label={t(($) => $.wl_tokens)}
          value={formatTokenCount(summary.tokens)}
          hint={t(($) => $.wl_cost) + " " + details.amount}
        />
      </div>

      {summary.runs > 0 && summary.runs_succeeded !== undefined &&
        summary.runs_cancelled !== undefined && summary.runs_running !== undefined &&
        summary.runs_queued !== undefined && (
        <p className="text-caption text-muted-foreground">
          {t(($) => $.wl_run_mix, {
            succeeded: summary.runs_succeeded,
            failed: summary.runs_failed,
            cancelledCount: summary.runs_cancelled,
            running: summary.runs_running,
            queued: summary.runs_queued,
          })}
        </p>
      )}

      <WorkloadCosts details={details} onProject={setProjectId} />

      <div className="grid gap-4 @4xl/workload:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="shadow-none">
          <CardHeader className="pb-1">
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="size-4 text-muted-foreground" aria-hidden="true" />
              {t(($) => $.wl_output_title)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {ranked.length === 0 ? (
              <p className="flex min-h-40 items-center justify-center text-body text-muted-foreground">
                {t(($) => $.wl_empty)}
              </p>
            ) : (
              <ul className="space-y-3">
                {ranked.map((row) => (
                  <li key={row.member_id} className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_3rem] items-center gap-3">
                    <span className="truncate text-label" title={row.name}>{row.name}</span>
                    <span className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted">
                      <span
                        className="h-full rounded-l-full"
                        style={{
                          width: `${(row.issues_done / peakCreated) * 100}%`,
                          background: STATUS_COLORS.done,
                        }}
                        title={t(($) => $.wl_done)}
                      />
                      <span
                        className="h-full"
                        style={{
                          width: `${(row.issues_active / peakCreated) * 100}%`,
                          background: STATUS_COLORS.active,
                        }}
                        title={t(($) => $.wl_active)}
                      />
                    </span>
                    <span className="text-right text-caption tabular-nums text-muted-foreground">
                      {row.issues_created}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-caption text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full" style={{ background: STATUS_COLORS.done }} />
                {t(($) => $.wl_status_done)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full" style={{ background: STATUS_COLORS.active }} />
                {t(($) => $.wl_status_active)}
              </span>
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card className="shadow-none">
            <CardHeader className="pb-1">
              <CardTitle className="flex items-center gap-2">
                <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
                {t(($) => $.wl_status_title)}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex items-center gap-4">
              <StatusDonut
                parts={[
                  { value: summary.issues_done, color: STATUS_COLORS.done },
                  { value: summary.issues_active, color: STATUS_COLORS.active },
                  { value: closed, color: STATUS_COLORS.closed },
                ]}
              />
              <ul className="min-w-0 flex-1 space-y-1.5 text-caption">
                {[
                  { label: t(($) => $.wl_status_done), value: summary.issues_done, color: STATUS_COLORS.done },
                  { label: t(($) => $.wl_status_active), value: summary.issues_active, color: STATUS_COLORS.active },
                  { label: t(($) => $.wl_status_closed), value: closed, color: STATUS_COLORS.closed },
                ].map((item) => (
                  <li key={item.label} className="flex items-center gap-2">
                    <span className="size-2 shrink-0 rounded-full" style={{ background: item.color }} />
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.label}</span>
                    <span className="tabular-nums">{item.value}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card className="shadow-none">
            <CardHeader className="pb-1">
              <CardTitle className="flex items-center gap-2">
                <Users className="size-4 text-muted-foreground" aria-hidden="true" />
                {t(($) => $.wl_runs_title)}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {topRuns.length === 0 ? (
                <p className="text-body text-muted-foreground">{t(($) => $.wl_empty)}</p>
              ) : (
                <ul className="space-y-2.5">
                  {topRuns.map((row) => (
                    <li key={row.member_id} className="flex items-center gap-3">
                      <span className="min-w-0 flex-1 truncate text-label">{row.name}</span>
                      <span className="w-20 shrink-0">
                        <Meter value={row.runs} max={Math.max(1, ...topRuns.map((item) => item.runs))} color="var(--chart-2)" />
                      </span>
                      <span className="w-10 shrink-0 text-right text-caption tabular-nums">{row.runs}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="shadow-none">
        <CardHeader className="pb-1">
          <CardTitle className="flex items-center gap-2">
            <MessageSquare className="size-4 text-muted-foreground" aria-hidden="true" />
            {t(($) => $.wl_table_title)}
            {summary.prs_merged > 0 && <span className="text-caption text-muted-foreground">
              {t(($) => $.wl_prs, { prs: summary.prs_merged })} {`· +${summary.additions} / −${summary.deletions}`}
            </span>}
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full min-w-[46rem] border-collapse text-body">
            <thead>
              <tr className="border-b border-border/70">
                {headers.map((header) => (
                  <th
                    key={header.label}
                    scope="col"
                    aria-sort={sort.key === header.key ? (sort.direction === "desc" ? "descending" : "ascending") : undefined}
                    className={cn(
                      "px-2 py-2 text-caption font-medium text-muted-foreground",
                      header.numeric ? "text-right" : "text-left",
                    )}
                  >
                    {header.key ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(header.key as WorkloadMetricKey)}
                        className={cn(
                          "inline-flex items-center gap-1 hover:text-foreground",
                          sort.key === header.key && "text-foreground",
                        )}
                      >
                        {header.label}
                        {sort.key === header.key ? <span aria-hidden="true">{sort.direction === "desc" ? "↓" : "↑"}</span> : null}
                      </button>
                    ) : header.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={headers.length} className="py-10 text-center text-body text-muted-foreground">
                    {t(($) => $.wl_empty)}
                  </td>
                </tr>
              ) : sorted.map((row) => (
                <tr key={row.member_id} className={cn("border-b border-border/50", !row.active && "text-muted-foreground")}>
                  <td className="sticky left-0 bg-surface px-2 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-label font-medium">{row.name}</span>
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.issues_created}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.issues_completed ?? "—"}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.issues_done}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">
                    <span className="inline-flex items-center gap-2">
                      <span className="hidden w-16 sm:block">
                        <Meter value={row.completion ?? 0} max={100} color="var(--chart-2)" />
                      </span>
                      {row.completion === null ? "—" : `${row.completion}%`}
                    </span>
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.comments}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">
                    {row.runs}
                    {row.runs > 0 ? (
                      <span className="ml-1 text-caption text-muted-foreground">
                        {row.success === null ? t(($) => $.wl_no_result) : `${row.success}%`}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{formatTokenCount(row.tokens)}</td>
                  {codeVisible ? (
                    <td className="px-2 py-2.5 text-right tabular-nums">
                      {row.lines > 0 ? `+${row.additions} / −${row.deletions}` : "—"}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      <p className="text-caption text-muted-foreground">{t(($) => $.wl_report_footer)}</p>
    </div>
  );
}
