"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import {
  Activity,
  ArrowLeft,
  Bot,
  Brain,
  CheckCircle2,
  Code,
  Coins,
  FolderGit2,
  FolderKanban,
  Gauge,
  GitBranch,
  ListChecks,
  Play,
  SquarePlus,
  Users,
} from "@multica/ui/icons";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@multica/ui/components/ui/chart";
import type {
  CompanyMemberActivity,
  CompanyUsageModel,
  CompanyUsageWorkspace,
  CompanyWorkspaceMemberCode,
  CompanyWorkspaceMemberStat,
} from "@multica/core/company-usage";
import { useCustomPricingStore } from "@multica/core/runtimes/custom-pricing-store";
import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../i18n";
import { formatTokenCount } from "../common/format-token-count";
import { formatActivityChartDay } from "../resources/activity-time";
import { formatUsd } from "../runtimes/utils";
import { useCompanyUsageT } from "./i18n";
import {
  foldAgentUsage,
  foldMemberModels,
  foldProjectUsage,
  foldTokenComposition,
  foldUsageDaily,
  modelName,
  modelTotalTokens,
  type UsageBreakdownRow,
} from "./company-usage-model";
import { Segmented } from "../dashboard/components/dashboard-shared";
import {
  CountValue,
  MutedDash,
  RateValue,
  SectionFrame,
  Unavailable,
  VizKpi,
  VizKpis,
  WorkspaceName,
  modelCost,
  successDenominator,
  workspaceModelSummary,
} from "./company-usage-shared";

function percentOf(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null) return null;
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100);
}

const iconClass = "size-3.5 shrink-0";

/**
 * One workspace's detailed usage, reached from the overview's workspace list.
 * The sections mirror the delivery board's overview: project progress with the
 * project and task detail list, task trend, usage and cost details, and the
 * member detail table.
 */
export function WorkspaceDetail({
  data,
  workspace,
  timezone,
  onHome,
  controls,
}: {
  data: CompanyMemberActivity;
  workspace: CompanyUsageWorkspace;
  timezone: string;
  onHome: () => void;
  controls?: ReactNode;
}) {
  const { t } = useCompanyUsageT();
  const dates = useMemo(() => data.daily.map((day) => day.date), [data.daily]);
  return (
    <div data-workspace-detail={workspace.slug || workspace.id} className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <button
          type="button"
          data-back=""
          onClick={onHome}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-surface-border bg-surface px-2 text-label text-muted-foreground outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          {t(($) => $.back)}
        </button>
        <WorkspaceName row={workspace} isAdminWorkspace={workspace.id === data.admin_workspace.id} />
        {controls}
        <span className="ms-auto text-caption text-muted-foreground">
          {t(($) => $.workspace_detail.period, { days: data.days, timezone })}
        </span>
      </div>
      <ProjectOverviewSection workspace={workspace} timezone={timezone} />
      <ProjectDetailSection workspace={workspace} />
      <TaskTrendSection workspace={workspace} />
      <UsageSection workspace={workspace} dates={dates} timezone={timezone} />
      <MemberDetailSection workspace={workspace} />
    </div>
  );
}

