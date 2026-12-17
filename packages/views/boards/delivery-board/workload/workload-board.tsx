"use client";

import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useReducedMotion } from "@multica/core/appearance";
import { Pin, Users } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useAuthStore } from "@multica/core/auth";
import { projectListOptions } from "@multica/core/projects/queries";
import { useBoardDay } from "../../use-board-day";
import { SegmentedToggle } from "../../../common/segmented-toggle";
import { useT } from "../../../i18n";
import { OverviewSelect } from "../../../common/overview-select";
import { dashboardWorkloadOptions } from "./queries";
import { formatTokenCount } from "../../../common/format-token-count";
import {
  activeWorkloadRows,
  sortWorkloadRows,
  summarizeWorkload,
  taskValueRows,
  workloadCodeVisible,
  workloadSnapshot,
  type WorkloadMetricKey,
  type WorkloadRow,
} from "./workload-model";
import { WorkloadCosts, useCutoff, useWorkloadDetails } from "./workload-details";
import { WorkloadPlot } from "./workload-plot";
import { WorkloadTrendPanel } from "./workload-trend";
import { WeeklyReportDialog } from "./weekly-report-dialog";
import { TrendAnalysisDialog } from "./trend-analysis-dialog";
import { DailyBreakdown } from "./daily-breakdown";

const RANGES = ["daily", 7, 30, 90] as const;
type RangeOption = (typeof RANGES)[number];

function priorityLabelKey(priority: string) {
  return priority === "urgent" || priority === "high" || priority === "medium" || priority === "low"
    ? (`wl_priority_${priority}` as const)
    : ("wl_priority_none" as const);
}
function Meter({ value, max, color }: { value: number; max: number; color: string }) {
  const width = max > 0 ? Math.min(100, Math.max(value > 0 ? 3 : 0, (value / max) * 100)) : 0;
  return (
    <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
      <div className="h-full rounded-full" style={{ width: `${width}%`, background: color }} />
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
  const [range, setRange] = useState<RangeOption>(30);
  const days = range === "daily" ? 30 : range;
  const [sort, setSort] = useState<SortState>({ key: "issues_created", direction: "desc" });
  const workload = useQuery(dashboardWorkloadOptions(scope, days, today));
  const snapshot = useMemo(() => workload.data
    ? workloadSnapshot(workload.data, "", t(($) => $.wl_unknown))
    : {
        rows: [],
        summary: summarizeWorkload([]),
        codeStatus: "none" as const,
        codeCoverage: { connected: 0, read: 0 },
        daily: [],
      }, [workload.data, t]);
  const { rows, summary, codeStatus, codeCoverage, daily } = snapshot;
  const details = useWorkloadDetails(snapshot);
  const cutoff = useCutoff(workload.data?.to, calendar.timeZone);
  const sorted = useMemo(() => sortWorkloadRows(rows, sort.key, sort.direction), [rows, sort]);
  const [selectedId,setSelectedId]=useState<string|null>(null);
  const selected=rows.find(row=>row.member_id===selectedId && row.active);
  const pinnedRef=useRef<HTMLTableRowElement>(null);
  const reduce=useReducedMotion();
  const focusRow=()=>{
    const node=pinnedRef.current;
    if(!node)return;
    node.focus({preventScroll:true});
    node.scrollIntoView({block:"center",inline:"nearest",behavior:reduce?"instant":"smooth"});
  };
  // Code volume comes from the workspace's connected repositories. A
  // workspace with none, or a code host that did not answer, has no number to
  // show — the board's summary card says which, instead of the roster quietly
  // dropping a column.
  const codeVisible = workloadCodeVisible(rows, codeStatus);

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
    { key: "priorityScore", label: t(($) => $.wl_priority_score), numeric: true },
    { key: "priorityScoreCompleted", label: t(($) => $.wl_priority_score_completed), numeric: true },
    { key: "completion", label: t(($) => $.wl_completion), numeric: true },
    { key: "comments", label: t(($) => $.wl_comments), numeric: true },
    { key: "runs", label: t(($) => $.wl_runs), numeric: true },
    { key: "tokens", label: t(($) => $.wl_tokens), numeric: true },
    ...(codeVisible ? [
      { key: "commits" as WorkloadMetricKey, label: t(($) => $.wl_commits), numeric: true },
      { key: "code_merges" as WorkloadMetricKey, label: t(($) => $.wl_code_merges), numeric: true },
      { key: "codeLines" as WorkloadMetricKey, label: t(($) => $.wl_code), numeric: true },
      { key: "codeRepos" as WorkloadMetricKey, label: t(($) => $.wl_code_repos), numeric: true },
    ] : []),
  ];

  return (
    <div className="@container/workload space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1 text-caption text-muted-foreground">
          <p>
            {range === "daily"
              ? t(($) => $.wl_daily_hint, { days })
              : t(($) => $.wl_hint, { days })}
          </p>
          <p>{cutoff}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {projects.isError ? (
            <Button variant="outline" size="sm" onClick={() => void projects.refetch()}>{t(($) => $.retry)} · {t(($) => $.usage_by_project)}</Button>
          ) : (
            <OverviewSelect
              aria-label={t(($) => $.usage_by_project)}
              className="w-52"
              value={projectId ?? ""}
              onChange={(next) => setProjectId(next || null)}
              options={[
                { value: "", label: t(($) => $.wl_all_projects) },
                ...(projects.data ?? []).map((item) => ({ value: item.id, label: item.title })),
              ]}
            />
          )}
          <SegmentedToggle
            size="board"
            aria-label={t(($) => $.usage_range)}
            value={String(range)}
            options={RANGES.map((option) =>
              [
                String(option),
                option === "daily"
                  ? t(($) => $.wl_range_daily)
                  : t(($) => $.wl_days, { days: option }),
              ] as const,
            )}
            onChange={(next) => setRange(next === "daily" ? "daily" : (Number(next) as 7 | 30 | 90))}
          />
          <TrendAnalysisDialog daily={daily} />
          <WeeklyReportDialog scope={scope} workspaceName={workspaceName}
            projectName={project?.title} today={today} members={workload.data.people} />
        </div>
      </div>

      {range === "daily" ? <DailyBreakdown daily={daily} days={days} /> : null}

      <WorkloadPlot
        rows={rows} summary={summary} codeStatus={codeStatus} codeCoverage={codeCoverage} selected={selected}
        onSelect={setSelectedId} onDetails={focusRow}
      />

      <ContributionAndTaskValue rows={rows} />

      <WorkloadTrendPanel rows={rows} />

      <WorkloadCosts details={details} onProject={setProjectId} />

      <Card className="shadow-none">
        <CardHeader className="pb-1">
          <CardTitle className="flex items-center gap-2">
            <Users className="size-4 text-muted-foreground" aria-hidden="true" />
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
                <tr key={row.member_id}
                  ref={row === selected ? pinnedRef : undefined}
                  tabIndex={row === selected ? -1 : undefined}
                  className={cn("border-b border-border/50", !row.active && "text-muted-foreground", row === selected && "bg-brand/10")}
                >
                  <td className="sticky left-0 bg-surface px-2 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      {row === selected && <Pin className="size-3.5 shrink-0 text-brand" />}
                      <span className="min-w-0 truncate text-label font-medium">{row.name}</span>
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.issues_created}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.issues_completed ?? "—"}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.issues_done}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.priorityScore || "—"}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{row.priorityScoreCompleted || "—"}</td>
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
                        {row.success === null ? t(($) => $.wl_no_result) : t(($) => $.wl_success_short, { pct: row.success })}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{formatTokenCount(row.tokens)}</td>
                  {codeVisible ? (
                    <>
                      <td className="px-2 py-2.5 text-right tabular-nums">{(row.commits ?? 0) || "—"}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{(row.code_merges ?? 0) || "—"}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums">
                        {row.codeLines > 0 ? (
                          <span>
                            <span className="text-brand">+{row.code_additions ?? 0}</span>{" "}
                            <span className="text-muted-foreground">−{row.code_deletions ?? 0}</span>
                          </span>
                        ) : "—"}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{row.codeRepos || "—"}</td>
                    </>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      <p className="text-caption text-muted-foreground">{t(($) => $.wl_priority_note)}</p>
      <p className="text-caption text-muted-foreground">{t(($) => $.wl_report_footer)}</p>
    </div>
  );
}

