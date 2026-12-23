"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { Building2, RefreshCw } from "@multica/ui/icons";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Button } from "@multica/ui/components/ui/button";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@multica/ui/components/ui/chart";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { ApiError } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { paths } from "@multica/core/paths";
import {
  COMPANY_USAGE_PERIODS,
  companyAccessOptions,
  companyMemberActivityOptions,
  type CompanyMemberActivity,
  type CompanyUsageMeasure,
  type CompanyUsagePeriod,
  type CompanyUsageWorkspace,
} from "@multica/core/company-usage";
import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../i18n";
import { CollectionPageState } from "../layout/collection-page";
import { PAGE_GUTTER, PageHeader } from "../layout/page-header";
import { AppLink } from "../navigation";
import { formatActivityChartDay } from "../resources/activity-time";
import { KpiCard } from "../runtimes/components/shared";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import { Segmented } from "../dashboard/components/dashboard-shared";
import { companyRoleKey, companyWorkspaceIsOpenable } from "./company-usage-model";
import { useCompanyUsageT } from "./i18n";

// The four cards the page leads with. Comments stay in the detail table, as
// on the workspace member activity tab.
const KPI_MEASURES = ["active_members", "chats_started", "messages_sent", "issues_created"] as const;

/**
 * Company usage (VTX-310): how much every workspace in the instance is used,
 * folded into one page for the company admins of the admin workspace. Same
 * definitions as the workspace Member activity tab; counts only, and a
 * measure the server could not read is named as unavailable, never zero.
 */
export function CompanyUsagePage() {
  const { t } = useCompanyUsageT();
  const wsId = useWorkspaceId() ?? "";
  const timezone = useViewingTimezone();
  const [days, setDays] = useState<CompanyUsagePeriod>(30);
  const access = useQuery(companyAccessOptions(wsId));
  const allowed = access.data?.available === true;
  const query = useQuery({
    ...companyMemberActivityOptions(wsId, days, timezone),
    enabled: !!wsId && allowed,
  });

  const header = (
    <PageHeader>
      <h1 className="flex min-w-0 items-center gap-2 text-body font-medium">
        <Building2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{t(($) => $.title)}</span>
      </h1>
    </PageHeader>
  );

  let body: ReactNode;
  if (access.isPending) {
    body = <Skeleton className="h-56 rounded-lg" />;
  } else if (!allowed) {
    body = (
      <CollectionPageState
        icon={Building2}
        title={t(($) => $.forbidden_title)}
        description={t(($) => $.forbidden_description)}
      />
    );
  } else if (query.isPending) {
    body = (
      <>
        <Skeleton className="h-56 rounded-lg" />
        <Skeleton className="h-56 rounded-lg" />
        <Skeleton className="h-48 rounded-lg" />
      </>
    );
  } else if (query.isError && !(query.error instanceof ApiError && query.error.status === 403)) {
    body = (
      <CollectionPageState
        role="alert"
        icon={Building2}
        title={t(($) => $.error_title)}
        actions={
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t(($) => $.retry)}
          </Button>
        }
      />
    );
  } else if (query.isError || !query.data) {
    body = (
      <CollectionPageState
        icon={Building2}
        title={t(($) => $.forbidden_title)}
        description={t(($) => $.forbidden_description)}
      />
    );
  } else if (query.data.workspaces.length === 0) {
    body = (
      <CollectionPageState
        icon={Building2}
        title={t(($) => $.empty_title)}
        description={t(($) => $.empty_description)}
      />
    );
  } else {
    body = <CompanyUsageReport data={query.data} timezone={timezone} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      <div className={cn("flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6", PAGE_GUTTER)}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="text-body">{t(($) => $.note)}</p>
            {query.data ? (
              <p className="text-caption text-muted-foreground">
                {t(($) => $.scope, { count: query.data.totals.workspaces })}
              </p>
            ) : null}
          </div>
          {allowed ? (
            <div className="flex shrink-0 items-center gap-1">
              <Segmented
                label={t(($) => $.period_label)}
                value={days}
                onChange={setDays}
                options={COMPANY_USAGE_PERIODS.map((value) => ({
                  value,
                  label: t(($) => $.period, { days: value }),
                }))}
              />
              <IconButton
                label={t(($) => $.refresh)}
                tooltipSide="bottom"
                className="text-muted-foreground"
                onClick={() => void query.refetch()}
                disabled={query.isFetching}
              >
                <RefreshCw className={query.isFetching ? "animate-spin motion-reduce:animate-none" : undefined} />
              </IconButton>
            </div>
          ) : null}
        </div>
        {body}
      </div>
    </div>
  );
}

function Unavailable() {
  const { t } = useCompanyUsageT();
  return <span className="text-body font-normal text-muted-foreground">{t(($) => $.unavailable)}</span>;
}

