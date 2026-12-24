"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import {
  Activity,
  Bot,
  Brain,
  Building2,
  Code,
  Coins,
  LayoutDashboard,
  ListChecks,
  RefreshCw,
  Users,
} from "@multica/ui/icons";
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
import {
  PANEL_ROW_CLASS,
  PanelBody,
  PanelHeader,
  PanelList,
  PanelSection,
  panelRowAnchor,
  panelRowStateClass,
} from "../layout/panel-nav";
import { PAGE_GUTTER, PageHeader } from "../layout/page-header";
import { useNavigation } from "../navigation";
import { formatActivityChartDay } from "../resources/activity-time";
import { formatUsd } from "../runtimes/utils";
import { Segmented } from "../dashboard/components/dashboard-shared";
import { CompanyWorkspaceTable } from "./company-usage-table";
import { WorkspaceDetail } from "./company-usage-workspace";
import {
  CountValue,
  RateValue,
  SectionFrame,
  Unavailable,
  VizKpi,
  VizKpis,
  modelCost,
  successDenominator,
  useCompanyLabel,
} from "./company-usage-shared";
import {
  groupWorkspacesByCompany,
  modelTotalTokens,
  type CompanyWorkspaceGroup,
} from "./company-usage-model";
import { useCompanyUsageT } from "./i18n";

// The four member-activity cards that lead the card dashboard.
const KPI_MEASURES = ["active_members", "chats_started", "messages_sent", "issues_created"] as const;

const iconClass = "size-3.5 shrink-0";

/** The selected workspace lives in the URL as its slug (or id when slugless). */
const COMPANY_USAGE_WORKSPACE_PARAM = "workspace";

function workspaceKey(row: Pick<CompanyUsageWorkspace, "id" | "slug">): string {
  return row.slug || row.id;
}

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
  const navigation = useNavigation();
  const [days, setDays] = useState<CompanyUsagePeriod>(30);
  const urlWorkspace = navigation.searchParams.get(COMPANY_USAGE_WORKSPACE_PARAM) ?? "";
  const [selectedKey, setSelectedKey] = useState(urlWorkspace);
  useEffect(() => {
    setSelectedKey(urlWorkspace);
  }, [urlWorkspace]);
  const selectWorkspace = (key: string) => {
    setSelectedKey(key);
    const params = new URLSearchParams(navigation.searchParams);
    params.delete("module");
    if (key) params.set(COMPANY_USAGE_WORKSPACE_PARAM, key);
    else params.delete(COMPANY_USAGE_WORKSPACE_PARAM);
    const search = params.toString();
    navigation.replace(`${navigation.pathname}${search ? `?${search}` : ""}${navigation.hash ?? ""}`);
  };
  const access = useQuery(companyAccessOptions(wsId));
  const allowed = access.data?.available === true;
  const query = useQuery({
    ...companyMemberActivityOptions(wsId, days, timezone),
    enabled: !!wsId && allowed,
  });
  const data = query.data;
  const groups = useMemo(() => (data ? groupWorkspacesByCompany(data.workspaces) : []), [data]);
  const selectedWorkspace = useMemo(
    () =>
      data && selectedKey
        ? data.workspaces.find((row) => workspaceKey(row) === selectedKey || row.id === selectedKey) ?? null
        : null,
    [data, selectedKey],
  );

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
  } else if (query.isError || !data) {
    body = (
      <CollectionPageState
        icon={Building2}
        title={t(($) => $.forbidden_title)}
        description={t(($) => $.forbidden_description)}
      />
    );
  } else if (data.workspaces.length === 0) {
    body = (
      <CollectionPageState
        icon={Building2}
        title={t(($) => $.empty_title)}
        description={t(($) => $.empty_description)}
      />
    );
  } else if (selectedWorkspace) {
    body = (
      <WorkspaceDetail
        data={data}
        workspace={selectedWorkspace}
        timezone={timezone}
      />
    );
  } else {
    body = <CompanyUsageReport data={data} timezone={timezone} />;
  }

  const showNav = allowed;
  const activeKey = selectedWorkspace ? workspaceKey(selectedWorkspace) : "";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      <div className="flex min-h-0 flex-1">
        {showNav ? (
          <CompanyUsageSidebar
            groups={groups}
            selectedKey={activeKey}
            onSelect={selectWorkspace}
          />
        ) : null}
        <div className={cn("@container/overview min-h-0 flex-1 space-y-5 overflow-y-auto pt-4 pb-6", PAGE_GUTTER)}>
          {showNav ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <WorkspacePicker
                groups={groups}
                selectedKey={activeKey}
                onSelect={selectWorkspace}
              />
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
    </div>
  );
}