function ProjectOverviewSection({ workspace, timezone }: { workspace: CompanyUsageWorkspace; timezone: string }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const projects = workspace.projects;
  const projectRate = percentOf(projects.done_issues ?? null, projects.issues ?? null);
  const projectIssues =
    projects.issues === null || projects.done_issues === null ? (
      <Unavailable />
    ) : (
      <span>
        {projects.done_issues.toLocaleString(locale)} / {projects.issues.toLocaleString(locale)}
        {projectRate === null ? null : (
          <span className="ms-1 text-caption text-muted-foreground">· {projectRate}%</span>
        )}
      </span>
    );
  return (
    <SectionFrame
      title={t(($) => $.workspace_detail.overview)}
      icon={<FolderKanban aria-hidden="true" />}
      description={t(($) => $.workspace_detail.overview_hint)}
      tools={
        workspace.code.refreshed_at ? (
          <span className="viz-note whitespace-nowrap">
            {t(($) => $.code.refreshed_at)}{" "}
            {new Date(workspace.code.refreshed_at).toLocaleString(locale, {
              timeZone: timezone,
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        ) : undefined
      }
    >
      <VizKpis columns={4}>
        <VizKpi
          measure="project_count"
          icon={<FolderKanban aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.project_count)}
          value={<CountValue value={projects.total ?? null} locale={locale} />}
        />
        <VizKpi
          measure="project_active"
          icon={<Play aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.project_active)}
          value={<CountValue value={projects.active ?? null} locale={locale} />}
        />
        <VizKpi
          measure="project_completed"
          icon={<CheckCircle2 aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.project_completed)}
          value={<CountValue value={projects.completed ?? null} locale={locale} />}
        />
        <VizKpi
          measure="project_issues"
          icon={<ListChecks aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.project_issues)}
          value={projectIssues}
        />
      </VizKpis>
      <VizKpis columns={4}>
        <VizKpi
          icon={<Users aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.members)}
          value={<CountValue value={workspace.members} locale={locale} />}
        />
        <VizKpi
          icon={<Activity aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.active_members)}
          value={<CountValue value={workspace.active_members} locale={locale} />}
        />
        <VizKpi
          icon={<Bot aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.agent_count)}
          value={<CountValue value={workspace.agents.total} locale={locale} />}
        />
        <VizKpi
          icon={<Play aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.runs)}
          value={<CountValue value={workspace.agents.runs} locale={locale} />}
        />
      </VizKpis>
      <VizKpis columns={4}>
        <VizKpi
          icon={<Gauge aria-hidden="true" className={iconClass} />}
          label={t(($) => $.projects_module.success_rate)}
          value={
            <RateValue
              numerator={workspace.agents.runs_succeeded}
              denominator={successDenominator(workspace.agents.runs_succeeded, workspace.agents.runs_failed)}
            />
          }
        />
        <VizKpi
          icon={<SquarePlus aria-hidden="true" className={iconClass} />}
          label={t(($) => $.tasks.created)}
          value={<CountValue value={workspace.tasks.created} locale={locale} />}
        />
        <VizKpi
          icon={<CheckCircle2 aria-hidden="true" className={iconClass} />}
          label={t(($) => $.tasks.completed)}
          value={<CountValue value={workspace.tasks.completed} locale={locale} />}
        />
        <VizKpi
          icon={<Gauge aria-hidden="true" className={iconClass} />}
          label={t(($) => $.tasks.completion_rate)}
          value={<RateValue numerator={workspace.tasks.done} denominator={workspace.tasks.created} />}
        />
      </VizKpis>
      <VizKpis columns={4}>
        <VizKpi
          icon={<FolderGit2 aria-hidden="true" className={iconClass} />}
          label={t(($) => $.code.table.repositories)}
          value={<CountValue value={workspace.code.repositories} locale={locale} />}
        />
        <VizKpi
          icon={<GitBranch aria-hidden="true" className={iconClass} />}
          label={t(($) => $.code.table.commits)}
          value={<CountValue value={workspace.code.commits} locale={locale} />}
        />
        <VizKpi
          icon={<Code aria-hidden="true" className={iconClass} />}
          label={t(($) => $.code.table.additions)}
          value={<CountValue value={workspace.code.additions} locale={locale} />}
        />
        <VizKpi
          icon={<Code aria-hidden="true" className={iconClass} />}
          label={t(($) => $.code.table.deletions)}
          value={<CountValue value={workspace.code.deletions} locale={locale} />}
        />
      </VizKpis>
    </SectionFrame>
  );
}