/**
 * Contribution ranking by priority-weighted score and the most valuable tasks
 * in the window. Counts say how much someone did; the weighted score says how
 * much it mattered, so a single urgent task is not drowned by ten low ones.
 */
function ContributionAndTaskValue({ rows }: { rows: WorkloadRow[] }) {
  const { t } = useT("overview");
  const ranked = useMemo(
    () => sortWorkloadRows(activeWorkloadRows(rows), "priorityScoreCompleted", "desc").slice(0, 8),
    [rows],
  );
  const peak = ranked[0]?.priorityScoreCompleted ?? 0;
  const tasks = useMemo(() => taskValueRows(rows), [rows]);
  return (
    <div className="grid gap-4 @3xl/workload:grid-cols-2">
      <Card className="shadow-none">
        <CardHeader className="pb-1">
          <CardTitle className="text-title-sm">{t(($) => $.wl_contribution_title)}</CardTitle>
          <p className="text-caption text-muted-foreground">{t(($) => $.wl_priority_note)}</p>
        </CardHeader>
        <CardContent>
          {ranked.length === 0 ? (
            <p className="py-6 text-center text-caption text-muted-foreground">
              {t(($) => $.wl_contribution_empty)}
            </p>
          ) : (
            <ol className="space-y-2">
              {ranked.map((row, index) => (
                <li key={row.member_id} className="flex items-center gap-3 text-body">
                  <span className="w-5 text-right text-caption tabular-nums text-muted-foreground">{index + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{row.name}</span>
                  <span className="hidden w-28 sm:block">
                    <Meter value={row.priorityScoreCompleted} max={peak} color="var(--chart-3)" />
                  </span>
                  <span className="w-20 text-right tabular-nums font-medium">{row.priorityScoreCompleted}</span>
                  <span className="hidden w-24 text-right text-caption tabular-nums text-muted-foreground sm:block">
                    {t(($) => $.wl_priority_score)} {row.priorityScore}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
      <Card className="shadow-none">
        <CardHeader className="pb-1">
          <CardTitle className="text-title-sm">{t(($) => $.wl_task_value_title)}</CardTitle>
          <p className="text-caption text-muted-foreground">{t(($) => $.wl_priority_note)}</p>
        </CardHeader>
        <CardContent>
          {tasks.length === 0 ? (
            <p className="py-6 text-center text-caption text-muted-foreground">{t(($) => $.wl_task_empty)}</p>
          ) : (
            <ul className="space-y-1.5">
              {tasks.map((task) => (
                <li key={task.id} className="flex min-w-0 items-center gap-2 border-b border-border/40 pb-1.5 text-caption">
                  <span className="shrink-0 tabular-nums text-muted-foreground">{task.identifier}</span>
                  <span className="min-w-0 flex-1 truncate" title={task.title}>{task.title}</span>
                  <span className="shrink-0 text-muted-foreground">{task.owner}</span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5">
                    {t(($) => $[priorityLabelKey(task.priority)])}
                  </span>
                  <span className="w-8 shrink-0 text-right font-medium tabular-nums">{task.weight}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
