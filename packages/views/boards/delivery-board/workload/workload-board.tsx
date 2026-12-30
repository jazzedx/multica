"use client";

import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useReducedMotion } from "@multica/core/appearance";
import { ArrowLeftRight, ChevronRight, Download, Pin, TriangleAlert, Users } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useAuthStore } from "@multica/core/auth";
import { mergeWorkloadCode } from "@multica/core/dashboard";
import { projectListOptions } from "@multica/core/projects/queries";
import { useCustomPricingStore } from "@multica/core/runtimes/custom-pricing-store";
import { BOARD_TABLE_BODY_MAX_CLASS } from "../../board-table-scroll";
import { useBoardDay } from "../../use-board-day";
import { SegmentedToggle } from "../../../common/segmented-toggle";
import { useT } from "../../../i18n";
import { BoardSelect } from "../../../common/board-select";
import { CollectionPageState } from "../../../layout/collection-page";
import { dashboardWorkloadCodeOptions, dashboardWorkloadOptions } from "./queries";
import { formatTokenCount } from "../../../common/format-token-count";
import {
  activeWorkloadRows,
  referenceCost,
  reportedCost,
  sortWorkloadRows,
  summarizeWorkload,
  workloadCodeVisible,
  workloadSnapshot,
  type WorkloadCostCoverage,
  type WorkloadMetricKey,
  type WorkloadRow,
} from "./workload-model";
import { WorkloadCosts, useCodeRefreshed, useCutoff, useWorkloadDetails } from "./workload-details";
import { MetricDefinition, type DefinedMetric } from "./metric-definition";
import { WorkloadPlot } from "./workload-plot";
import { WorkloadOutputPanel } from "./workload-output";
import { WorkloadTrendPanel } from "./workload-trend";
import { WorkloadCompareView } from "./workload-compare-view";
import { defaultComparePreset } from "./workload-compare";
import { buildElementExportHtml, downloadHtml, exportHtmlFileName } from "./export-html";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "../../../navigation";

const RANGES = ["daily", 7, 30, 90] as const;
type RangeOption = (typeof RANGES)[number];

function costCoverageKey(coverage: WorkloadCostCoverage) {
  switch (coverage) {
    case "reported": return "wl_cost" as const;
    case "estimated": return "usage_estimated" as const;
    case "partial": return "usage_incomplete" as const;
    default: return "usage_no_price" as const;
  }
}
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

