"use client";

import { useMemo, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import {
  Activity,
  Bot,
  Brain,
  CheckCircle2,
  ChevronRight,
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
import { foldMemberModels, modelName, modelTotalTokens } from "./company-usage-model";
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
 * The four sections mirror the delivery board's overview: project progress,
 * task trend, cost and usage, and the member detail table.
 */
export function WorkspaceDetail({
  data,
  workspace,
  timezone,
  onHome,
}: {
  data: CompanyMemberActivity;
  workspace: CompanyUsageWorkspace;
  timezone: string;
  onHome: () => void;
}) {
  const { t } = useCompanyUsageT();
  const name = workspace.name || workspace.slug;
  return (
    <div data-workspace-detail={workspace.slug || workspace.id} className="space-y-4">
      <nav aria-label={t(($) => $.breadcrumb)} data-breadcrumb="" className="flex min-w-0 flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={onHome}
          className="rounded-md px-1.5 py-0.5 text-body text-muted-foreground outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          {t(($) => $.title)}
        </button>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span aria-current="page" className="min-w-0 truncate text-body font-medium" title={name}>
          {name}
        </span>
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WorkspaceName row={workspace} isAdminWorkspace={workspace.id === data.admin_workspace.id} />
        <span className="text-caption text-muted-foreground">
          {t(($) => $.workspace_detail.period, { days: data.days, timezone })}
        </span>
      </div>
      <ProjectOverviewSection workspace={workspace} />
      <div className="grid gap-4 @4xl/overview:grid-cols-2">
        <TaskTrendSection workspace={workspace} />
        <UsageSection workspace={workspace} />
      </div>
      <MemberDetailSection workspace={workspace} />
    </div>
  );
}

function ProjectOverviewSection({ workspace }: { workspace: CompanyUsageWorkspace }) {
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

function UsageSection({ workspace }: { workspace: CompanyUsageWorkspace }) {
  const { t } = useCompanyUsageT();
  // Rates depend on custom pricing: subscribing re-renders when one is saved.
  useCustomPricingStore((s) => s.pricings);
  const summary = workspaceModelSummary(workspace.models);
  const models = useMemo(
    () => (workspace.models === null ? [] : [...workspace.models].sort((a, b) => modelTotalTokens(b) - modelTotalTokens(a))),
    [workspace.models],
  );
  const config = {
    tokens: { label: t(($) => $.models.tokens), color: "var(--chart-1)" },
  } satisfies ChartConfig;
  const chartRows = useMemo(
    () => models.slice(0, 8).map((model) => ({ name: modelName(model), tokens: modelTotalTokens(model) })),
    [models],
  );
  const totalTokens = summary?.tokens ?? 0;
  return (
    <SectionFrame
      title={t(($) => $.workspace_detail.usage)}
      icon={<Coins aria-hidden="true" />}
      description={t(($) => $.workspace_detail.usage_hint)}
    >
      <VizKpis columns={2}>
        <VizKpi
          icon={<Brain aria-hidden="true" className={iconClass} />}
          label={t(($) => $.models_module.tokens)}
          value={summary === null ? <Unavailable /> : formatTokenCount(summary.tokens)}
        />
        <VizKpi
          icon={<Coins aria-hidden="true" className={iconClass} />}
          label={t(($) => $.models_module.cost)}
          value={summary === null ? <Unavailable /> : formatUsd(summary.cost)}
        />
      </VizKpis>
      {summary === null ? (
        <div className="p-4"><Unavailable /></div>
      ) : models.length === 0 ? (
        <p className="viz-note p-4">{t(($) => $.models_module.empty)}</p>
      ) : totalTokens > 0 ? (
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
      ) : null}
    </SectionFrame>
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