function TaskTrendSection({ workspace }: { workspace: CompanyUsageWorkspace }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const tasks = workspace.tasks;
  const unavailable =
    tasks.created === null ||
    tasks.daily.length === 0 ||
    tasks.daily.some((day) => day.created === null || day.completed === null);
  const config = {
    created: { label: t(($) => $.tasks.chart.created), color: "var(--chart-1)" },
    completed: { label: t(($) => $.tasks.chart.completed), color: "var(--chart-2)" },
  } satisfies ChartConfig;
  const rows = useMemo(
    () =>
      tasks.daily.map((day) => ({
        date: day.date,
        label: formatActivityChartDay(day.date, locale),
        created: day.created ?? 0,
        completed: day.completed ?? 0,
      })),
    [tasks.daily, locale],
  );
  return (
    <SectionFrame
      title={t(($) => $.workspace_detail.trend)}
      icon={<Activity aria-hidden="true" />}
      description={t(($) => $.workspace_detail.trend_hint)}
    >
      {unavailable ? (
        <div className="flex h-56 items-center justify-center"><Unavailable /></div>
      ) : (
        <div className="p-4">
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
        </div>
      )}
    </SectionFrame>
  );
}

const PROJECT_STATUS_KEYS = ["planned", "in_progress", "paused", "completed", "cancelled"] as const;
type ProjectStatusKey = (typeof PROJECT_STATUS_KEYS)[number];

function projectStatusKey(status: string): ProjectStatusKey | null {
  return (PROJECT_STATUS_KEYS as readonly string[]).includes(status) ? (status as ProjectStatusKey) : null;
}

/**
 * The project and task detail list: every non-archived project of this
 * workspace with its lead, due date, task progress and risk counts.
 */
