"use client";

import { useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { deliveryRisksOptions, deliveryRowsOptions } from "@multica/core/delivery";
import { useActorName } from "@multica/core/workspace/hooks";
import type { DashboardWorkloadPerson } from "@multica/core/types";
import { Download, FileText } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { useLocale, useT } from "../../../i18n";
import { dashboardWorkloadRangeOptions, type WorkloadScope } from "./queries";
import { OverviewSelect } from "../../../common/overview-select";
import { useCutoff, useWorkloadDetails } from "./workload-details";
import {
  bucketDaily,
  trendChangePoints,
  workloadSnapshot,
  summarizeWorkload,
  reportRange,
  reportWeek,
  type ReportDates,
  type TrendBucket,
} from "./workload-model";
import {
  buildWeeklyReportHtml,
  type WeeklyReportDelivery,
  type WeeklyReportLabels,
  type WeeklyReportTrend,
} from "./weekly-report";
import { ruleRisk, toneOf } from "../delivery-model";

interface ReportProps {
  scope: WorkloadScope;
  workspaceName: string;
  projectName?: string;
  members: readonly DashboardWorkloadPerson[];
  today: string;
}

export function WeeklyReportDialog(props: ReportProps) {
  const { t } = useT("overview");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <FileText className="size-4" aria-hidden="true" />
        {t(($) => $.wl_report)}
      </Button>
      {open && <ReportBody {...props} close={() => setOpen(false)} />}
    </Dialog>
  );
}

function saveReport(html: string, name: string, dates: ReportDates) {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  try {
    anchor.href = url;
    const safe = name.replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 60);
    anchor.download = `weekly-report-${safe}-${dates.fromDate}-${dates.toDate}.html`;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}

