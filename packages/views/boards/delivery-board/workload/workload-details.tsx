"use client";

import { useState } from "react";
import type { DashboardWorkloadCost } from "@multica/core/types";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { SegmentedToggle } from "../../../common/segmented-toggle";
import { useLocale, useT } from "../../../i18n";
import {
  referenceCost,
  reportedCost,
  workloadCompletedHint,
  type WorkloadCostCoverage,
  type WorkloadCostEstimate,
  type WorkloadProjectCost,
  type WorkloadRow,
  type WorkloadSummary,
} from "./workload-model";

export interface CostRow {
  id: string;
  name: string;
  values: string[];
}

export interface WorkloadDetails {
  title: string;
  project: string;
  member: string;
  amount: string;
  /** How the headline reference cost is made up (estimated / partial / …). */
  amountNote: string;
  headers: string[];
  hint: string;
  projectCosts: CostRow[];
  memberCosts: CostRow[];
  highlights: string[];
  observations: string[];
}

type CoverageKey = "wl_cost" | "usage_estimated" | "usage_incomplete" | "usage_no_price";

function coverageKey(coverage: WorkloadCostCoverage): CoverageKey {
  switch (coverage) {
    case "reported": return "wl_cost";
    case "estimated": return "usage_estimated";
    case "partial": return "usage_incomplete";
    default: return "usage_no_price";
  }
}

function costValues(cost: DashboardWorkloadCost & WorkloadCostEstimate) {
  const known = cost.pricedRecords ?? cost.priced_records;
  const missing = cost.unpricedRecords ?? cost.unpriced_records;
  return [
    referenceCost(cost),
    reportedCost(cost),
    cost.tokens.toLocaleString("en-US"),
    known === undefined || missing === undefined ? "—" : `${known} / ${known + missing}`,
    (cost.unpricedTokens ?? cost.unpriced_tokens)?.toLocaleString("en-US") ?? "—",
    cost.failed_tokens?.toLocaleString("en-US") ?? "—",
    reportedCost(cost, true),
  ];
}

export function useWorkloadDetails({
  rows,
  summary,
  projects,
}: {
  rows: WorkloadRow[];
  summary: WorkloadSummary;
  projects?: WorkloadProjectCost[];
}): WorkloadDetails {
  const { t } = useT("overview");
  const highlights: string[] = [];
  if (summary.issues_completed !== undefined) {
    highlights.push(
      `${t(($) => $.wl_completed)} ${summary.issues_completed} · ${workloadCompletedHint(
        t(($) => $.wl_completed_cap),
        summary,
        (total) => t(($) => $.wl_carried, { total }),
      )}`,
    );
  }
  const observations: string[] = [];
  if (summary.review_returns !== undefined && summary.issues_reopened !== undefined) {
    observations.push(
      t(($) => $.wl_return_summary, { returns: summary.review_returns, reopened: summary.issues_reopened }),
    );
  }
  const unpricedRecords = summary.unpricedRecords ?? summary.unpriced_records;
  if (unpricedRecords !== undefined && summary.runs_unreported !== undefined) {
    observations.push(
      t(($) => $.wl_usage_gaps, { unpriced: unpricedRecords, missing: summary.runs_unreported }),
    );
  }
  highlights.push(...observations);
  if ((summary.review_returns ?? 0) > 0) highlights.push(t(($) => $.wl_review_hint));
  if (summary.runs_failed > 0 || (summary.failed_tokens ?? 0) > 0)
    highlights.push(t(($) => $.wl_failed_hint));
  if ((unpricedRecords ?? 0) + (summary.runs_unreported ?? 0) > 0)
    highlights.push(t(($) => $.wl_coverage_hint));

  return {
    title: t(($) => $.wl_cost_title),
    project: t(($) => $.wl_project_cost),
    member: t(($) => $.wl_member),
    amount: referenceCost(summary),
    amountNote: t(($) => $[coverageKey(summary.costCoverage)]),
    headers: [
      t(($) => $.wl_reference_cost),
      t(($) => $.wl_cost),
      t(($) => $.wl_tokens),
      t(($) => $.wl_price_coverage),
      t(($) => $.wl_unpriced_tokens),
      t(($) => $.wl_failed_tokens),
      t(($) => $.wl_failed_cost),
    ],
    projectCosts: (projects ?? []).map((p) => ({
      id: p.project_id ?? "",
      name: p.name || t(($) => $.usage_no_project),
      values: costValues(p),
    })),
    memberCosts: rows
      .filter(
        (row) =>
          row.tokens ||
          row.cost_usd_ticks ||
          row.pricedRecords ||
          row.unpricedRecords ||
          row.priced_records ||
          row.unpriced_records ||
          row.runs_unreported,
      )
      .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name))
      .map((row) => ({ id: row.member_id, name: row.name, values: costValues(row) })),
    hint: t(($) => $.wl_cost_hint),
    highlights,
    observations,
  };
}