function CompanyUsageSidebar({
  groups,
  selectedKey,
  onSelect,
}: {
  groups: readonly CompanyWorkspaceGroup<CompanyUsageWorkspace>[];
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  const { t } = useCompanyUsageT();
  const companyLabel = useCompanyLabel();
  const homeActive = selectedKey === "";
  return (
    <aside data-slot="company-usage-sidebar" className="hidden w-60 shrink-0 flex-col border-r border-border md:flex">
      <PanelHeader title={t(($) => $.title)} />
      <PanelBody>
        <PanelSection label={t(($) => $.sidebar_home_label)}>
          <PanelList>
            <li>
              <button
                type="button"
                aria-current={homeActive ? "page" : undefined}
                onClick={() => onSelect("")}
                {...panelRowAnchor(homeActive)}
                className={cn(PANEL_ROW_CLASS, panelRowStateClass(homeActive))}
              >
                <LayoutDashboard aria-hidden="true" className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{t(($) => $.sidebar_home)}</span>
              </button>
            </li>
          </PanelList>
        </PanelSection>
        {groups.map((group) => (
          <PanelSection
            key={group.domain || "unknown"}
            data-section="workspace-group"
            data-company={group.domain || "unknown"}
            label={companyLabel(group)}
            action={
              <span className="pe-2 text-caption tabular-nums text-muted-foreground">
                {group.workspaces.length}
              </span>
            }
          >
            <PanelList>
              {group.workspaces.map((row) => {
                const key = workspaceKey(row);
                const active = key === selectedKey;
                const name = row.name || row.slug;
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => onSelect(key)}
                      title={name}
                      {...panelRowAnchor(active)}
                      className={cn(PANEL_ROW_CLASS, panelRowStateClass(active))}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-caption font-medium">
                        {name.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                    </button>
                  </li>
                );
              })}
            </PanelList>
          </PanelSection>
        ))}
      </PanelBody>
    </aside>
  );
}