function ReportBody({
  scope,
  workspaceName,
  projectName,
  today,
  members,
  close,
}: ReportProps & { close: () => void }) {
  const { t } = useT("overview");
  const locale = useLocale();
  const [selection, setSelection] = useState<"current" | "previous" | ReportDates>("current");
  const dates = typeof selection === "string" ? reportWeek(today, selection === "previous") : selection;
  const { fromDate, toDate } = dates;
  const [personId, setPersonId] = useState("");
  const scopeLabelId = useId();
  const [downloadError, setDownloadError] = useState(false);
  const range = useMemo(
    () => reportRange(fromDate, toDate, scope.timeZone, today),
    [fromDate, toDate, scope.timeZone, today],
  );
  const report = useQuery(dashboardWorkloadRangeOptions(scope, range?.from ?? "", range?.to ?? ""));
  const deliveryQuery = useQuery(deliveryRowsOptions(scope.wsId));
  const risksQuery = useQuery(deliveryRisksOptions(scope.wsId, today, scope.timeZone));
  const { getActorName } = useActorName();
  const options = useMemo(
    () => members.filter((row) => row.user_id).sort((a, b) => a.name.localeCompare(b.name)),
    [members],
  );
  const snapshot = useMemo(
    () =>
      report.data
        ? workloadSnapshot(
            report.data,
            personId,
            t(($) => $.wl_unknown),
          )
        : { rows: [], summary: summarizeWorkload([]) },
    [report.data, personId, t],
  );
  const details = useWorkloadDetails(snapshot);
  const deliveryInput = useMemo<WeeklyReportDelivery | undefined>(() => {
    if (!deliveryQuery.data) return undefined;
    const actor = (type: string | null, id: string | null) =>
      type && id ? getActorName(type, id) : "—";
    const priorityLabel = (priority: string) =>
      priority === "urgent" || priority === "high" || priority === "medium" || priority === "low"
        ? t(($) => $[`wl_priority_${priority}`])
        : t(($) => $.wl_priority_none);
    const ctx = { today };
    const projects = deliveryQuery.data.items.map((row) => {
      const { project, health, delivery } = row;
      const reasons = ruleRisk(row, ctx);
      const tone = toneOf(row);
      const riskParts: string[] = [];
      if (tone === "done") riskParts.push(t(($) => $.wl_report_done));
      if (reasons.includes("overdue")) riskParts.push(t(($) => $.wl_report_overdue));
      if (health.blocked_issues > 0) riskParts.push(t(($) => $.wl_report_blocked, { count: health.blocked_issues }));
      if (health.failed_issues > 0) riskParts.push(t(($) => $.wl_report_failed_n, { count: health.failed_issues }));
      if (!project.progress?.scope) riskParts.push(t(($) => $.wl_report_unplanned));
      const progress = project.progress?.scope
        ? `${project.progress.completed}/${project.progress.scope} (${project.progress.percent}%)`
        : "—";
      return {
        title: project.title,
        owner: actor(project.lead_type, project.lead_id),
        dueDate: project.due_date ?? "—",
        progress,
        risk: riskParts.join(" · ") || delivery?.category_id || "—",
      };
    });
    const risks = (risksQuery.data?.items ?? []).map((item) => ({
      identifier: item.identifier,
      title: item.title,
      project: item.project_title || "—",
      owner: actor(item.assignee_type, item.assignee_id),
      dueDate: item.due_date ?? "—",
      kind: item.kinds
        .map((kind) =>
          kind === "blocked"
            ? t(($) => $.wl_trend_blocked)
            : kind === "overdue"
              ? t(($) => $.wl_report_overdue)
              : t(($) => $.wl_report_due_soon),
        )
        .join(" · "),
      priority: priorityLabel(item.priority),
    }));
    return {
      projects,
      risks,
      blocked: risksQuery.data?.items.filter((item) => item.kinds.includes("blocked")).length ?? 0,
      overdue: risksQuery.data?.items.filter((item) => item.kinds.includes("overdue")).length ?? 0,
      dueSoon: risksQuery.data?.items.filter((item) => item.kinds.includes("due_soon")).length ?? 0,
    };
  }, [deliveryQuery.data, risksQuery.data, today, t, getActorName]);
  const trendInput = useMemo<WeeklyReportTrend | undefined>(() => {
    const daily = report.data?.daily ?? [];
    if (daily.length === 0) return undefined;
    const buckets = bucketDaily(daily, "week");
    const metricLabel = (metric: string) =>
      metric === "created"
        ? t(($) => $.wl_trend_metric_created)
        : metric === "completed"
          ? t(($) => $.wl_trend_metric_completed)
          : metric === "scoreCompleted"
            ? t(($) => $.wl_trend_metric_scoreCompleted)
            : t(($) => $.wl_trend_metric_remaining);
    const changePoints = trendChangePoints(buckets).map((point) => {
      const label = `${point.bucket}`;
      if (point.kind === "status") {
        return `${label} · ${
          point.metric === "reopened"
            ? t(($) => $.wl_report_status_reopened, { count: point.current })
            : t(($) => $.wl_report_status_blocked, { count: point.current })
        }`;
      }
      return `${label} · ${
        point.kind === "up"
          ? t(($) => $.wl_report_change_up, { metric: metricLabel(point.metric), delta: point.delta })
          : t(($) => $.wl_report_change_down, { metric: metricLabel(point.metric), delta: Math.abs(point.delta) })
      }`;
    });
    return {
      rows: buckets.map((bucket: TrendBucket) => ({
        label: `${bucket.from.slice(5)}~${bucket.to.slice(5)}`,
        created: bucket.created,
        completed: bucket.completed,
        reopened: bucket.reopened,
        blocked: bucket.blocked,
        remaining: bucket.remaining,
        scoreCompleted: bucket.scoreCompleted,
      })),
      changePoints,
    };
  }, [report.data, t]);
  const cutoff = useCutoff(report.data?.to, scope.timeZone);
  const missing = !!personId && !!report.data && snapshot.rows.length !== 1;
  const canExport = !!range && report.isSuccess && !report.isFetching && !missing;
  const scopeName = [workspaceName, projectName, personId ? snapshot.rows[0]?.name : ""]
    .filter(Boolean)
    .join(" · ");

  const labels = useMemo(
    (): WeeklyReportLabels => ({
      title: t(($) => $.wl_report_title),
      subtitle: t(($) => $.wl_report_subtitle),
      generated: t(($) => $.wl_report_generated),
      range: t(($) => $.usage_range),
      outputByPerson: t(($) => $.wl_output_title),
      tokenShare: t(($) => $.wl_tokens_title),
      detail: t(($) => $.wl_table_title),
      highlights: t(($) => $.wl_report_highlights),
      noActivity: t(($) => $.wl_empty),
      footer: t(($) => $.wl_report_footer),
      member: t(($) => $.wl_member),
      created: t(($) => $.wl_created),
      done: t(($) => $.wl_done),
      completion: t(($) => $.wl_completion),
      comments: t(($) => $.wl_comments),
      runs: t(($) => $.wl_runs),
      successRate: t(($) => $.wl_success),
      noResult: t(($) => $.wl_no_result),
      tokens: t(($) => $.wl_tokens),
      code: t(($) => $.wl_code),
      cost: t(($) => $.wl_cost),
      kpiMembers: t(($) => $.wl_people),
      kpiCreated: t(($) => $.wl_created),
      kpiDone: t(($) => $.wl_completed),
      statusTitle: t(($) => $.wl_status_title),
      kpiRuns: t(($) => $.wl_runs),
      kpiTokens: t(($) => $.wl_tokens),
      kpiLines: t(($) => $.wl_lines),
      statusDone: t(($) => $.wl_status_done),
      statusActive: t(($) => $.wl_status_active),
      statusClosed: t(($) => $.wl_status_closed),
      other: t(($) => $.wl_others),
      deliveryTitle: t(($) => $.wl_report_delivery_title),
      riskTitle: t(($) => $.wl_report_risk_title),
      trendTitle: t(($) => $.wl_report_trend_title),
      noProjects: t(($) => $.wl_report_no_projects),
      noRisks: t(($) => $.wl_report_no_risks),
      noChanges: t(($) => $.wl_report_no_changes),
      project: t(($) => $.wl_report_project),
      owner: t(($) => $.wl_report_owner),
      dueDate: t(($) => $.wl_report_due),
      progress: t(($) => $.wl_report_progress),
      risk: t(($) => $.wl_report_risk),
      blocked: t(($) => $.wl_report_blocked),
      overdue: t(($) => $.wl_report_overdue),
      dueSoon: t(($) => $.wl_report_due_soon),
      failed: t(($) => $.wl_report_failed_n),
      unplanned: t(($) => $.wl_report_unplanned),
      finished: t(($) => $.wl_report_done),
      task: t(($) => $.wl_report_task),
      kind: t(($) => $.wl_report_kind),
      priority: t(($) => $.wl_report_priority),
      priorityScore: t(($) => $.wl_report_priority_score),
      trendCreated: t(($) => $.wl_trend_created),
      trendCompleted: t(($) => $.wl_trend_completed),
      trendReopened: t(($) => $.wl_trend_reopened),
      trendBlocked: t(($) => $.wl_trend_blocked),
      trendRemaining: t(($) => $.wl_trend_remaining),
    }),
    [t],
  );

  const generate = () => {
    if (!canExport || !report.data) return;
    setDownloadError(false);
    try {
      const html = buildWeeklyReportHtml({
        workspaceName: scopeName,
        rangeLabel: `${fromDate} — ${toDate}`,
        cutoff,
        timeZone: scope.timeZone,
        lang: locale,
        generatedAt: new Date(report.data.generated_at ?? report.dataUpdatedAt),
        rows: snapshot.rows,
        summary: snapshot.summary,
        details,
        labels,
        delivery: deliveryInput,
        trend: trendInput,
      });
      saveReport(html, scopeName, dates);
      close();
    } catch {
      setDownloadError(true);
    }
  };

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
          {t(($) => $.wl_report_title)}
        </DialogTitle>
        <DialogDescription>{t(($) => $.wl_report_hint)}</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t(($) => $.usage_range)}>
          {(["current", "previous"] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              variant={selection === value ? "secondary" : "ghost"}
              aria-pressed={selection === value}
              onClick={() => setSelection(value)}
            >
              {value === "previous" ? t(($) => $.wl_last_week) : t(($) => $.wl_this_week)}
            </Button>
          ))}
          <span className="ml-auto max-w-full truncate text-caption text-muted-foreground">
            {scope.timeZone}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="min-w-0 space-y-1.5">
            <span className="text-label font-medium">{t(($) => $.wl_report_from)}</span>
            <Input
              type="date"
              value={fromDate}
              max={toDate || today}
              onChange={(event) => setSelection({ ...dates, fromDate: event.target.value })}
            />
          </label>
          <label className="min-w-0 space-y-1.5">
            <span className="text-label font-medium">{t(($) => $.wl_report_to)}</span>
            <Input
              type="date"
              value={toDate}
              min={fromDate}
              max={today}
              onChange={(event) => setSelection({ ...dates, toDate: event.target.value })}
            />
          </label>
        </div>
        <div className="space-y-1.5">
          <span id={scopeLabelId} className="block text-label font-medium">
            {t(($) => $.wl_report_scope)} · {projectName ?? t(($) => $.wl_all_projects)}
          </span>
          <OverviewSelect
            aria-labelledby={scopeLabelId}
            size="default"
            className="h-9 w-full"
            value={personId}
            onChange={setPersonId}
            options={[
              { value: "", label: t(($) => $.wl_report_all) },
              ...options.map((row) => ({ value: row.user_id, label: row.name })),
            ]}
          />
        </div>
        <div aria-live="polite" className="space-y-1.5 rounded-lg bg-muted/50 p-3 text-body">
          {!range ? (
            <p role="alert" className="text-destructive">
              {t(($) => $.wl_report_invalid_range)}
            </p>
          ) : report.isFetching || report.isPending ? (
            <p>{t(($) => $.wl_report_generating)}</p>
          ) : report.isError || missing ? (
            <div role="alert">
              <p>{t(($) => $.wl_report_failed)}</p>
              <Button size="sm" variant="outline" onClick={() => void report.refetch()}>
                {t(($) => $.retry)}
              </Button>
            </div>
          ) : (
            <>
              <h3 className="font-medium">
                {t(($) => $.wl_report_highlights)} · {t(($) => $.wl_cost)} {details.amount}
              </h3>
              {snapshot.rows.some((row) => row.active) ? (
                details.highlights.map((line) => (
                  <p key={line} className="text-label">
                    {line}
                  </p>
                ))
              ) : (
                <p className="text-label">{t(($) => $.wl_empty)}</p>
              )}
              <p className="text-caption text-muted-foreground">{cutoff}</p>
            </>
          )}
        </div>
        {downloadError && (
          <p role="alert" className="text-caption text-destructive">
            {t(($) => $.wl_report_failed)}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button variant="ghost" size="sm" onClick={close}>
          {t(($) => $.wl_report_cancel)}
        </Button>
        <Button size="sm" onClick={generate} disabled={!canExport}>
          <Download className="size-4" aria-hidden="true" />
          {t(($) => $.wl_report_generate)}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