export function useCutoff(to: string | undefined, timeZone: string) {
  const { t } = useT("overview");
  const locale = useLocale();
  if (!to || !Number.isFinite(Date.parse(to))) return "";
  const label = new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: "medium",
    timeStyle: "medium",
    hourCycle: "h23",
  }).format(Date.parse(to));
  return `${t(($) => $.wl_cutoff)} ${label} · ${timeZone}`;
}

/**
 * The server cache time of the code figures, formatted like the cutoff. The
 * value is the snapshot's whole-hour refresh time, never the page-open time.
 */
export function useCodeRefreshed(refreshedAt: string | null | undefined, timeZone: string) {
  const { t } = useT("overview");
  const locale = useLocale();
  if (!refreshedAt || !Number.isFinite(Date.parse(refreshedAt))) return "";
  const label = new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(Date.parse(refreshedAt));
  return t(($) => $.wl_code_refreshed, { time: label });
}

export function WorkloadCosts({
  details,
  onProject,
}: {
  details: WorkloadDetails;
  onProject: (id: string) => void;
}) {
  const { t } = useT("overview");
  const [byPerson, setByPerson] = useState(false);
  const rows = byPerson ? details.memberCosts : details.projectCosts;
  return (
    <Card className="min-w-0 gap-3 shadow-none">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {details.title}
          <span className="text-title tabular-nums">{details.amount}</span>
          <span className="text-caption text-muted-foreground">{details.amountNote}</span>
        </CardTitle>
        <SegmentedToggle
          size="board"
          aria-label={details.title}
          value={byPerson ? "member" : "project"}
          options={[
            ["project", details.project],
            ["member", details.member],
          ]}
          onChange={(next) => setByPerson(next === "member")}
        />
      </CardHeader>
      <CardContent className="@container/cost min-w-0 space-y-3">
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-caption text-muted-foreground">
          {details.observations.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
        {rows.length ? (
          <div className="max-h-96 overflow-auto @3xl/cost:max-h-72">
            <table className="block w-full text-body tabular-nums @3xl/cost:table @3xl/cost:text-right">
              <thead className="sr-only bg-surface text-caption text-muted-foreground @3xl/cost:not-sr-only @3xl/cost:sticky @3xl/cost:top-0">
                <tr>
                  <th scope="col" className="py-2 text-left font-medium">
                    {byPerson ? details.member : t(($) => $.usage_by_project)}
                  </th>
                  {details.headers.map((heading) => (
                    <th scope="col" key={heading} className="py-2 pl-3 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="block @3xl/cost:table-row-group">
                {rows.map((row) => (
                  <tr key={row.id} className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border/60 py-3 @xl/cost:grid-cols-3 @3xl/cost:table-row">
                    <th scope="row" className="col-span-full truncate text-left font-medium @3xl/cost:max-w-48 @3xl/cost:py-2" title={row.name}>
                      {!byPerson && row.id ? (
                        <button
                          type="button"
                          className="max-w-full truncate text-brand hover:underline"
                          onClick={() => onProject(row.id)}
                        >
                          {row.name}
                        </button>
                      ) : (
                        row.name
                      )}
                    </th>
                    {row.values.map((value, index) => (
                      <td key={details.headers[index]} className="block @3xl/cost:table-cell @3xl/cost:py-2 @3xl/cost:pl-3">
                        <span aria-hidden="true" className="block text-caption text-muted-foreground @3xl/cost:hidden">{details.headers[index]}</span>
                        <span>{value}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-body text-muted-foreground">{t(($) => $.usage_no_data)}</p>
        )}
        <p className="text-caption text-muted-foreground">{details.hint}</p>
      </CardContent>
    </Card>
  );
}