export function WorkloadBoard({ wsId, workspaceName, projectsSection }: { wsId: string; workspaceName: string; projectsSection?: ReactNode }) {
  const { t } = useT("overview");
  const viewerId = useAuthStore((s) => s.user?.id ?? "");
  // Saved custom rates change estimateCost's output; subscribing re-prices the board.
  const pricings = useCustomPricingStore((s) => s.pricings);
  const { calendar, today } = useBoardDay();
  const [projectId, setProjectId] = useState<string | null>(null);
  const projects = useQuery({ ...projectListOptions(wsId), enabled: !!wsId });
  const project = projects.data?.find((p) => p.id === projectId);
  const scope = { wsId, viewerId, projectId, timeZone: calendar.timeZone };
  const [range, setRange] = useState<RangeOption>(7);
  const days = range === "daily" ? 1 : range;
  // The "daily" range is today only; a daily bucket would leave one point and
  // no trend, so the server buckets that window by hour instead.
  const granularity = range === "daily" ? ("hour" as const) : undefined;
  const [sort, setSort] = useState<SortState>({ key: "issues_created", direction: "desc" });
  const workload = useQuery(dashboardWorkloadOptions(scope, days, today, granularity));
  // Pin the second read to the exact server window, including the cutoff. It
  // brings the code figures alone, which join the roster by user id; while a
  // refresh waits for them, the previous figures stay beside the new roster.
  // Older servers ignore the hint and return the complete snapshot at once.
  const pending = workload.data?.code_status === "pending" ? workload.data : undefined;
  const code = useQuery(dashboardWorkloadCodeOptions(scope, pending?.from ?? "", pending?.to ?? "", granularity));
  const report = useMemo(
    () => (pending && code.data ? mergeWorkloadCode(pending, code.data) : workload.data),
    [pending, code.data, workload.data],
  );
  const [compareMode, setCompareMode] = useState(false);
  const [exportError, setExportError] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);
  const snapshot = useMemo(() => {
    // estimateCost reads saved custom rates imperatively; reading them here
    // keeps the memo in step when a rate is changed on the runtimes page.
    void pricings;
    return report
      ? workloadSnapshot(report, "", t(($) => $.wl_unknown))
      : {
          rows: [],
          summary: summarizeWorkload([]),
          codeStatus: "none" as const,
          codeCoverage: { connected: 0, read: 0 },
          codeRefreshedAt: null,
          daily: [],
          projectTrends: [],
          granularity: "day" as const,
        };
  }, [report, t, pricings]);
  const { rows, summary, codeCoverage } = snapshot;
  const codeStatus = snapshot.codeStatus === "pending" && code.isError ? "unavailable" : snapshot.codeStatus;
  const details = useWorkloadDetails(snapshot);
  const cutoff = useCutoff(report?.to, calendar.timeZone);
  const codeRefreshed = useCodeRefreshed(snapshot.codeRefreshedAt, calendar.timeZone);
  const sorted = useMemo(() => sortWorkloadRows(rows, sort.key, sort.direction), [rows, sort]);
  const [selectedId,setSelectedId]=useState<string|null>(null);
  const [expandedMember,setExpandedMember]=useState<string|null>(null);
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

  // The project section leads the page in compare mode and sits beside the
  // gauge in the overview; the key keeps the table mounted, with any open
  // edit, while a range loads.
  const projectsLead = <Fragment key="projects">{projectsSection}</Fragment>;

  if (workload.isPending || (projectId && projects.isPending)) {
    return (
      <div className="@container/workload space-y-4">
        <Skeleton className="h-9 rounded-lg" />
        <Fragment key="overview">
          <WorkloadPlot
            key="plot"
            loading
            rows={rows}
            summary={summary}
            codeStatus={codeStatus}
            codeCoverage={codeCoverage}
            codeProjectScoped={projectId !== null}
            selected={selected}
            onSelect={setSelectedId}
            onDetails={focusRow}
            projects={projectsSection}
          />
          <Skeleton className="h-72 rounded-xl" />
        </Fragment>
        {/* Beside the projects, not around them: that section stays editable
            and its changes are no loading news. */}
        <span role="status" className="sr-only">{t(($) => $.wl_loading)}</span>
      </div>
    );
  }

  if (workload.isError || (projectId && !project)) {
    return (
      <div className="space-y-4">
        <CollectionPageState
          role="alert"
          icon={TriangleAlert}
          title={t(($) => $.wl_failed)}
          actions={
            <>
              <Button variant="outline" size="sm" onClick={() => { void workload.refetch(); void projects.refetch(); }}>
                {t(($) => $.retry)}
              </Button>
              {projectId ? <Button variant="ghost" size="sm" onClick={() => setProjectId(null)}>{t(($) => $.usage_back_global)}</Button> : null}
            </>
          }
        />
        {projectsSection}
      </div>
    );
  }

  // Contribution rank by priority-weighted score completed in the window. The
  // ranking used to be its own card; it now rides in the member's name cell so
  // the roster stays the single place to read who contributed what.
  const rankedCompleted = activeWorkloadRows(rows)
    .filter((row) => row.priorityScoreCompleted > 0)
    .sort((a, b) => b.priorityScoreCompleted - a.priorityScoreCompleted || a.name.localeCompare(b.name));
  const rankOf = new Map(rankedCompleted.map((row, index) => [row.member_id, index + 1]));

  const headers: Array<{ key: (WorkloadMetricKey & DefinedMetric) | null; label: string; numeric?: boolean }> = [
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
    { key: "estimatedCostUsd", label: t(($) => $.wl_reference_cost), numeric: true },
    ...(codeVisible ? [
      { key: "commits" as const, label: t(($) => $.wl_commits), numeric: true },
      { key: "code_merges" as const, label: t(($) => $.wl_code_merges), numeric: true },
      { key: "codeLines" as const, label: t(($) => $.wl_code), numeric: true },
      { key: "codeRepos" as const, label: t(($) => $.wl_code_repos), numeric: true },
    ] : []),
  ];

  const exportView = () => {
    const node = exportRef.current;
    if (!node) return;
    setExportError(false);
    try {
      const projectLabel = project?.title ?? t(($) => $.wl_all_projects);
      const title = [workspaceName, projectLabel, t(($) => $.wl_export_title)].filter(Boolean).join(" · ");
      const html = buildElementExportHtml(node, title);
      const fileParts = [
        "project-delivery",
        compareMode ? "compare" : range === "daily" ? "daily" : `${range}d`,
        projectLabel,
        today,
      ];
      downloadHtml(html, exportHtmlFileName(fileParts));
    } catch {
      setExportError(true);
    }
  };

  return (
    <div ref={exportRef} className="@container/workload space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1 text-caption text-muted-foreground">
          {compareMode ? (
            <p>{t(($) => $.wl_compare_hint)}</p>
          ) : (
            <>
              <p>{t(($) => $.wl_hint, { days })}</p>
              <p>{cutoff}</p>
              {codeRefreshed ? <p>{codeRefreshed}</p> : null}
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-export-ignore>
          {projects.isError ? (
            <Button variant="outline" size="sm" onClick={() => void projects.refetch()}>{t(($) => $.retry)} · {t(($) => $.usage_by_project)}</Button>
          ) : (
            <BoardSelect
              // Scopes the workload figures only; the project list below keeps
              // its own filters, so the trigger names what it narrows.
              label={t(($) => $.wl_project_scope)}
              ariaLabel={t(($) => $.wl_project_scope_aria)}
              className="w-60"
              value={projectId ?? ""}
              onChange={(next) => setProjectId(next || null)}
              options={[
                { value: "", label: t(($) => $.wl_all_projects) },
                ...(projects.data ?? []).map((item) => ({ value: item.id, label: item.title })),
              ]}
            />
          )}
          {!compareMode ? (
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
          ) : null}
          <Button
            variant={compareMode ? "secondary" : "outline"}
            size="sm"
            aria-pressed={compareMode}
            onClick={() => { setExportError(false); setCompareMode((current) => !current); }}
          >
            <ArrowLeftRight className="size-4" aria-hidden="true" />
            {compareMode ? t(($) => $.wl_compare_exit) : t(($) => $.wl_compare_button)}
          </Button>
          <Button variant="outline" size="sm" disabled={!compareMode && codeStatus === "pending"} onClick={exportView}>
            <Download className="size-4" aria-hidden="true" />
            {t(($) => $.wl_export)}
          </Button>
        </div>
      </div>
      {exportError ? (
        <p role="alert" className="text-caption text-destructive">{t(($) => $.wl_export_failed)}</p>
      ) : null}

      {compareMode ? (
        <Fragment key="compare">
          {projectsLead}
          <WorkloadCompareView
            scope={scope}
            today={today}
            initialPreset={defaultComparePreset(range)}
            unknownLabel={t(($) => $.wl_unknown)}
          />
        </Fragment>
      ) : (
      <Fragment key="overview">
      <WorkloadPlot
        key="plot"
        rows={rows} summary={summary} codeStatus={codeStatus} codeCoverage={codeCoverage} selected={selected}
        codeProjectScoped={projectId !== null}
        onSelect={setSelectedId} onDetails={focusRow}
        projects={projectsSection}
      />

      <div className="grid gap-4 @4xl/workload:grid-cols-3">
        <div className="grid min-w-0 @4xl/workload:col-span-2">
          <WorkloadTrendPanel total={snapshot.daily} projects={snapshot.projectTrends} granularity={snapshot.granularity} />
        </div>
        <WorkloadOutputPanel daily={snapshot.daily} granularity={snapshot.granularity} />
      </div>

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
        <CardContent className={cn("overflow-auto", BOARD_TABLE_BODY_MAX_CLASS)} data-export-full-height>
          <table className="w-full min-w-184 border-collapse text-body">
            <thead>
              <tr>
                {headers.map((header) => (
                  <th
                    key={header.label}
                    scope="col"
                    aria-sort={sort.key === header.key ? (sort.direction === "desc" ? "descending" : "ascending") : undefined}
                    className={cn(
                      // A collapsed row border would scroll away from a sticky
                      // cell, so the header draws its line as a shadow.
                      "sticky top-0 bg-surface px-2 py-2 text-caption font-medium text-muted-foreground shadow-[inset_0_-1px_0_var(--border)]",
                      header.key === null ? "left-0 z-20" : "z-10",
                      header.numeric ? "text-right" : "text-left",
                    )}
                  >
                    {header.key ? (
                      <MetricDefinition
                        metric={header.key}
                        render={
                          <button
                            type="button"
                            onClick={() => toggleSort(header.key as WorkloadMetricKey)}
                            className={cn(
                              "inline-flex items-center gap-1 hover:text-foreground",
                              sort.key === header.key && "text-foreground",
                            )}
                          />
                        }
                      >
                        {header.label}
                        {sort.key === header.key ? <span aria-hidden="true">{sort.direction === "desc" ? "↓" : "↑"}</span> : null}
                      </MetricDefinition>
                    ) : (
                      <MetricDefinition metric="member" render={<span tabIndex={0} />}>
                        {header.label}
                      </MetricDefinition>
                    )}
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
              ) : sorted.map((row) => {
                const open = expandedMember === row.member_id;
                const rank = rankOf.get(row.member_id);
                return (
                <Fragment key={row.member_id}>
                <tr
                  ref={row === selected ? pinnedRef : undefined}
                  tabIndex={row === selected ? -1 : undefined}
                  className={cn("border-b border-border/50", !row.active && "text-muted-foreground", row === selected && "bg-brand/10", open && "bg-surface-hover/40")}
                >
                  {/* Other cells scroll under this one: it stays opaque and
                      lays the row's tint over its own background. */}
                  <td
                    className={cn(
                      "sticky left-0 z-1 bg-surface px-2 py-2",
                      row === selected && "bg-linear-to-r from-brand/10 to-brand/10",
                      open && "bg-linear-to-r from-surface-hover/40 to-surface-hover/40",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={t(($) => $.wl_member_expand, { name: row.name })}
                        onClick={() => {
                          setExpandedMember(open ? null : row.member_id);
                          setSelectedId(open ? null : row.member_id);
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-input text-left focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <ChevronRight
                          aria-hidden="true"
                          className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")}
                        />
                        {row === selected && <Pin className="size-3.5 shrink-0 text-brand" />}
                        {rank ? (
                          <span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-caption font-medium tabular-nums text-brand", row === selected ? "bg-surface" : "bg-brand/10")} title={t(($) => $.wl_contribution_title)}>
                            #{rank}
                          </span>
                        ) : null}
                        <span className="min-w-0">
                          <span className="block truncate text-label font-medium">{row.name}</span>
                          <span className="block truncate text-caption text-muted-foreground tabular-nums">
                            {t(($) => $.wl_contribution_score, { score: row.priorityScoreCompleted, total: row.priorityScore })}
                          </span>
                        </span>
                      </button>
                    </div>
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.issues_created}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.issues_completed ?? "—"}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.issues_done}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.priorityScore || "—"}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.priorityScoreCompleted || "—"}</td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    <span className="inline-flex items-center gap-2">
                      <span className="hidden w-16 sm:block">
                        <Meter value={row.completion ?? 0} max={100} color="var(--chart-2)" />
                      </span>
                      {row.completion === null ? "—" : `${row.completion}%`}
                    </span>
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.comments}</td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {row.runs}
                    {row.runs > 0 ? (
                      <span className="ml-1 text-caption text-muted-foreground">
                        {row.success === null ? t(($) => $.wl_no_result) : t(($) => $.wl_success_short, { pct: row.success })}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{formatTokenCount(row.tokens)}</td>
                  <td
                    className="px-2 py-2 text-right tabular-nums"
                    title={t(($) => $[costCoverageKey(row.costCoverage)])}
                  >
                    {referenceCost(row)}
                  </td>
                  {codeVisible ? (
                    <>
                      <td className="px-2 py-2 text-right tabular-nums">{(row.commits ?? 0) || "—"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{(row.code_merges ?? 0) || "—"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {row.codeLines > 0 ? (
                          <span>
                            <span className="text-brand">+{row.code_additions ?? 0}</span>{" "}
                            <span className="text-muted-foreground">−{row.code_deletions ?? 0}</span>
                          </span>
                        ) : "—"}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">{row.codeRepos || "—"}</td>
                    </>
                  ) : null}
                </tr>
                {open ? (
                  <tr className="border-b border-border/50 bg-surface-hover/30">
                    <td colSpan={headers.length} className="px-4 py-3">
                      <MemberDetail row={row} codeVisible={codeVisible} />
                    </td>
                  </tr>
                ) : null}
                </Fragment>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>
      <p className="text-caption text-muted-foreground">{t(($) => $.wl_priority_note)}</p>
      <p className="text-caption text-muted-foreground">{t(($) => $.wl_report_footer)}</p>
      </Fragment>
      )}
    </div>
  );
}


/**
 * One member expanded in the roster: the detailed statistics behind their row
 * and the tasks the server sent for them. Contribution ranking and task value
 * used to live in two separate cards; they are folded into this detail and the
 * member's name cell, so the numbers stay next to the person they describe.
 */
function MemberDetail({ row, codeVisible }: { row: WorkloadRow; codeVisible: boolean }) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const stats: Array<[string, string]> = [
    [t(($) => $.wl_created), String(row.issues_created ?? 0)],
    [t(($) => $.wl_completed), row.issues_completed === undefined ? "—" : String(row.issues_completed)],
    [t(($) => $.wl_done), String(row.issues_done ?? 0)],
    [t(($) => $.wl_completion), row.completion === null ? "—" : `${row.completion}%`],
    [t(($) => $.wl_comments), String(row.comments ?? 0)],
    [t(($) => $.wl_runs), String(row.runs ?? 0)],
    [t(($) => $.wl_success), row.success === null ? "—" : `${row.success}%`],
    [t(($) => $.wl_tokens), formatTokenCount(row.tokens ?? 0)],
    [t(($) => $.wl_reference_cost), referenceCost(row)],
    [t(($) => $.wl_cost), reportedCost(row)],
    [t(($) => $.wl_priority_score), String(row.priorityScore)],
    [t(($) => $.wl_priority_score_done), String(row.priorityScoreDone)],
    [t(($) => $.wl_priority_score_completed), String(row.priorityScoreCompleted)],
    ...(codeVisible
      ? ([
          [t(($) => $.wl_commits), String(row.commits ?? 0)],
          [t(($) => $.wl_code_merges), String(row.code_merges ?? 0)],
          [t(($) => $.wl_code), `+${row.code_additions ?? 0} −${row.code_deletions ?? 0}`],
          [t(($) => $.wl_code_repos), String(row.codeRepos)],
        ] as Array<[string, string]>)
      : []),
  ];
  const tasks = row.recent_issues ?? [];
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-caption @md:grid-cols-4 @3xl:grid-cols-6">
        {stats.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <div>
        <h4 className="mb-1.5 text-caption font-medium text-muted-foreground">
          {t(($) => $.wl_member_tasks_title, { count: tasks.length })}
        </h4>
        {tasks.length === 0 ? (
          <p className="text-caption text-muted-foreground">{t(($) => $.wl_member_tasks_empty)}</p>
        ) : (
          <ul className="divide-y divide-border/50 rounded-lg border border-border/60 bg-card">
            {tasks.map((issue) => (
              <li key={issue.id} className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-caption">
                <span className="shrink-0 font-mono text-muted-foreground tabular-nums">{issue.identifier}</span>
                <AppLink
                  href={paths.issueDetail(issueRouteRef({ id: issue.id, identifier: issue.identifier }))}
                  className="min-w-0 flex-1 truncate hover:underline"
                  title={issue.title}
                >
                  {issue.title}
                </AppLink>
                <span className="shrink-0 text-muted-foreground">
                  {issue.status_category === "done"
                    ? t(($) => $.wl_status_done)
                    : issue.status_category === "closed"
                      ? t(($) => $.wl_status_closed)
                      : t(($) => $.wl_status_active)}
                </span>
                <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5">
                  {t(($) => $[priorityLabelKey(issue.priority ?? "")])}
                </span>
                <span className="w-8 shrink-0 text-right font-medium tabular-nums" title={t(($) => $.wl_task_value_title)}>
                  {issue.priority_weight}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