function ProjectDetailSection({ workspace }: { workspace: CompanyUsageWorkspace }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const rows = workspace.project_details;
  const head = "whitespace-nowrap px-3 py-2.5 text-left text-caption font-medium text-muted-foreground";
  const numHead = "whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-2.5 text-right tabular-nums";
  const leftCell = "whitespace-nowrap px-3 py-2.5 text-left";
  return (
    <SectionFrame
      title={t(($) => $.workspace_detail.projects_detail)}
      icon={<ListChecks aria-hidden="true" />}
      description={t(($) => $.workspace_detail.projects_detail_hint)}
    >
      {rows === null ? (
        <div className="p-4"><Unavailable /></div>
      ) : rows.length === 0 ? (
        <p className="viz-note p-4">{t(($) => $.project_detail.empty)}</p>
      ) : (
        <div className="overflow-x-auto">
          <table data-table="project-detail" className="w-full min-w-max border-collapse text-body">
            <thead>
              <tr className="border-b border-surface-border">
                <th scope="col" className={head}>{t(($) => $.project_detail.project)}</th>
                <th scope="col" className={head}>{t(($) => $.project_detail.status)}</th>
                <th scope="col" className={head}>{t(($) => $.project_detail.lead)}</th>
                <th scope="col" className={head}>{t(($) => $.project_detail.due_date)}</th>
                <th scope="col" className={numHead}>{t(($) => $.project_detail.progress)}</th>
                <th scope="col" className={numHead}>{t(($) => $.project_detail.blocked)}</th>
                <th scope="col" className={numHead}>{t(($) => $.project_detail.overdue)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const status = projectStatusKey(row.status);
                const rate = percentOf(row.done_issues, row.issues);
                return (
                  <tr
                    key={row.id || row.title}
                    data-project={row.id}
                    className="border-b border-surface-border transition-colors last:border-b-0 hover:bg-surface-hover"
                  >
                    <td className={cn(leftCell, "font-medium")}>
                      {row.title || t(($) => $.project_detail.unnamed)}
                    </td>
                    <td className={cn(leftCell, "text-muted-foreground")}>
                      {status ? t(($) => $.project_detail.statuses[status]) : row.status || <MutedDash />}
                    </td>
                    <td className={leftCell}>{row.lead_name || <MutedDash />}</td>
                    <td className={leftCell}>{row.due_date ?? <MutedDash />}</td>
                    <td className={cell}>
                      <span className="inline-flex items-center gap-2">
                        <span className="block h-1.5 w-20 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                          {rate === null ? null : (
                            <span className="block h-full rounded-full bg-brand" style={{ width: `${rate}%` }} />
                          )}
                        </span>
                        <span className="text-caption text-muted-foreground">
                          {t(($) => $.project_detail.done_count, {
                            done: row.done_issues.toLocaleString(locale),
                            total: row.issues.toLocaleString(locale),
                          })}
                        </span>
                      </span>
                    </td>
                    <td className={cell}>{row.blocked_issues.toLocaleString(locale)}</td>
                    <td className={cell}>{row.overdue_issues.toLocaleString(locale)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </SectionFrame>
  );
}

type UsageDetailMode = "agent" | "project";

function UsageSection({
  workspace,
  dates,
  timezone,
}: {
  workspace: CompanyUsageWorkspace;
  dates: readonly string[];
  timezone: string;
}) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  // Rates depend on custom pricing: subscribing re-renders when one is saved.
  useCustomPricingStore((s) => s.pricings);
  const summary = workspaceModelSummary(workspace.models);
  const models = useMemo(
    () => (workspace.models === null ? [] : [...workspace.models].sort((a, b) => modelTotalTokens(b) - modelTotalTokens(a))),
    [workspace.models],
  );
  const composition = useMemo(() => foldTokenComposition(models), [models]);
  const daily = useMemo(() => foldUsageDaily(workspace.usage_daily, dates), [workspace.usage_daily, dates]);
  const unnamedAgent = t(($) => $.usage_detail.unnamed_agent);
  const noProject = t(($) => $.usage_detail.no_project);
  const agentRows = useMemo(
    () => (workspace.usage_agents === null ? null : foldAgentUsage(workspace.usage_agents, unnamedAgent)),
    [workspace.usage_agents, unnamedAgent],
  );
  const projectRows = useMemo(
    () => (workspace.usage_projects === null ? null : foldProjectUsage(workspace.usage_projects, noProject)),
    [workspace.usage_projects, noProject],
  );
  const [mode, setMode] = useState<UsageDetailMode>("agent");
  const config = {
    tokens: { label: t(($) => $.models.tokens), color: "var(--chart-1)" },
  } satisfies ChartConfig;
  const chartRows = useMemo(
    () => models.slice(0, 8).map((model) => ({ name: modelName(model), tokens: modelTotalTokens(model) })),
    [models],
  );
  const totalTokens = summary?.tokens ?? 0;
  const breakdownRows = mode === "agent" ? agentRows : projectRows;
  const compositionRows: Array<{ key: "input" | "output" | "cache_read" | "cache_write"; label: string; value: number }> = [
    { key: "input", label: t(($) => $.usage_detail.input), value: composition.input },
    { key: "output", label: t(($) => $.usage_detail.output), value: composition.output },
    { key: "cache_read", label: t(($) => $.usage_detail.cache_read), value: composition.cacheRead },
    { key: "cache_write", label: t(($) => $.usage_detail.cache_write), value: composition.cacheWrite },
  ];
  return (
    <SectionFrame
      title={t(($) => $.workspace_detail.usage)}
      icon={<Coins aria-hidden="true" />}
      description={t(($) => $.workspace_detail.usage_hint)}
    >
      <VizKpis columns={2}>
        <VizKpi
          measure="workspace_usage_tokens"
          icon={<Brain aria-hidden="true" className={iconClass} />}
          label={t(($) => $.models_module.tokens)}
          value={summary === null ? <Unavailable /> : formatTokenCount(summary.tokens)}
        />
        <VizKpi
          measure="workspace_usage_cost"
          icon={<Coins aria-hidden="true" className={iconClass} />}
          label={t(($) => $.models_module.cost)}
          value={summary === null ? <Unavailable /> : formatUsd(summary.cost)}
        />
      </VizKpis>
      {summary === null ? (
        <div className="p-4"><Unavailable /></div>
      ) : models.length === 0 ? (
        <p className="viz-note p-4">{t(($) => $.models_module.empty)}</p>
      ) : (
        <>
          <VizKpis columns={4}>
            {compositionRows.map((item) => (
              <VizKpi
                key={item.key}
                measure={`workspace_usage_${item.key}`}
                label={`${t(($) => $.usage_detail.composition)} · ${item.label}`}
                value={formatTokenCount(item.value)}
                hint={shareText(item.value, composition.total)}
              />
            ))}
          </VizKpis>
          <div className="grid gap-4 border-t border-surface-border @4xl/plot:grid-cols-2">
            <UsageTrendChart daily={daily} timezone={timezone} />
            <div className="p-4">
              <ChartContainer config={config} className="h-56 w-full">
                <BarChart data={chartRows} layout="vertical" margin={{ left: 0, right: 16, top: 4, bottom: 0 }}>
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
            </div>
          </div>
          <div className="overflow-x-auto border-t border-surface-border">
            <table data-table="usage-models" className="w-full min-w-max border-collapse text-body">
              <thead>
                <tr className="border-b border-surface-border">
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-left text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.model)}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-left text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.provider)}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.input)}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.output)}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.cache_read)}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.cache_write)}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.total_tokens)}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.share)}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground">
                    {t(($) => $.usage_detail.cost)}
                  </th>
                </tr>
              </thead>
              <tbody>
                {models.map((model) => {
                  const tokens = modelTotalTokens(model);
                  return (
                    <tr
                      key={`${model.provider}\u0000${model.model}`}
                      data-model={model.model}
                      className="border-b border-surface-border transition-colors last:border-b-0 hover:bg-surface-hover"
                    >
                      <td className="whitespace-nowrap px-3 py-2.5 text-left font-medium">
                        {modelName(model) || t(($) => $.models_module.nameless)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-left text-muted-foreground">{model.provider || <MutedDash />}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{model.input_tokens.toLocaleString(locale)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{model.output_tokens.toLocaleString(locale)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{model.cache_read_tokens.toLocaleString(locale)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{model.cache_write_tokens.toLocaleString(locale)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{formatTokenCount(tokens)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{shareText(tokens, totalTokens)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{formatUsd(modelCost(model))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="border-t border-surface-border">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <h3 className="text-body font-medium">{t(($) => $.usage_detail.consumption)}</h3>
              <Segmented
                label={t(($) => $.usage_detail.consumption)}
                value={mode}
                onChange={setMode}
                options={[
                  { value: "agent", label: t(($) => $.usage_detail.by_agent) },
                  { value: "project", label: t(($) => $.usage_detail.by_project) },
                ]}
              />
            </div>
            <UsageBreakdownTable
              rows={breakdownRows}
              totalTokens={totalTokens}
              emptyLabel={
                mode === "agent"
                  ? t(($) => $.usage_detail.unnamed_agent)
                  : t(($) => $.usage_detail.no_project)
              }
              onEmpty={t(($) => $.usage_detail.empty)}
            />
          </div>
        </>
      )}
    </SectionFrame>
  );
}

/** A percentage share with one decimal when below 10%, "—" when the total is 0. */
function shareText(value: number, total: number): string {
  if (total <= 0) return "—";
  const pct = (value / total) * 100;
  return pct > 0 && pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

function UsageTrendChart({
  daily,
  timezone,
}: {
  daily: ReturnType<typeof foldUsageDaily>;
  timezone: string;
}) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const config = {
    tokens: { label: t(($) => $.models.tokens), color: "var(--chart-1)" },
  } satisfies ChartConfig;
  const rows = useMemo(
    () =>
      (daily ?? []).map((day) => ({
        date: day.date,
        label: formatActivityChartDay(day.date, locale),
        tokens: day.tokens,
      })),
    [daily, locale],
  );
  return (
    <div className="border-b border-surface-border p-4 @4xl/plot:border-b-0 @4xl/plot:border-e">
      <p className="mb-2 text-caption text-muted-foreground">
        {t(($) => $.usage_detail.trend)} · {t(($) => $.usage_detail.trend_hint, { timezone })}
      </p>
      {daily === null ? (
        <div className="flex h-56 items-center justify-center"><Unavailable /></div>
      ) : (
        <ChartContainer config={config} className="h-56 w-full">
          <BarChart data={rows} margin={{ left: 0, right: 0, top: 4, bottom: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
            <YAxis
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              width="auto"
              tickFormatter={(value: number) => formatTokenCount(value)}
            />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Bar dataKey="tokens" fill="var(--color-tokens)" radius={[3, 3, 0, 0]} />
          </BarChart>
        </ChartContainer>
      )}
    </div>
  );
}

function UsageBreakdownTable({
  rows,
  totalTokens,
  emptyLabel,
  onEmpty,
}: {
  rows: UsageBreakdownRow[] | null;
  totalTokens: number;
  emptyLabel: string;
  onEmpty: string;
}) {
  const { t } = useCompanyUsageT();
  if (rows === null) {
    return <div className="p-4"><Unavailable /></div>;
  }
  if (rows.length === 0) {
    return <p className="viz-note p-4">{onEmpty}</p>;
  }
  const head = "whitespace-nowrap px-3 py-2.5 text-left text-caption font-medium text-muted-foreground";
  const numHead = "whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-2.5 text-right tabular-nums";
  return (
    <div className="overflow-x-auto">
      <table data-table="usage-detail" className="w-full min-w-max border-collapse text-body">
        <thead>
          <tr className="border-b border-surface-border">
            <th scope="col" className={head}>{t(($) => $.usage_detail.name)}</th>
            <th scope="col" className={numHead}>{t(($) => $.usage_detail.total_tokens)}</th>
            <th scope="col" className={numHead}>{t(($) => $.usage_detail.share)}</th>
            <th scope="col" className={numHead}>{t(($) => $.usage_detail.cost)}</th>
            <th scope="col" className={head}>{t(($) => $.usage_detail.models_used)}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.key || "other"}
              data-usage-owner={row.key || "other"}
              className="border-b border-surface-border transition-colors last:border-b-0 hover:bg-surface-hover"
            >
              <td className="whitespace-nowrap px-3 py-2.5 text-left font-medium">{row.name || emptyLabel}</td>
              <td className={cell}>{formatTokenCount(row.tokens)}</td>
              <td className={cell}>{shareText(row.tokens, totalTokens)}</td>
              <td className={cell}>{formatUsd(row.cost)}</td>
              <td
                className="whitespace-nowrap px-3 py-2.5 text-left text-muted-foreground"
                title={row.models.map((model) => `${modelName(model)} ${formatTokenCount(modelTotalTokens(model))}`).join("\n")}
              >
                {row.models.slice(0, 3).map((model) => modelName(model)).join("、")}
                {row.models.length > 3 ? ` +${row.models.length - 3}` : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface MemberDetailRow {
  userId: string;
  userName: string;
  models: CompanyUsageModel[];
  tokens: number;
  cost: number;
  stat: CompanyWorkspaceMemberStat | null;
  code: CompanyWorkspaceMemberCode | null;
}

function percent(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100);
}

function MemberDetailSection({ workspace }: { workspace: CompanyUsageWorkspace }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  useCustomPricingStore((s) => s.pricings);
  const statsAvailable = workspace.member_stats !== null;
  const codeAvailable = workspace.member_code !== null;
  const modelsAvailable = workspace.member_models !== null;
  const rows = useMemo<MemberDetailRow[]>(() => {
    const summaries = foldMemberModels(workspace.member_models);
    const summaryByUser = new Map(summaries.map((summary) => [summary.userId, summary]));
    const statsByUser = new Map((workspace.member_stats ?? []).map((stat) => [stat.user_id, stat]));
    const codeByUser = new Map((workspace.member_code ?? []).map((code) => [code.user_id, code]));
    const userIds = new Set<string>([
      ...statsByUser.keys(),
      ...codeByUser.keys(),
      ...summaries.map((summary) => summary.userId),
    ]);
    const list: MemberDetailRow[] = [...userIds].map((userId) => {
      const summary = summaryByUser.get(userId);
      const stat = statsByUser.get(userId) ?? null;
      const code = codeByUser.get(userId) ?? null;
      return {
        userId,
        userName: stat?.user_name || summary?.userName || "",
        models: summary?.models ?? [],
        tokens: summary?.tokens ?? 0,
        cost: summary ? summary.models.reduce((sum, model) => sum + modelCost(model), 0) : 0,
        stat,
        code,
      };
    });
    list.sort((a, b) => {
      if (a.userId === "" && b.userId !== "") return 1;
      if (b.userId === "" && a.userId !== "") return -1;
      return (
        (b.stat?.issues_created ?? -1) - (a.stat?.issues_created ?? -1) ||
        b.tokens - a.tokens ||
        a.userName.localeCompare(b.userName)
      );
    });
    return list;
  }, [workspace.member_models, workspace.member_stats, workspace.member_code]);

  const head = "whitespace-nowrap px-3 py-2.5 text-left text-caption font-medium text-muted-foreground";
  const numHead = "whitespace-nowrap px-3 py-2.5 text-right text-caption font-medium text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-2.5 text-right tabular-nums";
  const leftCell = "whitespace-nowrap px-3 py-2.5 text-left";
  const stickyCell = "sticky left-0 z-10 border-r border-surface-border bg-surface px-3 py-2.5 text-left";

  const statNumber = (row: MemberDetailRow, pick: (stat: CompanyWorkspaceMemberStat) => number): ReactNode => {
    if (!statsAvailable) return <Unavailable />;
    if (!row.stat) return <MutedDash />;
    return pick(row.stat).toLocaleString(locale);
  };
  const codeNumber = (row: MemberDetailRow, pick: (code: CompanyWorkspaceMemberCode) => number): ReactNode => {
    if (!codeAvailable) return <Unavailable />;
    return (row.code ? pick(row.code) : 0).toLocaleString(locale);
  };
  const noData = rows.length === 0;

  return (
    <SectionFrame
      title={t(($) => $.workspace_detail.members)}
      icon={<Users aria-hidden="true" />}
      description={t(($) => $.workspace_detail.members_hint)}
    >
      {noData ? (
        workspace.member_stats === null && workspace.member_models === null && workspace.member_code === null
          ? <div className="p-4"><Unavailable /></div>
          : <p className="viz-note p-4">{t(($) => $.member_detail.empty)}</p>
      ) : (
        <div className="overflow-x-auto">
          <table data-table="member-detail" className="w-full min-w-max border-collapse text-body">
            <thead>
              <tr className="border-b border-surface-border">
                <th scope="col" className="sticky left-0 z-20 border-r border-surface-border bg-surface px-3 py-2.5 text-left text-caption font-medium text-muted-foreground">
                  {t(($) => $.models_module.member)}
                </th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.created)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.completed)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.done)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.priority_score)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.priority_score_completed)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.completion)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.comments)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.runs)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.tokens)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.cost)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.commits)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.code)}</th>
                <th scope="col" className={numHead}>{t(($) => $.member_detail.code_repos)}</th>
                <th scope="col" className={head}>{t(($) => $.models_module.used_models)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const displayName = row.userId
                  ? row.userName || t(($) => $.models_module.nameless)
                  : t(($) => $.models_module.unattributed);
                const completionRate = row.stat ? percent(row.stat.issues_done, row.stat.issues_created) : null;
                const runSuccess = row.stat ? percent(row.stat.runs_succeeded, row.stat.runs_succeeded + row.stat.runs_failed) : null;
                return (
                  <tr
                    key={row.userId || "unattributed"}
                    data-member={row.userId || "unattributed"}
                    className="border-b border-surface-border transition-colors last:border-b-0 hover:bg-surface-hover"
                  >
                    <td className={stickyCell}>
                      <span className="flex items-center gap-2">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-brand/10 px-1 text-caption font-medium tabular-nums text-brand">
                          {row.userId ? `#${index + 1}` : "—"}
                        </span>
                        <span
                          aria-hidden="true"
                          className={cn(
                            "flex size-7 shrink-0 items-center justify-center rounded-full text-caption font-medium",
                            row.userId ? "bg-brand/10 text-brand" : "bg-muted text-muted-foreground",
                          )}
                        >
                          {displayName.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="truncate font-medium">{displayName}</span>
                      </span>
                    </td>
                    <td className={cell}>{statNumber(row, (stat) => stat.issues_created)}</td>
                    <td className={cell}>{statNumber(row, (stat) => stat.issues_completed)}</td>
                    <td className={cell}>{statNumber(row, (stat) => stat.issues_done)}</td>
                    <td className={cell}>{statNumber(row, (stat) => stat.priority_score)}</td>
                    <td className={cell}>{statNumber(row, (stat) => stat.priority_score_completed)}</td>
                    <td className={cell}>
                      {!statsAvailable ? <Unavailable /> : !row.stat ? <MutedDash /> : (
                        <span className="inline-flex items-center gap-2">
                          <span className="block h-1.5 w-16 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                            {completionRate === null ? null : (
                              <span className="block h-full rounded-full bg-brand" style={{ width: `${completionRate}%` }} />
                            )}
                          </span>
                          <RateValue numerator={row.stat.issues_done} denominator={row.stat.issues_created} />
                        </span>
                      )}
                    </td>
                    <td className={cell}>{statNumber(row, (stat) => stat.comments)}</td>
                    <td className={cell}>
                      {!statsAvailable ? <Unavailable /> : !row.stat ? <MutedDash /> : (
                        <span className="inline-flex items-baseline gap-1">
                          <span>{row.stat.runs.toLocaleString(locale)}</span>
                          {row.stat.runs > 0 ? (
                            <span className="text-caption text-muted-foreground">
                              {runSuccess === null
                                ? t(($) => $.no_rate)
                                : t(($) => $.member_detail.success_short, { pct: runSuccess })}
                            </span>
                          ) : null}
                        </span>
                      )}
                    </td>
                    <td className={cell}>{modelsAvailable ? formatTokenCount(row.tokens) : <Unavailable />}</td>
                    <td className={cell}>{modelsAvailable ? formatUsd(row.cost) : <Unavailable />}</td>
                    <td className={cell}>{codeNumber(row, (code) => code.commits)}</td>
                    <td className={cell}>
                      {!codeAvailable ? <Unavailable /> : (
                        <span>
                          <span className="text-brand">+{(row.code?.additions ?? 0).toLocaleString(locale)}</span>{" "}
                          <span className="text-muted-foreground">−{(row.code?.deletions ?? 0).toLocaleString(locale)}</span>
                        </span>
                      )}
                    </td>
                    <td className={cell}>{codeNumber(row, (code) => code.repositories)}</td>
                    <td
                      className={cn(leftCell, "text-muted-foreground")}
                      title={row.models.map((model) => `${modelName(model)} ${formatTokenCount(modelTotalTokens(model))}`).join("\n")}
                    >
                      {!modelsAvailable ? <Unavailable /> : row.models.length === 0 ? <MutedDash /> : (
                        <>
                          {row.models.slice(0, 3).map((model) => modelName(model)).join("、")}
                          {row.models.length > 3 ? ` +${row.models.length - 3}` : ""}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </SectionFrame>
  );
}
