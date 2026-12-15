"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
import { useLocale, useT } from "@multica/views/i18n";
import { dashboardWorkloadRangeOptions, type WorkloadScope } from "../queries";
import { useCutoff, useWorkloadDetails } from "./workload-details";
import {
  workloadSnapshot,
  summarizeWorkload,
  reportRange,
  reportWeek,
  type ReportDates,
} from "./workload-model";
import { buildWeeklyReportHtml, type WeeklyReportLabels } from "./weekly-report";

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
  const [downloadError, setDownloadError] = useState(false);
  const range = useMemo(
    () => reportRange(fromDate, toDate, scope.timeZone, today),
    [fromDate, toDate, scope.timeZone, today],
  );
  const report = useQuery(dashboardWorkloadRangeOptions(scope, range?.from ?? "", range?.to ?? ""));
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
        <label className="block space-y-1.5">
          <span className="text-label font-medium">
            {t(($) => $.wl_report_scope)} · {projectName ?? t(($) => $.wl_all_projects)}
          </span>
          <select
            value={personId}
            onChange={(event) => setPersonId(event.target.value)}
            className="h-9 w-full rounded-md border border-input bg-surface px-2.5 text-body outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          >
            <option value="">{t(($) => $.wl_report_all)}</option>
            {options.map((row) => (
              <option key={row.user_id} value={row.user_id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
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
