"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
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
  type CompanyUsageModel,
  type CompanyUsagePeriod,
  type CompanyUsageWorkspace,
} from "@multica/core/company-usage";
import { useCustomPricingStore } from "@multica/core/runtimes/custom-pricing-store";
import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../i18n";
import { formatTokenCount } from "../common/format-token-count";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import { CollectionPageState } from "../layout/collection-page";
import { PAGE_GUTTER, PageHeader } from "../layout/page-header";
import { AppLink } from "../navigation";
import { formatActivityChartDay } from "../resources/activity-time";
import { KpiCard } from "../runtimes/components/shared";
import { estimateCost, formatUsd } from "../runtimes/utils";
import { Segmented } from "../dashboard/components/dashboard-shared";
import { companyRoleKey, companyWorkspaceIsOpenable } from "./company-usage-model";
import { useCompanyUsageT } from "./i18n";

// The four member-activity cards that lead the card dashboard.
const KPI_MEASURES = ["active_members", "chats_started", "messages_sent", "issues_created"] as const;

/**
 * Overview (VTX-310): how much every workspace in the instance is used,
 * folded into one page for the company admins of the admin workspace.
 *
 * Three regions top to bottom: every statistic card together as a dashboard,
 * the four charts in a compact 2×2 grid, and one merged detail table by
 * workspace. Counts only, and a measure the server could not read is named as
 * unavailable, never zero.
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
      <div className={cn("min-h-0 flex-1 space-y-4 overflow-y-auto pt-4 pb-6", PAGE_GUTTER)}>
        {allowed ? (
          <div className="flex flex-wrap items-center justify-end gap-3">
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
          </div>
        ) : null}
        {body}
      </div>
    </div>
  );
}

function Unavailable() {
  const { t } = useCompanyUsageT();
  return <span className="text-body font-normal text-muted-foreground">{t(($) => $.unavailable)}</span>;
}

function MutedDash() {
  const { t } = useCompanyUsageT();
  return <span className="text-body font-normal text-muted-foreground">{t(($) => $.no_rate)}</span>;
}

function TileGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2 lg:grid-cols-4">
      {children}
    </div>
  );
}

function Tile({
  measure,
  label,
  value,
  hint,
}: {
  measure: string;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div data-measure={measure} className="bg-card">
      <KpiCard label={label} value={value} hint={hint} />
    </div>
  );
}

function CountValue({ value, locale }: { value: number | null; locale: string }) {
  if (value === null) return <Unavailable />;
  return <>{value.toLocaleString(locale)}</>;
}

function RateValue({ numerator, denominator }: { numerator: number | null; denominator: number | null }) {
  if (numerator === null || denominator === null) return <Unavailable />;
  if (denominator <= 0) return <MutedDash />;
  return <>{`${Math.round((numerator / denominator) * 100)}%`}</>;
}

/** Completed out of completed and failed; null when either count is missing. */
function successDenominator(succeeded: number | null, failed: number | null): number | null {
  if (succeeded === null || failed === null) return null;
  return succeeded + failed;
}

function modelTotalTokens(model: CompanyUsageModel): number {
  return model.input_tokens + model.output_tokens + model.cache_read_tokens + model.cache_write_tokens;
}

function modelCost(model: CompanyUsageModel): number {
  return estimateCost({
    model: model.model,
    provider: model.provider,
    input_tokens: model.input_tokens,
    output_tokens: model.output_tokens,
    cache_read_tokens: model.cache_read_tokens,
    cache_write_tokens: model.cache_write_tokens,
    cost_usd_ticks: model.cost_usd_ticks,
    uncosted_input_tokens: model.uncosted_input_tokens,
    uncosted_output_tokens: model.uncosted_output_tokens,
    uncosted_cache_read_tokens: model.uncosted_cache_read_tokens,
    uncosted_cache_write_tokens: model.uncosted_cache_write_tokens,
  });
}

interface WorkspaceModelSummary {
  count: number;
  tokens: number;
  cost: number;
}