function WorkspacePicker({
  groups,
  selectedKey,
  onSelect,
}: {
  groups: readonly CompanyWorkspaceGroup<CompanyUsageWorkspace>[];
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  const { t } = useCompanyUsageT();
  const companyLabel = useCompanyLabel();
  return (
    <label className="flex min-w-0 items-center gap-2 md:hidden">
      <span className="sr-only">{t(($) => $.sidebar_workspace_select)}</span>
      <select
        value={selectedKey}
        onChange={(event) => onSelect(event.target.value)}
        className="h-8 min-w-0 max-w-full rounded-md border border-input bg-surface px-2 text-body outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
      >
        <option value="">{t(($) => $.sidebar_home)}</option>
        {groups.map((group) => (
          <optgroup key={group.domain || "unknown"} label={companyLabel(group)}>
            {group.workspaces.map((row) => (
              <option key={row.id} value={workspaceKey(row)}>
                {row.name || row.slug}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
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
      <section
        aria-label={t(($) => $.sections.cards)}
        data-section="cards"
        className="grid grid-cols-1 gap-4 @4xl/overview:grid-cols-2"
      >
        <SectionFrame
          title={t(($) => $.sections.groups.activity)}
          icon={<Users aria-hidden="true" />}
          className="@4xl/overview:col-span-2"
        >
          <VizKpis columns={4}>
            {KPI_MEASURES.map((key) => (
              <VizKpi
                key={key}
                measure={key}
                icon={<Activity aria-hidden="true" className={iconClass} />}
                label={t(($) => $.measures[key].name)}
                value={<CountValue value={totals[key]} locale={locale} />}
                hint={
                  key === "active_members"
                    ? `${t(($) => $.of_members, { count: totals.members })} · ${t(($) => $.measures[key].definition)}`
                    : t(($) => $.measures[key].definition)
                }
              />
            ))}
          </VizKpis>
        </SectionFrame>
        <SectionFrame title={t(($) => $.sections.groups.agents)} icon={<Bot aria-hidden="true" />}>
          <VizKpis columns={2}>
            <VizKpi
              measure="agents_total"
              icon={<Bot aria-hidden="true" className={iconClass} />}
              label={t(($) => $.agents.total)}
              value={<CountValue value={agents.total} locale={locale} />}
              hint={t(($) => $.agents.total_hint)}
            />
            <VizKpi
              measure="agent_runs"
              icon={<Activity aria-hidden="true" className={iconClass} />}
              label={t(($) => $.agents.runs)}
              value={<CountValue value={agents.runs} locale={locale} />}
              hint={t(($) => $.agents.runs_hint)}
            />
            <VizKpi
              measure="agent_success_rate"
              icon={<Activity aria-hidden="true" className={iconClass} />}
              label={t(($) => $.agents.success_rate)}
              value={
                <RateValue
                  numerator={agents.runs_succeeded}
                  denominator={successDenominator(agents.runs_succeeded, agents.runs_failed)}
                />
              }
              hint={t(($) => $.agents.success_rate_hint)}
            />
            <VizKpi
              measure="agent_failed"
              icon={<Activity aria-hidden="true" className={iconClass} />}
              label={t(($) => $.agents.failed)}
              value={<CountValue value={agents.runs_failed} locale={locale} />}
              hint={t(($) => $.agents.failed_hint)}
            />
          </VizKpis>
        </SectionFrame>
        <SectionFrame title={t(($) => $.sections.groups.tasks)} icon={<ListChecks aria-hidden="true" />}>
          <VizKpis columns={2}>
            <VizKpi
              measure="tasks_completed"
              icon={<ListChecks aria-hidden="true" className={iconClass} />}
              label={t(($) => $.tasks.completed)}
              value={<CountValue value={tasks.completed} locale={locale} />}
              hint={t(($) => $.tasks.completed_hint)}
            />
            <VizKpi
              measure="task_completion_rate"
              icon={<ListChecks aria-hidden="true" className={iconClass} />}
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
            <VizKpi
              measure="tasks_created"
              icon={<ListChecks aria-hidden="true" className={iconClass} />}
              label={t(($) => $.tasks.created)}
              value={<CountValue value={tasks.created} locale={locale} />}
              hint={t(($) => $.tasks.created_hint)}
            />
            <VizKpi
              measure="tasks_closed"
              icon={<ListChecks aria-hidden="true" className={iconClass} />}
              label={t(($) => $.tasks.closed)}
              value={<CountValue value={tasks.closed} locale={locale} />}
              hint={t(($) => $.tasks.closed_hint)}
            />
          </VizKpis>
        </SectionFrame>
        <SectionFrame title={t(($) => $.sections.groups.models)} icon={<Brain aria-hidden="true" />}>
          <VizKpis columns={2}>
            <VizKpi
              measure="models_count"
              icon={<Brain aria-hidden="true" className={iconClass} />}
              label={t(($) => $.models.model_count)}
              value={models === null ? <Unavailable /> : <>{models.length.toLocaleString(locale)}</>}
              hint={t(($) => $.models.model_count_hint)}
            />
            <VizKpi
              measure="models_providers"
              icon={<Brain aria-hidden="true" className={iconClass} />}
              label={t(($) => $.models.providers)}
              value={models === null ? <Unavailable /> : <>{providers.toLocaleString(locale)}</>}
              hint={t(($) => $.models.providers_hint)}
            />
            <VizKpi
              measure="models_tokens"
              icon={<Coins aria-hidden="true" className={iconClass} />}
              label={t(($) => $.models.tokens)}
              value={models === null ? <Unavailable /> : <>{formatTokenCount(totalTokens)}</>}
              hint={t(($) => $.models.tokens_hint)}
            />
            <VizKpi
              measure="models_cost"
              icon={<Coins aria-hidden="true" className={iconClass} />}
              label={t(($) => $.models.cost)}
              value={models === null ? <Unavailable /> : <>{formatUsd(totalCost)}</>}
              hint={t(($) => $.models.cost_hint)}
            />
          </VizKpis>
        </SectionFrame>
        <SectionFrame
          title={t(($) => $.sections.groups.code)}
          icon={<Code aria-hidden="true" />}
          className="@4xl/overview:col-span-2"
        >
          <VizKpis columns={4}>
            <VizKpi
              measure="code_repositories"
              icon={<Code aria-hidden="true" className={iconClass} />}
              label={t(($) => $.code.repositories)}
              value={<CountValue value={code.repositories} locale={locale} />}
              hint={t(($) => $.code.repositories_hint)}
            />
            <VizKpi
              measure="code_additions"
              icon={<Code aria-hidden="true" className={iconClass} />}
              label={t(($) => $.code.additions)}
              value={<CountValue value={code.additions} locale={locale} />}
              hint={t(($) => $.code.additions_hint)}
            />
            <VizKpi
              measure="code_deletions"
              icon={<Code aria-hidden="true" className={iconClass} />}
              label={t(($) => $.code.deletions)}
              value={<CountValue value={code.deletions} locale={locale} />}
              hint={t(($) => $.code.deletions_hint)}
            />
            <VizKpi
              measure="code_commits"
              icon={<Code aria-hidden="true" className={iconClass} />}
              label={t(($) => $.code.commits)}
              value={<CountValue value={code.commits} locale={locale} />}
              hint={t(($) => $.code.commits_hint)}
            />
          </VizKpis>
        </SectionFrame>
      </section>

      <section
        aria-label={t(($) => $.sections.visuals)}
        data-section="visuals"
        className="grid grid-cols-1 gap-4 lg:grid-cols-2"
      >
        <SectionFrame title={t(($) => $.trend.title)} icon={<Activity aria-hidden="true" />} description={t(($) => $.trend.definition, { timezone })}>
          <ChartBody>
            {data.daily.some((day) => day.active_members === null) ? (
              <Unavailable />
            ) : (
              <CompanyTrendChart daily={data.daily} />
            )}
          </ChartBody>
        </SectionFrame>
        <SectionFrame title={t(($) => $.agents.title)} icon={<Bot aria-hidden="true" />} description={t(($) => $.agents.description)}>
          <ChartBody>
            {runsUnavailable ? <Unavailable /> : <AgentsRunsChart daily={agents.daily} />}
          </ChartBody>
        </SectionFrame>
        <SectionFrame title={t(($) => $.tasks.title)} icon={<ListChecks aria-hidden="true" />} description={t(($) => $.tasks.description)}>
          <ChartBody>
            {tasksTrendUnavailable ? <Unavailable /> : <TasksTrendChart daily={tasks.daily} />}
          </ChartBody>
        </SectionFrame>
        <SectionFrame title={t(($) => $.models.title)} icon={<Coins aria-hidden="true" />} description={t(($) => $.models.description)}>
          <ChartBody>
            {models === null ? (
              <Unavailable />
            ) : modelsSorted.length === 0 ? (
              <span className="text-caption text-muted-foreground">{t(($) => $.models.empty)}</span>
            ) : (
              <ModelTokenChart models={modelsSorted} totalTokens={totalTokens} />
            )}
          </ChartBody>
        </SectionFrame>
      </section>

      <section aria-label={t(($) => $.sections.details)} data-section="details">
        <SectionFrame title={t(($) => $.table.title)} icon={<Building2 aria-hidden="true" />} description={t(($) => $.table.open_hint)}>
          <CompanyWorkspaceTable rows={data.workspaces} adminWorkspaceID={data.admin_workspace.id} />
          {partial ? (
            <p className="border-t px-4 py-3 text-caption text-muted-foreground">{t(($) => $.partial_note)}</p>
          ) : null}
        </SectionFrame>
      </section>
    </>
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