function CompanyUsageReport({ data, timezone }: { data: CompanyMemberActivity; timezone: string }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const { totals } = data;
  const partial = KPI_MEASURES.some((key) => totals[key] === null) ||
    data.workspaces.some((row) => row.active_members === null);
  return (
    <>
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2 lg:grid-cols-4">
        {KPI_MEASURES.map((key) => (
          <div key={key} data-measure={key} className="bg-card">
            <KpiCard
              label={t(($) => $.measures[key].name)}
              value={totals[key] === null ? <Unavailable /> : totals[key].toLocaleString(locale)}
              hint={
                key === "active_members"
                  ? `${t(($) => $.of_members, { count: totals.members })} · ${t(($) => $.measures[key].definition)}`
                  : t(($) => $.measures[key].definition)
              }
            />
          </div>
        ))}
      </div>
      <Panel
        title={t(($) => $.trend.title)}
        description={t(($) => $.trend.definition, { timezone })}
      >
        <div className="p-4">
          {data.daily.some((day) => day.active_members === null) ? (
            <div className="flex h-40 items-center justify-center">
              <Unavailable />
            </div>
          ) : (
            <CompanyTrendChart daily={data.daily} />
          )}
        </div>
      </Panel>
      <Panel
        title={t(($) => $.table.title)}
        description={t(($) => $.table.open_hint)}
      >
        <CompanyWorkspaceTable rows={data.workspaces} adminWorkspaceID={data.admin_workspace.id} />
        {partial ? (
          <p className="border-t px-4 py-3 text-caption text-muted-foreground">{t(($) => $.partial_note)}</p>
        ) : null}
      </Panel>
    </>
  );
}

function Panel({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="space-y-1 border-b px-4 py-3">
        <h2 className="text-body font-medium">{title}</h2>
        {description ? <p className="text-caption text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

function CompanyTrendChart({ daily }: { daily: CompanyMemberActivity["daily"] }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const config = {
    active_members: { label: t(($) => $.trend.active_members), color: "var(--chart-2)" },
    chats_started: { label: t(($) => $.trend.chats_started), color: "var(--chart-1)" },
  } satisfies ChartConfig;
  const data = useMemo(
    () => daily.map((day) => ({ ...day, label: formatActivityChartDay(day.date, locale) })),
    [daily, locale],
  );
  return (
    <ChartContainer config={config} className="aspect-[4/1] min-h-40 w-full">
      <ComposedChart data={data} margin={{ left: 0, right: 0, top: 4, bottom: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
        <YAxis tickLine={false} axisLine={false} tickMargin={8} allowDecimals={false} width="auto" />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="active_members" fill="var(--color-active_members)" radius={[3, 3, 0, 0]} />
        <Line
          type="monotone"
          dataKey="chats_started"
          stroke="var(--color-chats_started)"
          strokeWidth={2}
          dot={false}
        />
      </ComposedChart>
    </ChartContainer>
  );
}

const TABLE_MEASURES: readonly CompanyUsageMeasure[] = [
  "chats_started",
  "messages_sent",
  "issues_created",
  "comments",
];

function CompanyWorkspaceTable({
  rows,
  adminWorkspaceID,
}: {
  rows: readonly CompanyUsageWorkspace[];
  adminWorkspaceID: string;
}) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-192 border-collapse text-body">
        <thead>
          <tr className="border-b text-caption text-muted-foreground">
            <th scope="col" className="px-4 py-2 text-left font-medium">{t(($) => $.table.workspace)}</th>
            <th scope="col" className="px-4 py-2 text-right font-medium">{t(($) => $.table.members)}</th>
            <th scope="col" className="px-4 py-2 text-right font-medium">{t(($) => $.table.active_members)}</th>
            {TABLE_MEASURES.map((key) => (
              <th key={key} scope="col" className="px-4 py-2 text-right font-medium">
                {t(($) => $.measures[key].name)}
              </th>
            ))}
            <th scope="col" className="px-4 py-2 text-left font-medium">{t(($) => $.table.last_active)}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <CompanyWorkspaceRow
              key={row.id}
              row={row}
              locale={locale}
              isAdminWorkspace={row.id === adminWorkspaceID}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CompanyWorkspaceRow({
  row,
  locale,
  isAdminWorkspace,
}: {
  row: CompanyUsageWorkspace;
  locale: string;
  isAdminWorkspace: boolean;
}) {
  const { t } = useCompanyUsageT();
  const roleKey = companyRoleKey(row.viewer_role);
  const name = (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-caption font-semibold">
        {(row.name || row.slug).slice(0, 1).toUpperCase()}
      </span>
      <span className="truncate" title={row.name}>{row.name || row.slug}</span>
      {isAdminWorkspace ? (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">
          {t(($) => $.table.admin_tag)}
        </span>
      ) : roleKey ? (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">
          {t(($) => $.table.roles[roleKey])}
        </span>
      ) : null}
    </span>
  );
  const count = (value: number | null) =>
    value === null ? <Unavailable /> : value.toLocaleString(locale);
  return (
    <tr data-workspace={row.slug} className="border-b last:border-b-0">
      <td className="px-4 py-2">
        {companyWorkspaceIsOpenable(row) ? (
          <AppLink href={paths.workspace(row.slug).usage()} className="text-foreground hover:underline">
            {name}
          </AppLink>
        ) : (
          name
        )}
      </td>
      <td className="px-4 py-2 text-right tabular-nums">{row.members.toLocaleString(locale)}</td>
      <td className="px-4 py-2 text-right tabular-nums">{count(row.active_members)}</td>
      {TABLE_MEASURES.map((key) => (
        <td key={key} className="px-4 py-2 text-right tabular-nums">{count(row[key])}</td>
      ))}
      <td className="px-4 py-2 text-muted-foreground">
        {row.last_active_on ?? t(($) => $.table.none)}
      </td>
    </tr>
  );
}