/** Folds one workspace's provider/model rows; null when the read failed. */
function workspaceModelSummary(models: CompanyUsageModel[] | null): WorkspaceModelSummary | null {
  if (models === null) return null;
  const keys = new Set<string>();
  let tokens = 0;
  let cost = 0;
  for (const model of models) {
    keys.add(`${model.provider}\u0000${model.model}`);
    tokens += modelTotalTokens(model);
    cost += modelCost(model);
  }
  return { count: keys.size, tokens, cost };
}

function CompanyUsageReport({ data, timezone }: { data: CompanyMemberActivity; timezone: string }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  // Rates depend on custom pricing: subscribing re-renders when one is saved.
  useCustomPricingStore((s) => s.pricings);
  const { totals } = data;
  const agents = data.agents;
  const tasks = data.tasks;
  const models = data.models;
  const code = data.code;
  const modelsSorted = useMemo(
    () => (models === null ? [] : [...models].sort((a, b) => modelTotalTokens(b) - modelTotalTokens(a))),
    [models],
  );
  const totalTokens = models === null ? 0 : models.reduce((sum, model) => sum + modelTotalTokens(model), 0);
  const totalCost = models === null ? 0 : models.reduce((sum, model) => sum + modelCost(model), 0);
  const providers = models === null ? 0 : new Set(models.map((model) => model.provider)).size;
  const completionUnavailable = tasks.created === null || tasks.done === null;
  const runsUnavailable = agents.runs === null || agents.daily.some((day) => day.runs === null);
  const tasksTrendUnavailable = tasks.daily.some((day) => day.created === null || day.completed === null);
  const statsUnavailable =
    agents.total === null ||
    agents.runs === null ||
    tasks.created === null ||
    tasks.completed === null ||
    models === null ||
    code.repositories === null ||
    code.additions === null ||
    data.workspaces.some((row) => row.models === null);
  const partial =
    KPI_MEASURES.some((key) => totals[key] === null) ||
    data.workspaces.some((row) => row.active_members === null) ||
    statsUnavailable;

  return (
    <>
      <section aria-label={t(($) => $.sections.cards)} data-section="cards">
        <TileGrid>
          {KPI_MEASURES.map((key) => (
            <Tile
              key={key}
              measure={key}
              label={t(($) => $.measures[key].name)}
              value={<CountValue value={totals[key]} locale={locale} />}
              hint={
                key === "active_members"
                  ? `${t(($) => $.of_members, { count: totals.members })} · ${t(($) => $.measures[key].definition)}`
                  : t(($) => $.measures[key].definition)
              }
            />
          ))}
          <Tile
            measure="agents_total"
            label={t(($) => $.agents.total)}
            value={<CountValue value={agents.total} locale={locale} />}
            hint={t(($) => $.agents.total_hint)}
          />
          <Tile
            measure="agent_runs"
            label={t(($) => $.agents.runs)}
            value={<CountValue value={agents.runs} locale={locale} />}
            hint={t(($) => $.agents.runs_hint)}
          />
          <Tile
            measure="agent_success_rate"
            label={t(($) => $.agents.success_rate)}
            value={
              <RateValue
                numerator={agents.runs_succeeded}
                denominator={successDenominator(agents.runs_succeeded, agents.runs_failed)}
              />
            }
            hint={t(($) => $.agents.success_rate_hint)}
          />
          <Tile
            measure="agent_failed"
            label={t(($) => $.agents.failed)}
            value={<CountValue value={agents.runs_failed} locale={locale} />}
            hint={t(($) => $.agents.failed_hint)}
          />
          <Tile
            measure="tasks_completed"
            label={t(($) => $.tasks.completed)}
            value={<CountValue value={tasks.completed} locale={locale} />}
            hint={t(($) => $.tasks.completed_hint)}
          />
          <Tile
            measure="task_completion_rate"
            label={t(($) => $.tasks.completion_rate)}
            value={
              completionUnavailable ? (
                <Unavailable />
              ) : (
                <RateValue numerator={tasks.done} denominator={tasks.created} />
              )
            }
            hint={t(($) => $.tasks.completion_rate_hint)}
          />
          <Tile
            measure="tasks_created"
            label={t(($) => $.tasks.created)}
            value={<CountValue value={tasks.created} locale={locale} />}
            hint={t(($) => $.tasks.created_hint)}
          />
          <Tile
            measure="tasks_closed"
            label={t(($) => $.tasks.closed)}
            value={<CountValue value={tasks.closed} locale={locale} />}
            hint={t(($) => $.tasks.closed_hint)}
          />
          <Tile
            measure="models_count"
            label={t(($) => $.models.model_count)}
            value={models === null ? <Unavailable /> : <>{models.length.toLocaleString(locale)}</>}
            hint={t(($) => $.models.model_count_hint)}
          />
          <Tile
            measure="models_providers"
            label={t(($) => $.models.providers)}
            value={models === null ? <Unavailable /> : <>{providers.toLocaleString(locale)}</>}
            hint={t(($) => $.models.providers_hint)}
          />
          <Tile
            measure="models_tokens"
            label={t(($) => $.models.tokens)}
            value={models === null ? <Unavailable /> : <>{formatTokenCount(totalTokens)}</>}
            hint={t(($) => $.models.tokens_hint)}
          />
          <Tile
            measure="models_cost"
            label={t(($) => $.models.cost)}
            value={models === null ? <Unavailable /> : <>{formatUsd(totalCost)}</>}
            hint={t(($) => $.models.cost_hint)}
          />
          <Tile
            measure="code_repositories"
            label={t(($) => $.code.repositories)}
            value={<CountValue value={code.repositories} locale={locale} />}
            hint={t(($) => $.code.repositories_hint)}
          />
          <Tile
            measure="code_additions"
            label={t(($) => $.code.additions)}
            value={<CountValue value={code.additions} locale={locale} />}
            hint={t(($) => $.code.additions_hint)}
          />
          <Tile
            measure="code_deletions"
            label={t(($) => $.code.deletions)}
            value={<CountValue value={code.deletions} locale={locale} />}
            hint={t(($) => $.code.deletions_hint)}
          />
          <Tile
            measure="code_commits"
            label={t(($) => $.code.commits)}
            value={<CountValue value={code.commits} locale={locale} />}
            hint={t(($) => $.code.commits_hint)}
          />
        </TileGrid>
      </section>

      <section
        aria-label={t(($) => $.sections.visuals)}
        data-section="visuals"
        className="grid grid-cols-1 gap-4 lg:grid-cols-2"
      >
        <Panel title={t(($) => $.trend.title)} description={t(($) => $.trend.definition, { timezone })}>
          <ChartBody>
            {data.daily.some((day) => day.active_members === null) ? (
              <Unavailable />
            ) : (
              <CompanyTrendChart daily={data.daily} />
            )}
          </ChartBody>
        </Panel>
        <Panel title={t(($) => $.agents.title)} description={t(($) => $.agents.description)}>
          <ChartBody>
            {runsUnavailable ? <Unavailable /> : <AgentsRunsChart daily={agents.daily} />}
          </ChartBody>
        </Panel>
        <Panel title={t(($) => $.tasks.title)} description={t(($) => $.tasks.description)}>
          <ChartBody>
            {tasksTrendUnavailable ? <Unavailable /> : <TasksTrendChart daily={tasks.daily} />}
          </ChartBody>
        </Panel>
        <Panel title={t(($) => $.models.title)} description={t(($) => $.models.description)}>
          <ChartBody>
            {models === null ? (
              <Unavailable />
            ) : modelsSorted.length === 0 ? (
              <span className="text-caption text-muted-foreground">{t(($) => $.models.empty)}</span>
            ) : (
              <ModelTokenChart models={modelsSorted} totalTokens={totalTokens} />
            )}
          </ChartBody>
        </Panel>
      </section>

      <section aria-label={t(($) => $.sections.details)} data-section="details">
        <Panel title={t(($) => $.table.title)} description={t(($) => $.table.open_hint)}>
          <CompanyWorkspaceTable rows={data.workspaces} adminWorkspaceID={data.admin_workspace.id} />
          {partial ? (
            <p className="border-t px-4 py-3 text-caption text-muted-foreground">{t(($) => $.partial_note)}</p>
          ) : null}
        </Panel>
      </section>
    </>
  );
}

function Panel({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-lg border bg-card">
      <div className="space-y-1 border-b px-4 py-3">
        <h2 className="text-body font-medium">{title}</h2>
        {description ? <p className="text-caption text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

function ChartBody({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center p-4">{children}</div>;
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
    <ChartContainer config={config} className="h-56 w-full">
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

function AgentsRunsChart({ daily }: { daily: CompanyMemberActivity["agents"]["daily"] }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const config = {
    runs_succeeded: { label: t(($) => $.agents.chart.succeeded), color: "var(--chart-2)" },
    runs_failed: { label: t(($) => $.agents.chart.failed), color: "var(--chart-4)" },
    runs_cancelled: { label: t(($) => $.agents.chart.cancelled), color: "var(--chart-3)" },
  } satisfies ChartConfig;
  const rows = useMemo(
    () =>
      daily.map((day) => ({
        ...day,
        label: formatActivityChartDay(day.date, locale),
        runs_succeeded: day.runs_succeeded ?? 0,
        runs_failed: day.runs_failed ?? 0,
        runs_cancelled: day.runs_cancelled ?? 0,
      })),
    [daily, locale],
  );
  return (
    <ChartContainer config={config} className="h-56 w-full">
      <BarChart data={rows} margin={{ left: 0, right: 0, top: 4, bottom: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
        <YAxis tickLine={false} axisLine={false} tickMargin={8} allowDecimals={false} width="auto" />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="runs_succeeded" stackId="runs" fill="var(--color-runs_succeeded)" />
        <Bar dataKey="runs_failed" stackId="runs" fill="var(--color-runs_failed)" />
        <Bar dataKey="runs_cancelled" stackId="runs" fill="var(--color-runs_cancelled)" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}

function TasksTrendChart({ daily }: { daily: CompanyMemberActivity["tasks"]["daily"] }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const config = {
    created: { label: t(($) => $.tasks.chart.created), color: "var(--chart-1)" },
    completed: { label: t(($) => $.tasks.chart.completed), color: "var(--chart-2)" },
  } satisfies ChartConfig;
  const rows = useMemo(
    () =>
      daily.map((day) => ({
        ...day,
        label: formatActivityChartDay(day.date, locale),
        created: day.created ?? 0,
        completed: day.completed ?? 0,
      })),
    [daily, locale],
  );
  return (
    <ChartContainer config={config} className="h-56 w-full">
      <ComposedChart data={rows} margin={{ left: 0, right: 0, top: 4, bottom: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
        <YAxis tickLine={false} axisLine={false} tickMargin={8} allowDecimals={false} width="auto" />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="created" fill="var(--color-created)" radius={[3, 3, 0, 0]} />
        <Line type="monotone" dataKey="completed" stroke="var(--color-completed)" strokeWidth={2} dot={false} />
      </ComposedChart>
    </ChartContainer>
  );
}

function ModelTokenChart({
  models,
  totalTokens,
}: {
  models: readonly CompanyUsageModel[];
  totalTokens: number;
}) {
  const { t } = useCompanyUsageT();
  const config = {
    tokens: { label: t(($) => $.models.tokens), color: "var(--chart-1)" },
  } satisfies ChartConfig;
  const rows = useMemo(
    () =>
      models.slice(0, 8).map((model) => ({
        name: model.model || model.provider || "—",
        tokens: modelTotalTokens(model),
      })),
    [models],
  );
  if (totalTokens <= 0) return null;
  return (
    <ChartContainer config={config} className="h-56 w-full">
      <BarChart data={rows} layout="vertical" margin={{ left: 0, right: 16, top: 4, bottom: 0 }}>
        <CartesianGrid horizontal={false} />
        <XAxis
          type="number"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          tickFormatter={(value: number) => formatTokenCount(value)}
        />
        <YAxis
          type="category"
          dataKey="name"
          tickLine={false}
          axisLine={false}
          width={160}
          tickFormatter={(value: string) => (value.length > 24 ? `${value.slice(0, 23)}…` : value)}
        />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="tokens" fill="var(--color-tokens)" radius={[0, 3, 3, 0]} />
      </BarChart>
    </ChartContainer>
  );
}

function CompanyWorkspaceTable({
  rows,
  adminWorkspaceID,
}: {
  rows: readonly CompanyUsageWorkspace[];
  adminWorkspaceID: string;
}) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const groupHead = "border-l px-3 py-2 text-center text-caption font-medium text-muted-foreground";
  const colHead = "whitespace-nowrap px-3 py-2 text-right text-caption font-medium text-muted-foreground";
  const leftHead = "whitespace-nowrap px-3 py-2 text-left text-caption font-medium text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-2 text-right tabular-nums";
  const stickyHead =
    "sticky left-0 z-20 border-r bg-card px-4 py-2 text-left align-bottom text-caption font-medium text-muted-foreground";
  const stickyCell = "sticky left-0 z-10 border-r bg-card px-4 py-2";
  return (
    <div className="overflow-x-auto">
      <table data-table="detail" className="w-full min-w-max border-collapse text-body">
        <thead>
          <tr className="border-b">
            <th rowSpan={2} scope="col" className={stickyHead}>{t(($) => $.table.workspace)}</th>
            <th colSpan={7} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.activity)}</th>
            <th colSpan={6} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.agents)}</th>
            <th colSpan={5} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.tasks)}</th>
            <th colSpan={3} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.models)}</th>
            <th colSpan={4} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.code)}</th>
          </tr>
          <tr className="border-b">
            <th scope="col" className={colHead}>{t(($) => $.table.members)}</th>
            <th scope="col" className={colHead}>{t(($) => $.table.active_members)}</th>
            <th scope="col" className={colHead}>{t(($) => $.table.chats_started)}</th>
            <th scope="col" className={colHead}>{t(($) => $.table.messages_sent)}</th>
            <th scope="col" className={colHead}>{t(($) => $.table.issues_created)}</th>
            <th scope="col" className={colHead}>{t(($) => $.table.comments)}</th>
            <th scope="col" className={leftHead}>{t(($) => $.table.last_active)}</th>
            <th scope="col" className={colHead}>{t(($) => $.agents.table.agents)}</th>
            <th scope="col" className={colHead}>{t(($) => $.agents.table.runs)}</th>
            <th scope="col" className={colHead}>{t(($) => $.agents.table.succeeded)}</th>
            <th scope="col" className={colHead}>{t(($) => $.agents.table.failed)}</th>
            <th scope="col" className={colHead}>{t(($) => $.agents.table.cancelled)}</th>
            <th scope="col" className={colHead}>{t(($) => $.agents.table.success_rate)}</th>
            <th scope="col" className={colHead}>{t(($) => $.tasks.table.created)}</th>
            <th scope="col" className={colHead}>{t(($) => $.tasks.table.done)}</th>
            <th scope="col" className={colHead}>{t(($) => $.tasks.table.closed)}</th>
            <th scope="col" className={colHead}>{t(($) => $.tasks.table.completed)}</th>
            <th scope="col" className={colHead}>{t(($) => $.tasks.table.completion_rate)}</th>
            <th scope="col" className={colHead}>{t(($) => $.models.table.count)}</th>
            <th scope="col" className={colHead}>{t(($) => $.models.table.tokens)}</th>
            <th scope="col" className={colHead}>{t(($) => $.models.table.cost)}</th>
            <th scope="col" className={colHead}>{t(($) => $.code.table.repositories)}</th>
            <th scope="col" className={colHead}>{t(($) => $.code.table.commits)}</th>
            <th scope="col" className={colHead}>{t(($) => $.code.table.additions)}</th>
            <th scope="col" className={colHead}>{t(($) => $.code.table.deletions)}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <CompanyWorkspaceRow
              key={row.id}
              row={row}
              locale={locale}
              isAdminWorkspace={row.id === adminWorkspaceID}
              stickyCell={stickyCell}
              cell={cell}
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
  stickyCell,
  cell,
}: {
  row: CompanyUsageWorkspace;
  locale: string;
  isAdminWorkspace: boolean;
  stickyCell: string;
  cell: string;
}) {
  const { t } = useCompanyUsageT();
  const models = workspaceModelSummary(row.models);
  return (
    <tr data-workspace={row.slug} className="border-b last:border-b-0">
      <td className={stickyCell}>
        <WorkspaceName row={row} isAdminWorkspace={isAdminWorkspace} />
      </td>
      <td className={cell}>{row.members.toLocaleString(locale)}</td>
      <td className={cell}><CountValue value={row.active_members} locale={locale} /></td>
      <td className={cell}><CountValue value={row.chats_started} locale={locale} /></td>
      <td className={cell}><CountValue value={row.messages_sent} locale={locale} /></td>
      <td className={cell}><CountValue value={row.issues_created} locale={locale} /></td>
      <td className={cell}><CountValue value={row.comments} locale={locale} /></td>
      <td className="whitespace-nowrap px-3 py-2 text-left text-muted-foreground">
        {row.last_active_on ?? t(($) => $.table.none)}
      </td>
      <td className={cell}><CountValue value={row.agents.total} locale={locale} /></td>
      <td className={cell}><CountValue value={row.agents.runs} locale={locale} /></td>
      <td className={cell}><CountValue value={row.agents.runs_succeeded} locale={locale} /></td>
      <td className={cell}><CountValue value={row.agents.runs_failed} locale={locale} /></td>
      <td className={cell}><CountValue value={row.agents.runs_cancelled} locale={locale} /></td>
      <td className={cell}>
        <RateValue
          numerator={row.agents.runs_succeeded}
          denominator={successDenominator(row.agents.runs_succeeded, row.agents.runs_failed)}
        />
      </td>
      <td className={cell}><CountValue value={row.tasks.created} locale={locale} /></td>
      <td className={cell}><CountValue value={row.tasks.done} locale={locale} /></td>
      <td className={cell}><CountValue value={row.tasks.closed} locale={locale} /></td>
      <td className={cell}><CountValue value={row.tasks.completed} locale={locale} /></td>
      <td className={cell}>
        <RateValue numerator={row.tasks.done} denominator={row.tasks.created} />
      </td>
      <td className={cell} data-col="models_count">
        {models === null ? <Unavailable /> : models.count.toLocaleString(locale)}
      </td>
      <td className={cell} data-col="models_tokens">
        {models === null ? <Unavailable /> : formatTokenCount(models.tokens)}
      </td>
      <td className={cell} data-col="models_cost">
        {models === null ? <Unavailable /> : formatUsd(models.cost)}
      </td>
      <td className={cell}><CountValue value={row.code.repositories} locale={locale} /></td>
      <td className={cell}><CountValue value={row.code.commits} locale={locale} /></td>
      <td className={cell}><CountValue value={row.code.additions} locale={locale} /></td>
      <td className={cell}><CountValue value={row.code.deletions} locale={locale} /></td>
    </tr>
  );
}

function WorkspaceName({
  row,
  isAdminWorkspace,
}: {
  row: CompanyUsageWorkspace;
  isAdminWorkspace: boolean;
}) {
  const { t } = useCompanyUsageT();
  const roleKey = companyRoleKey(row.viewer_role);
  const name = row.name || row.slug;
  const inner = (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-caption font-medium">
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="truncate" title={name}>{name}</span>
      {isAdminWorkspace ? (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-caption font-normal text-muted-foreground">
          {t(($) => $.table.admin_tag)}
        </span>
      ) : roleKey ? (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-caption font-normal text-muted-foreground">
          {t(($) => $.table.roles[roleKey])}
        </span>
      ) : null}
    </span>
  );
  return companyWorkspaceIsOpenable(row) ? (
    <AppLink href={paths.workspace(row.slug).usage()} className="text-foreground hover:underline">
      {inner}
    </AppLink>
  ) : (
    inner
  );
}
