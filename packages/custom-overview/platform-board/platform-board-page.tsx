"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Bot,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Coins,
  Layers,
  Shield,
  TriangleAlert,
  Users,
} from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { ApiError } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import {
  SCOPE_ALL,
  SCOPE_MINE,
  type CompanyFilter,
  type CompanyMemberActivity,
  type CompanyUsageModel,
  type CompanyUsageProjectRow,
  type CompanyUsageWorkspace,
} from "@multica/core/company-usage";
import { BoardAccordionSection } from "@multica/views/boards/board-accordion-section";
import { BoardLiveSync } from "@multica/views/boards/board-live-sync";
import { useLocale } from "@multica/views/i18n";
import { CollectionPageState } from "@multica/views/layout/collection-page";
import { PageHeader } from "@multica/views/layout/page-header";
import { useNavigation } from "@multica/views/navigation";
import { useViewingTimezone } from "@multica/views/common/use-viewing-timezone";
import { formatTokenCount } from "@multica/views/common/format-token-count";
import { cn } from "@multica/ui/lib/utils";
import { usePlatformBoardT } from "./i18n";
import {
  COMPANY_FILTER_OPTIONS,
  MODEL_LIMIT,
  PLATFORM_BOARD_AUTO_REFRESH_MS,
  PLATFORM_BOARD_PERIODS,
  RANK_LIMIT,
  SECTION_LIMIT,
  activePercent,
  attentionSummary,
  buildPreviousTrend,
  buildTrend,
  cacheHitRatePercent,
  changeOf,
  codeLinesText,
  codeRowState,
  completionRate,
  costPerMillionNonCache,
  daysUntil,
  formatLineCount,
  formatPercent1,
  formatUsdGrouped,
  modelCounts,
  agentUsageRows,
  memberDetailRows,
  modelCost,
  modelDetailRows,
  modelShares,
  modelTotalTokens,
  nonCacheTokens,
  personUsageRows,
  projectUsageRows,
  projectProgress,
  projectSummary,
  rateChangeOf,
  runSuccessRate,
  shortDate,
  sortCodeWorkspaceRows,
  sortWorkspacesByMembers,
  splitMemberDetailRows,
  splitTop,
  tokenComposition,
  topLineWorkspace,
  totalModelCost,
  totalModelTokens,
  usageDailyRows,
  usdFromTicks,
  ownerDisplayName,
  workspaceCompany,
  workspaceMatchesCompany,
  workspaceName,
  workspaceTitle,
  workspaceTaskOutcome,
  workspaceUsageMembers,
  type PersonModelUsage,
  type PlatformBoardParams,
  type PlatformBoardPeriod,
  type TaskOutcomeMix,
  type TrendKey,
} from "./platform-board-model";
import {
  AgentRunsChart,
  TREND_COLORS,
  TaskCompletionChart,
  TrendChart,
  UsageTrendChart,
} from "./platform-board-charts";
import { platformBoardOptions } from "./queries";
import { usePlatformBoardAccess } from "./use-platform-board-access";
import { CostHelpTip } from "../reference-rates";

type SectionId = "activity" | "members" | "agents" | "tasks" | "projects" | "models" | "code";
type AggregateKey = "tasks" | "models" | "members";

/** The model accordion's usage panel: by workspace, by person, by agent, by project. */
type UsageTab = "workspace" | "person" | "agent" | "project";
const USAGE_TABS: readonly UsageTab[] = ["workspace", "person", "agent", "project"];

// Categorical palette for the token composition: four distinct hues instead of
// the single-hue chart ramp (whose lower steps fall under the 3:1 graphic floor).
const COMPOSITION_COLORS = {
  input: "var(--chart-cat-1)",
  output: "var(--chart-cat-3)",
  cacheRead: "var(--chart-cat-2)",
  cacheWrite: "var(--chart-cat-4)",
} as const;

const DEFAULT_PARAMS: PlatformBoardParams = { days: 1, company: "all", scope: SCOPE_ALL };

/**
 * Platform management board (VTX-380): the usage of every workspace the
 * viewer may see, folded into one page. Every workspace member may open it;
 * platform administrators see every workspace, everyone else only the current
 * workspace (VTX-586).
 */
export function PlatformBoardPage() {
  const { t } = usePlatformBoardT();
  const locale = useLocale();
  const wsId = useWorkspaceId() ?? "";
  const timezone = useViewingTimezone();
  const navigation = useNavigation();
  const paths = useWorkspacePaths();
  const access = usePlatformBoardAccess();

  const [params, setParams] = useState<PlatformBoardParams>(DEFAULT_PARAMS);
  const [solo, setSolo] = useState<TrendKey | null>(null);
  const [openSection, setOpenSection] = useState<SectionId | null>("activity");
  const [expandedRank, setExpandedRank] = useState(false);
  const [openRowId, setOpenRowId] = useState<string | null>(null);
  const [selectedModelWorkspace, setSelectedModelWorkspace] = useState<string | null>(null);
  const [expandedAggregates, setExpandedAggregates] = useState<Record<AggregateKey, boolean>>({
    tasks: false,
    models: false,
    members: false,
  });
  const toggleAggregate = useCallback((key: AggregateKey) => {
    setExpandedAggregates((current) => ({ ...current, [key]: !current[key] }));
  }, []);
  const [catalog, setCatalog] = useState<Record<string, CompanyUsageWorkspace[]>>({});

  useEffect(() => {
    if (access.ready && !access.allowed) {
      navigation.replace(paths.boards());
    }
  }, [access.ready, access.allowed, navigation, paths]);

  // A non-administrator only ever sees the workspace of the request, so the
  // cross-workspace company and scope filters are hidden and pinned to it.
  const effectiveParams = access.isAdmin
    ? params
    : { ...params, company: "all" as CompanyFilter, scope: wsId };
  const query = useQuery({
    ...platformBoardOptions(wsId, { ...effectiveParams, tz: timezone }),
    enabled: access.allowed && access.ready && !!wsId,
  });

  const data = query.data;
  useEffect(() => {
    if (data && data.scope === SCOPE_ALL) {
      setCatalog((previous) => ({ ...previous, [data.company]: data.workspaces }));
    }
  }, [data]);
  const scopeWorkspaces = useMemo(() => {
    const source = catalog[params.company] ?? (data?.scope === SCOPE_ALL ? data?.workspaces ?? [] : data?.workspaces ?? []);
    return sortWorkspacesByMembers(source.filter((row) => workspaceMatchesCompany(row, params.company)));
  }, [catalog, params.company, data]);
  const companyRows = useMemo(() => {
    if (!data) return [];
    const rows = data.company === params.company
      ? data.workspaces
      : data.workspaces.filter((row) => workspaceMatchesCompany(row, params.company));
    return sortWorkspacesByMembers(rows);
  }, [data, params.company]);

  const { refetch } = query;
  const refresh = useCallback(() => {
    void refetch();
  }, [refetch]);

  // Toggling a section in a single-open accordion can close another section
  // above the clicked header, which would make the whole page jump. Record the
  // clicked header's viewport offset and restore it after the layout changes,
  // before the browser paints.
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingAnchorRef = useRef<{ id: SectionId; top: number } | null>(null);
  const toggleSection = useCallback((id: SectionId) => {
    const container = scrollRef.current;
    if (container) {
      const trigger = container.querySelector<HTMLElement>(`[data-testid="section-toggle-${id}"]`);
      if (trigger) pendingAnchorRef.current = { id, top: trigger.getBoundingClientRect().top };
    }
    setOpenSection((current) => (current === id ? null : id));
  }, []);
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    if (!anchor) return;
    const container = scrollRef.current;
    if (!container) return;
    const trigger = container.querySelector<HTMLElement>(`[data-testid="section-toggle-${anchor.id}"]`);
    if (!trigger) return;
    const delta = trigger.getBoundingClientRect().top - anchor.top;
    if (delta !== 0) container.scrollTop += delta;
  }, [openSection]);

  const header = (
    <PageHeader>
      <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <h1 className="flex min-w-0 items-center gap-2 text-body font-medium">
          <Shield aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{t(($) => $.title)}</span>
        </h1>
        {data ? (
          <span className="truncate text-caption text-muted-foreground" data-testid="scope-line">
            {access.isAdmin
              ? t(($) => $.scope_line, { n: data.totals.workspaces })
              : t(($) => $.scope_line_workspace, {
                  name: data.workspaces[0]?.name ?? t(($) => $.unnamed_workspace),
                })}
          </span>
        ) : null}
        {access.allowed && data ? (
          <BoardLiveSync
            variant="platform"
            layout="title"
            updatedAt={query.dataUpdatedAt}
            syncing={query.isFetching}
            onRefresh={refresh}
            intervalMs={PLATFORM_BOARD_AUTO_REFRESH_MS}
          />
        ) : null}
      </div>
    </PageHeader>
  );

  if (!access.allowed || !access.ready) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {header}
        <div className="flex flex-1 items-center justify-center">
          <Skeleton className="h-24 w-64 rounded-lg" />
        </div>
      </div>
    );
  }

  let body: ReactNode;
  if (query.isPending) {
    body = <PlatformBoardLoading />;
  } else if (query.isError && !(query.error instanceof ApiError && query.error.status === 403)) {
    body = (
      <div data-testid="board-error">
        <CollectionPageState
          role="alert"
          icon={Shield}
          title={t(($) => $.error_title)}
          description={t(($) => $.error_description)}
          actions={
            <Button variant="outline" size="sm" data-testid="board-retry" onClick={() => void query.refetch()}>
              {t(($) => $.retry)}
            </Button>
          }
        />
      </div>
    );
  } else if (query.isError || !data) {
    body = (
      <div data-testid="board-error">
        <CollectionPageState icon={Shield} title={t(($) => $.error_title)} />
      </div>
    );
  } else if (data.workspaces.length === 0) {
    body = (
      <div data-testid="board-empty">
        <CollectionPageState
          icon={Building2}
          title={t(($) => $.empty_title)}
          description={t(($) => $.empty_description)}
        />
      </div>
    );
  } else {
    body = (
      <PlatformBoardReport
        data={data}
        rows={companyRows}
        locale={locale}
        showCompany={params.company === "all"}
        solo={solo}
        onSolo={setSolo}
        openSection={openSection}
        onToggleSection={toggleSection}
        expandedRank={expandedRank}
        onExpandedRank={setExpandedRank}
        openRowId={openRowId}
        onOpenRow={(id) => setOpenRowId((current) => (current === id ? null : id))}
        selectedModelWorkspace={selectedModelWorkspace}
        onSelectModelWorkspace={setSelectedModelWorkspace}
        expandedAggregates={expandedAggregates}
        onToggleAggregate={toggleAggregate}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      <div ref={scrollRef} data-testid="board-scroll" className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div data-testid="board-content" className="flex w-full flex-col gap-3 p-5">
          {!query.isPending && data ? (
            <div className="flex flex-wrap items-center gap-2" data-testid="board-controls">
              {access.isAdmin ? (
                <>
                  <CompanyControl
                    value={params.company}
                    onChange={(company) => {
                      const nextScope =
                        params.scope !== SCOPE_ALL && params.scope !== SCOPE_MINE
                          ? (() => {
                              const target = data.workspaces.find((row) => row.id === params.scope);
                              return target && workspaceMatchesCompany(target, company) ? params.scope : SCOPE_ALL;
                            })()
                          : params.scope;
                      setParams({ ...params, company, scope: nextScope });
                    }}
                  />
                  <ScopeControl
                    value={params.scope}
                    workspaces={scopeWorkspaces}
                    onChange={(scope) => setParams({ ...params, scope })}
                  />
                </>
              ) : null}
              <PeriodControl
                value={params.days}
                onChange={(days) => setParams({ ...params, days })}
              />
            </div>
          ) : null}
          {body}
        </div>
      </div>
    </div>
  );
}

function PlatformBoardLoading() {
  const { t } = usePlatformBoardT();
  return (
    <div className="space-y-3" role="status" aria-label={t(($) => $.loading)} data-testid="board-loading">
      <Skeleton className="h-20 rounded-lg" />
      <Skeleton className="h-56 rounded-lg" />
      <Skeleton className="h-12 rounded-lg" />
      <Skeleton className="h-12 rounded-lg" />
    </div>
  );
}

function CompanyControl({
  value,
  onChange,
}: {
  value: CompanyFilter;
  onChange: (company: CompanyFilter) => void;
}) {
  const { t } = usePlatformBoardT();
  const items = COMPANY_FILTER_OPTIONS.map((option) => ({
    value: option,
    label: t(($) => $.companies[option]),
  }));
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
      items={items}
    >
      <SelectTrigger
        size="sm"
        className="h-8 min-w-0 gap-1.5"
        aria-label={t(($) => $.controls.company_label)}
        data-testid="company-select"
      >
        <Building2 aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="text-muted-foreground">{t(($) => $.controls.company_label)}</span>
        <SelectValue>
          {(selected) => (
            <span className="font-medium text-foreground">
              {items.find((item) => item.value === selected)?.label ?? ""}
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} side="bottom" width="content">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ScopeControl({
  value,
  workspaces,
  onChange,
}: {
  value: string;
  workspaces: readonly CompanyUsageWorkspace[];
  onChange: (scope: string) => void;
}) {
  const { t } = usePlatformBoardT();
  const quickItems = [
    { value: SCOPE_ALL, label: t(($) => $.controls.scope_all) },
    { value: SCOPE_MINE, label: t(($) => $.controls.scope_mine) },
  ];
  const workspaceItems = workspaces.map((workspace) => ({
    value: workspace.id,
    label: workspace.name || workspace.slug,
    company: workspaceCompany(workspace),
  }));
  const items = [
    ...quickItems,
    ...workspaceItems.map(({ value: id, label }) => ({ value: id, label })),
  ];
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
      items={items}
    >
      <SelectTrigger
        size="sm"
        className="h-8 min-w-0 max-w-72 gap-1.5"
        aria-label={t(($) => $.controls.scope_label)}
        data-testid="scope-select"
      >
        <Layers aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 text-muted-foreground">{t(($) => $.controls.scope_label)}</span>
        <SelectValue className="min-w-0">
          {(selected) => {
            const label = items.find((item) => item.value === selected)?.label ?? "";
            return (
              <span className="min-w-0 truncate font-medium text-foreground" title={label}>
                {label}
              </span>
            );
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} side="bottom" width="content">
        {quickItems.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
        {workspaceItems.length > 0 ? (
          <SelectGroup>
            <SelectLabel>{t(($) => $.controls.scope_workspace)}</SelectLabel>
            {workspaceItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate" title={item.label}>
                    {item.label}
                  </span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {t(($) => $.company_tags[item.company])}
                  </span>
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        ) : null}
      </SelectContent>
    </Select>
  );
}

function PeriodControl({
  value,
  onChange,
}: {
  value: PlatformBoardPeriod;
  onChange: (days: PlatformBoardPeriod) => void;
}) {
  const { t } = usePlatformBoardT();
  return (
    <div
      role="group"
      aria-label={t(($) => $.controls.period_label)}
      className="inline-flex rounded-md bg-muted p-0.5"
    >
      {PLATFORM_BOARD_PERIODS.map((days) => (
        <button
          key={days}
          type="button"
          aria-pressed={value === days}
          data-testid={`period-${days}`}
          onClick={() => onChange(days)}
          className={cn(
            "h-7 rounded-sm px-2.5 text-caption transition-colors outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
            value === days
              ? "bg-card font-medium text-foreground shadow-surface"
              : "text-muted-foreground",
          )}
        >
          {days === 1
            ? t(($) => $.controls.period_today)
            : days === 7
              ? t(($) => $.controls.period_7)
              : days === 90
                ? t(($) => $.controls.period_90)
                : t(($) => $.controls.period_30)}
        </button>
      ))}
    </div>
  );
}

/**
 * The board's `?` help affordance. Uses the shared Tooltip (dark surface,
 * hover/focus) rather than the native `title` attribute so every board's
 * help icon looks the same; the trigger styling matches BoardHelpTooltip.
 */
function HelpTip({ text }: { text: string }) {
  return (
    <Tooltip disableHoverablePopup={false}>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={text}
            data-testid="help-tip"
            className="inline-flex size-5 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <CircleHelp aria-hidden="true" className="size-3.5" />
          </button>
        }
      />
      <TooltipContent side="top" align="start" className="max-w-xs text-left text-caption">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

interface ReportProps {
  data: CompanyMemberActivity;
  rows: readonly CompanyUsageWorkspace[];
  locale: string;
  showCompany: boolean;
  solo: TrendKey | null;
  onSolo: (key: TrendKey | null) => void;
  openSection: SectionId | null;
  onToggleSection: (id: SectionId) => void;
  expandedRank: boolean;
  onExpandedRank: (expanded: boolean) => void;
  openRowId: string | null;
  onOpenRow: (id: string) => void;
  selectedModelWorkspace: string | null;
  onSelectModelWorkspace: (id: string) => void;
  expandedAggregates: Record<AggregateKey, boolean>;
  onToggleAggregate: (key: AggregateKey) => void;
}

function PlatformBoardReport({
  data,
  rows,
  locale,
  showCompany,
  solo,
  onSolo,
  openSection,
  onToggleSection,
  expandedRank,
  onExpandedRank,
  openRowId,
  onOpenRow,
  selectedModelWorkspace,
  onSelectModelWorkspace,
  expandedAggregates,
  onToggleAggregate,
}: ReportProps) {
  const { t } = usePlatformBoardT();
  const trend = useMemo(() => buildTrend(data), [data]);
  const previousTrend = useMemo(() => buildPreviousTrend(data), [data]);
  const comparison = data.comparison;
  const summary = useMemo(() => projectSummary(data.project_rows), [data.project_rows]);

  const formatNumber = (value: number | null | undefined): string =>
    value === null || value === undefined ? t(($) => $.unavailable) : value.toLocaleString(locale);

  const formatDelta = (delta: number | null, format: (value: number) => string): string => {
    if (delta === null) return t(($) => $.no_rate);
    if (delta === 0) return format(0);
    const sign = delta > 0 ? "+" : "−";
    return `${sign}${format(Math.abs(delta))}`;
  };

  const activeMembers = data.totals.active_members;
  const rate = completionRate(data.tasks);
  const success = runSuccessRate(data.agents);
  const cost = totalModelCost(data.models);
  const unitCost = costPerMillionNonCache(cost, data.models === null ? null : tokenComposition(data.models));
  const previousCost = usdFromTicks(comparison?.cost_usd_ticks);
  const blocked = data.tasks.blocked;
  const attention = attentionSummary({
    blocked,
    runsFailed: data.agents.runs_failed,
    atRisk: summary.atRisk,
    previousBlocked: comparison?.blocked_tasks,
    previousRunsFailed:
      comparison && comparison.runs !== null && comparison.runs_succeeded !== null
        ? comparison.runs - comparison.runs_succeeded
        : null,
  });
  const previousRate = comparison
    ? completionRate({ created: comparison.tasks_created, done: comparison.tasks_completed })
    : null;
  const previousSuccess = comparison
    ? runSuccessRate({ runs_succeeded: comparison.runs_succeeded, runs_failed: comparison.runs === null || comparison.runs_succeeded === null ? null : comparison.runs - comparison.runs_succeeded })
    : null;

  return (
    <>
      <dl
        className="grid grid-cols-1 overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-2 xl:grid-cols-5"
        data-testid="kpi-band"
      >
        <KpiCell
          icon={<Users aria-hidden="true" className="size-3.5" />}
          label={t(($) => $.kpi.active_members)}
          value={formatNumber(activeMembers)}
          detail={t(($) => $.kpi.of_members, { n: data.totals.members.toLocaleString(locale) })}
          sub={t(($) => $.kpi.vs_previous, {
            delta: formatDelta(changeOf(activeMembers, comparison?.active_members), (v) => v.toLocaleString(locale)),
          })}
          testId="kpi-active-members"
        />
        <KpiCell
          icon={<CheckCircle2 aria-hidden="true" className="size-3.5" />}
          label={t(($) => $.kpi.completion_rate)}
          value={rate === null ? t(($) => $.unavailable) : `${Math.round(rate * 100)}`}
          detail={rate === null ? "" : "%"}
          sub={t(($) => $.kpi.created_and_done, {
            created: formatNumber(data.tasks.created),
            done: formatNumber(data.tasks.done),
          })}
          extra={t(($) => $.kpi.vs_previous, {
            delta: formatDelta(rateChangeOf(rate, previousRate), (v) => `${Math.round(v)}%`),
          })}
          testId="kpi-completion-rate"
        />
        <KpiCell
          icon={<Bot aria-hidden="true" className="size-3.5" />}
          label={t(($) => $.kpi.run_success_rate)}
          value={success === null ? t(($) => $.unavailable) : `${Math.round(success * 100)}`}
          detail={success === null ? "" : "%"}
          sub={t(($) => $.kpi.runs_count, { n: formatNumber(data.agents.runs) })}
          extra={t(($) => $.kpi.vs_previous, {
            delta: formatDelta(rateChangeOf(success, previousSuccess), (v) => `${Math.round(v)}%`),
          })}
          testId="kpi-run-success-rate"
        />
        <KpiCell
          icon={<Coins aria-hidden="true" className="size-3.5" />}
          label={t(($) => $.kpi.cost)}
          help={t(($) => $.kpi.cost_help)}
          rateHelp
          value={cost === null ? t(($) => $.unavailable) : formatUsdGrouped(cost)}
          sub={
            unitCost === null
              ? t(($) => $.no_rate)
              : t(($) => $.kpi.cost_per_million, { cost: formatUsdGrouped(unitCost) })
          }
          extra={t(($) => $.kpi.vs_previous, {
            delta: formatDelta(
              changeOf(cost, previousCost),
              (v) => formatUsdGrouped(v),
            ),
          })}
          testId="kpi-cost"
        />
        <KpiCell
          icon={<TriangleAlert aria-hidden="true" className="size-3.5" />}
          label={t(($) => $.kpi.attention)}
          value={formatNumber(attention.value)}
          detail={t(($) => $.kpi.attention_source[attention.source])}
          sub={t(($) => $.kpi.attention_detail, {
            failed: formatNumber(data.agents.runs_failed),
            risk: summary.atRisk.toLocaleString(locale),
          })}
          extra={t(($) => $.kpi.vs_previous, {
            delta: formatDelta(changeOf(attention.value, attention.previous), (v) => v.toLocaleString(locale)),
          })}
          warn={(blocked ?? 0) > 0}
          testId="kpi-attention"
        />
      </dl>

      <section className="rounded-lg border border-border bg-card" data-testid="trend-card">
        <div className="px-4 pt-4">
          <h2 className="text-body font-medium">{t(($) => $.trend.title)}</h2>
          <p className="mt-0.5 text-caption text-muted-foreground" data-testid="trend-note">
            {solo
              ? t(($) => $.trend.note_solo, {
                  label: t(($) => $.trend.dimensions[solo]),
                  unit: t(($) => $.trend.units[solo]),
                })
              : t(($) => $.trend.note_multi)}
          </p>
        </div>
        <div
          className="flex flex-wrap gap-2 px-4 pt-2"
          role="group"
          aria-label={t(($) => $.trend.legend_label)}
          data-testid="trend-legend"
        >
          {(["members", "created", "completed", "commits"] as const).map((key) => {
            const on = solo === null || solo === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                data-testid={`trend-legend-${key}`}
                onClick={() => onSolo(solo === key ? null : key)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-caption transition-colors outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
                  on
                    ? "border-border bg-surface-selected font-medium text-foreground"
                    : "border-input text-muted-foreground hover:text-foreground",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn("size-2 rounded-full", !on && "opacity-35")}
                  style={{ background: TREND_COLORS[key] }}
                />
                {t(($) => $.trend.dimensions[key])}
              </button>
            );
          })}
        </div>
        <div className="px-3 pb-3 pt-1">
          <TrendChart current={trend} previous={previousTrend} solo={solo} />
        </div>
      </section>

      <BoardAccordionSection
        testId="activity"
        title={t(($) => $.activity.title)}
        highlight={t(($) => $.activity.highlight, {
          chats: formatNumber(data.totals.chats_started),
          messages: formatNumber(data.totals.messages_sent),
          issues: formatNumber(data.totals.issues_created),
          comments: formatNumber(data.totals.comments),
        })}
        open={openSection === "activity"}
        onOpenChange={() => onToggleSection("activity")}
        contentClassName="px-4 pb-4 pt-3"
      >
        <ActivityRanking
          data={data}
          rows={rows}
          locale={locale}
          showCompany={showCompany}
          expanded={expandedRank}
          onExpanded={onExpandedRank}
          openRowId={openRowId}
          onOpenRow={onOpenRow}
        />
        <p className="mt-2 text-caption text-muted-foreground" data-testid="activity-footnote">
          {t(($) => $.as_of, { time: data.generated_at, timezone: data.timezone })}
          {" · "}
          {t(($) => $.partial_note)}
        </p>
      </BoardAccordionSection>

      <BoardAccordionSection
        testId="agents"
        title={t(($) => $.agents.title)}
        highlight={t(($) => $.agents.highlight, {
          agents: formatNumber(data.agents.total),
          runs: formatNumber(data.agents.runs),
          rate: success === null ? t(($) => $.no_rate) : `${Math.round(success * 100)}%`,
          failed: formatNumber(data.agents.runs_failed),
        })}
        open={openSection === "agents"}
        onOpenChange={() => onToggleSection("agents")}
        contentClassName="px-4 pb-4 pt-3"
        hideHighlightWhenOpen
      >
        <AgentsBody data={data} rows={rows} locale={locale} showCompany={showCompany} />
      </BoardAccordionSection>

      <BoardAccordionSection
        testId="tasks"
        title={t(($) => $.tasks.title)}
        highlight={t(($) => $.tasks.highlight, {
          created: formatNumber(data.tasks.created),
          done: formatNumber(data.tasks.done),
          rate: rate === null ? t(($) => $.no_rate) : `${Math.round(rate * 100)}%`,
          blocked: formatNumber(blocked),
        })}
        open={openSection === "tasks"}
        onOpenChange={() => onToggleSection("tasks")}
        contentClassName="px-4 pb-4 pt-3"
        hideHighlightWhenOpen
      >
        <TasksBody
          data={data}
          rows={rows}
          trend={trend}
          locale={locale}
          showCompany={showCompany}
          expanded={expandedAggregates.tasks}
          onToggleExpanded={() => onToggleAggregate("tasks")}
        />
      </BoardAccordionSection>

      <BoardAccordionSection
        testId="projects"
        title={t(($) => $.projects.title)}
        highlight={t(($) => $.projects.highlight, {
          total: summary.total.toLocaleString(locale),
          active: summary.active.toLocaleString(locale),
          completed: summary.completed.toLocaleString(locale),
        })}
        open={openSection === "projects"}
        onOpenChange={() => onToggleSection("projects")}
        contentClassName="px-4 pb-4 pt-3"
        hideHighlightWhenOpen
      >
        <ProjectsBody data={data} summary={summary} locale={locale} showCompany={showCompany} />
      </BoardAccordionSection>

      <BoardAccordionSection
        testId="models"
        title={t(($) => $.models.title)}
        highlight={t(($) => $.models.highlight, {
          models: data.models === null ? t(($) => $.unavailable) : modelCounts(data.models).models.toLocaleString(locale),
          tokens:
            data.models === null
              ? t(($) => $.unavailable)
              : formatTokenCount(nonCacheTokens(tokenComposition(data.models))),
          cost: cost === null ? t(($) => $.unavailable) : formatUsdGrouped(cost),
        })}
        open={openSection === "models"}
        onOpenChange={() => onToggleSection("models")}
        contentClassName="px-4 pb-4 pt-3"
        hideHighlightWhenOpen
      >
        <ModelsBody
          data={data}
          rows={rows}
          locale={locale}
          showCompany={showCompany}
          selected={selectedModelWorkspace}
          onSelect={onSelectModelWorkspace}
          expanded={expandedAggregates.models}
          onToggleExpanded={() => onToggleAggregate("models")}
        />
      </BoardAccordionSection>

      <BoardAccordionSection
        testId="code"
        title={t(($) => $.code.title)}
        highlight={t(($) => $.code.highlight, {
          commits: formatNumber(data.code.commits),
          share: codeShareText(data, locale, t),
          additions: data.code.additions === null ? t(($) => $.unavailable) : formatLineCount(data.code.additions),
          deletions: data.code.deletions === null ? t(($) => $.unavailable) : formatLineCount(data.code.deletions),
        })}
        open={openSection === "code"}
        onOpenChange={() => onToggleSection("code")}
        contentClassName="px-4 pb-4 pt-3"
        hideHighlightWhenOpen
      >
        <CodeBody data={data} rows={rows} locale={locale} showCompany={showCompany} />
      </BoardAccordionSection>

      <BoardAccordionSection
        testId="members"
        title={t(($) => $.members.title)}
        highlight={t(($) => $.members.highlight, { members: formatNumber(data.totals.members) })}
        open={openSection === "members"}
        onOpenChange={() => onToggleSection("members")}
        contentClassName="px-4 pb-4 pt-3"
      >
        <MembersBody
          data={data}
          rows={rows}
          locale={locale}
          showCompany={showCompany}
          selected={selectedModelWorkspace}
          onSelect={onSelectModelWorkspace}
          expanded={expandedAggregates.members}
          onToggleExpanded={() => onToggleAggregate("members")}
        />
      </BoardAccordionSection>

    </>
  );
}

function KpiCell({
  icon,
  label,
  help,
  rateHelp = false,
  value,
  detail,
  sub,
  extra,
  warn = false,
  testId,
}: {
  icon: ReactNode;
  label: string;
  help?: string;
  rateHelp?: boolean;
  value: string;
  detail?: string;
  sub?: string;
  extra?: string;
  warn?: boolean;
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-1.5 border-border p-3 first:border-l-0 xl:border-l" data-testid={testId}>
      <dt className="flex items-center gap-1.5 text-caption font-medium text-muted-foreground">
        {icon}
        {label}
        {help ? rateHelp ? <CostHelpTip text={help} /> : <HelpTip text={help} /> : null}
      </dt>
      <dd
        className={cn(
          "m-0 flex items-baseline gap-1.5 text-display-sm font-medium tabular-nums",
          warn && "text-warning",
        )}
      >
        <span>{value}</span>
        {detail ? <span className="text-caption font-normal text-muted-foreground">{detail}</span> : null}
      </dd>
      {sub ? <span className="text-caption text-muted-foreground">{sub}</span> : null}
      {extra ? <span className="text-caption text-muted-foreground">{extra}</span> : null}
    </div>
  );
}

function SectionKpis({ children, columns = 4 }: { children: ReactNode; columns?: 4 | 5 }) {
  return (
    <dl
      className={cn(
        "grid grid-cols-2 overflow-hidden rounded-md border border-border",
        columns === 5 ? "md:grid-cols-5" : "md:grid-cols-4",
      )}
    >
      {children}
    </dl>
  );
}

function SectionKpi({
  label,
  value,
  valueNode,
  unit,
  sub,
  help,
  rateHelp = false,
  warn = false,
}: {
  label: string;
  value: string;
  valueNode?: ReactNode;
  unit?: string;
  sub?: string;
  help?: string;
  rateHelp?: boolean;
  warn?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1 border-border px-3 py-2 md:border-l md:first:border-l-0">
      <dt className="flex items-center gap-1 text-caption text-muted-foreground">
        {label}
        {help ? rateHelp ? <CostHelpTip text={help} /> : <HelpTip text={help} /> : null}
      </dt>
      <dd className={cn("m-0 flex items-baseline gap-1 text-title font-medium tabular-nums", warn && "text-warning")}>
        {valueNode ?? value}
        {unit ? <span className="text-caption font-normal text-muted-foreground">{unit}</span> : null}
      </dd>
      {sub ? <span className="text-caption text-muted-foreground">{sub}</span> : null}
    </div>
  );
}

function SubTitle({ children }: { children: ReactNode }) {
  return <p className="mb-1.5 mt-3 text-caption text-muted-foreground first:mt-0">{children}</p>;
}

function AggregateRow({
  colSpan,
  label,
  total,
  expanded,
  onToggle,
  testId,
}: {
  colSpan: number;
  label: string;
  total: number;
  expanded: boolean;
  onToggle: () => void;
  testId: string;
}) {
  const { t } = usePlatformBoardT();
  const locale = useLocale();
  return (
    <tr data-testid={testId}>
      <td colSpan={colSpan} className="border-b border-border px-2.5 py-2 last:border-b-0">
        <div className="flex items-center gap-2 text-caption text-muted-foreground">
          <span className="flex-1">{label}</span>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            data-testid={`${testId}-toggle`}
            onClick={onToggle}
          >
            {expanded
              ? t(($) => $.activity.collapse)
              : t(($) => $.activity.expand_all, { n: total.toLocaleString(locale) })}
          </Button>
        </div>
      </td>
    </tr>
  );
}

function DataTable({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <table className="w-full border-collapse text-caption" data-testid={testId}>
      {children}
    </table>
  );
}

function Th({ children, numeric = false }: { children: ReactNode; numeric?: boolean }) {
  return (
    <th
      className={cn(
        "whitespace-nowrap border-b border-border px-2.5 py-2 text-left font-medium text-muted-foreground",
        numeric && "text-right",
      )}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  numeric = false,
  muted = false,
  colSpan,
}: {
  children?: ReactNode;
  numeric?: boolean;
  muted?: boolean;
  colSpan?: number;
}) {
  return (
    <td
      colSpan={colSpan}
      className={cn(
        "whitespace-nowrap border-b border-border px-2.5 py-2 last:border-b-0",
        numeric && "text-right tabular-nums",
        muted && "text-muted-foreground",
      )}
    >
      {children}
    </td>
  );
}

function CompanyText({ row }: { row: Pick<CompanyUsageWorkspace, "owner_email"> }) {
  const { t } = usePlatformBoardT();
  const company = workspaceCompany(row);
  return (
    <span
      data-company={company}
      className="shrink-0 whitespace-nowrap text-caption text-muted-foreground"
    >
      {t(($) => $.companies[company])}
    </span>
  );
}

function YouTag() {
  const { t } = usePlatformBoardT();
  return (
    <span className="ml-1.5 inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-sm bg-info/10 px-1.5 text-caption font-medium text-info">
      {t(($) => $.you_are_in)}
    </span>
  );
}

/** 工作区名称，hover / focus 用看板统一的深色 Tooltip 展示身份（名称 · 公司 · 所有者）。 */
function WorkspaceName({
  name,
  title,
  className,
}: {
  name: string;
  title: string;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className={cn("min-w-0 flex-1 truncate font-medium", className)}>
            {name}
          </span>
        }
      />
      <TooltipContent side="top">{title}</TooltipContent>
    </Tooltip>
  );
}

function WorkspaceCell({ row, showCompany }: { row: CompanyUsageWorkspace; showCompany: boolean }) {
  const { t } = usePlatformBoardT();
  const name = workspaceName(row) || t(($) => $.unnamed_workspace);
  const company = workspaceCompany(row);
  const title = workspaceTitle(
    name,
    ownerDisplayName(row),
    showCompany ? t(($) => $.companies[company]) : null,
  );
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <WorkspaceName name={name} title={title} />
      {showCompany ? <CompanyText row={row} /> : null}
    </span>
  );
}

function HBar({ percent, tone = "ok" }: { percent: number | null; tone?: "ok" | "info" }) {
  const value = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <span className="inline-flex min-w-[110px] items-center gap-2" data-testid="hbar">
      <span
        className={cn(
          "h-1.5 min-w-16 flex-1 overflow-hidden rounded-full",
          tone === "ok" ? "bg-success/15" : "bg-info/15",
        )}
      >
        <span
          className={cn("block h-full rounded-full", tone === "ok" ? "bg-success" : "bg-info")}
          style={{ width: `${value}%` }}
        />
      </span>
      <span className="w-9 text-right tabular-nums">{percent === null ? "—" : `${value}%`}</span>
    </span>
  );
}

function StackBar({
  segments,
}: {
  segments: readonly { key: string; value: number; color: string }[];
}) {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex h-2.5 w-full min-w-24 overflow-hidden rounded-sm bg-muted" data-testid="stack-bar">
      {segments.map((segment) =>
        segment.value > 0 ? (
          <span
            key={segment.key}
            title={`${segment.key}: ${segment.value}`}
            style={{ width: `${(segment.value / total) * 100}%`, background: segment.color }}
          />
        ) : null,
      )}
    </span>
  );
}

function ActivityRanking({
  data,
  rows,
  locale,
  showCompany,
  expanded,
  onExpanded,
  openRowId,
  onOpenRow,
}: {
  data: CompanyMemberActivity;
  rows: readonly CompanyUsageWorkspace[];
  locale: string;
  showCompany: boolean;
  expanded: boolean;
  onExpanded: (expanded: boolean) => void;
  openRowId: string | null;
  onOpenRow: (id: string) => void;
}) {
  const { t } = usePlatformBoardT();
  const visible = expanded ? rows : rows.slice(0, RANK_LIMIT);
  const rest = expanded ? [] : rows.slice(RANK_LIMIT);
  const restActive = rest.reduce<number | null>(
    (sum, row) => (row.active_members === null ? sum : (sum ?? 0) + row.active_members),
    null,
  );
  const shareOf = (value: number | null, total: number | null): string => {
    if (value === null || total === null || total <= 0) return t(($) => $.no_rate);
    return t(($) => $.activity.drill.share, { percent: Math.round((value / total) * 100) });
  };
  return (
    <div data-testid="activity-ranking" className="@container">
      <div className="mb-2 flex items-center gap-3 text-caption text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-full bg-info" />
          {t(($) => $.activity.legend_active)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground/25" />
          {t(($) => $.activity.legend_inactive)}
        </span>
        <HelpTip text={t(($) => $.activity.help)} />
      </div>
      <div className="flex flex-col" role="list" aria-label={t(($) => $.activity.rank_label)}>
        {visible.map((row, index) => {
          const open = openRowId === row.id;
          const percent = activePercent(row.active_members, row.members);
          const name = workspaceName(row) || t(($) => $.unnamed_workspace);
          const company = workspaceCompany(row);
          const title = workspaceTitle(
            name,
            ownerDisplayName(row),
            showCompany ? t(($) => $.companies[company]) : null,
          );
          return (
            <div key={row.id}>
              <button
                type="button"
                role="listitem"
                aria-expanded={open}
                data-testid={`ws-row-${row.id}`}
                onClick={() => onOpenRow(row.id)}
                className="grid w-full grid-cols-[20px_minmax(0,1fr)_auto_16px] grid-rows-[auto_auto] items-center gap-x-2 gap-y-1.5 rounded-md px-1.5 py-2 text-left text-caption transition-colors outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring @xl:grid-cols-[20px_minmax(0,1fr)_minmax(0,2fr)_auto_16px] @xl:grid-rows-[auto] @xl:gap-y-0"
              >
                <span className="col-start-1 row-start-1 tabular-nums text-muted-foreground">{index + 1}</span>
                <span className="col-start-2 row-start-1 flex min-w-0 items-center gap-1.5">
                  <WorkspaceName name={name} title={title} />
                  {showCompany ? <CompanyText row={row} /> : null}
                  {row.viewer_role !== null ? <YouTag /> : null}
                </span>
                <span
                  data-testid="rank-bar"
                  className="col-start-2 row-start-2 h-1.5 overflow-hidden rounded-full bg-muted-foreground/20 @xl:col-start-3 @xl:row-start-1"
                >
                  <span
                    className="block h-full rounded-full bg-info"
                    style={{ width: `${percent ?? 0}%` }}
                  />
                </span>
                <span className="col-start-3 row-start-2 justify-self-end whitespace-nowrap tabular-nums text-muted-foreground @xl:col-start-4 @xl:row-start-1 @xl:justify-self-auto">
                  {row.active_members === null
                    ? t(($) => $.unavailable)
                    : `${row.active_members.toLocaleString(locale)} / ${row.members.toLocaleString(locale)}`}
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    "col-start-4 row-start-1 size-4 text-muted-foreground transition-transform @xl:col-start-5",
                    open && "rotate-180",
                  )}
                />
              </button>
              {open ? (
                <div
                  className="grid grid-cols-2 gap-2 px-8 py-2 md:grid-cols-4"
                  data-testid={`ws-detail-${row.id}`}
                >
                  {(
                    [
                      ["chats", row.chats_started, data.totals.chats_started],
                      ["messages", row.messages_sent, data.totals.messages_sent],
                      ["issues", row.issues_created, data.totals.issues_created],
                      ["comments", row.comments, data.totals.comments],
                    ] as const
                  ).map(([key, value, total]) => (
                    <div key={key} className="flex flex-col items-center gap-0.5 text-center">
                      <span className="text-caption text-muted-foreground">{t(($) => $.activity.drill[key])}</span>
                      <span className="text-title font-medium tabular-nums">
                        {value === null ? t(($) => $.unavailable) : value.toLocaleString(locale)}
                      </span>
                      <span className="text-caption text-muted-foreground">{shareOf(value, total)}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
        {rest.length > 0 ? (
          <div className="flex items-center gap-2 px-1.5 py-2 text-caption text-muted-foreground" data-testid="rank-rest">
            <span className="flex-1">
              {t(($) => $.activity.rest, {
                n: rest.length.toLocaleString(locale),
                active: restActive === null ? t(($) => $.unavailable) : restActive.toLocaleString(locale),
              })}
            </span>
            <Button variant="ghost" size="sm" onClick={() => onExpanded(true)} data-testid="rank-expand">
              {t(($) => $.activity.expand_all, { n: rows.length.toLocaleString(locale) })}
            </Button>
          </div>
        ) : expanded && rows.length > RANK_LIMIT ? (
          <div className="flex justify-end px-1.5 py-2">
            <Button variant="ghost" size="sm" onClick={() => onExpanded(false)} data-testid="rank-collapse">
              {t(($) => $.activity.collapse)}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AgentsBody({
  data,
  rows,
  locale,
  showCompany,
}: {
  data: CompanyMemberActivity;
  rows: readonly CompanyUsageWorkspace[];
  locale: string;
  showCompany: boolean;
}) {
  const { t } = usePlatformBoardT();
  const agents = data.agents;
  const success = runSuccessRate(agents);
  const format = (value: number | null) => (value === null ? t(($) => $.unavailable) : value.toLocaleString(locale));
  const sorted = [...rows].sort(
    (a, b) => (b.agents.runs ?? -1) - (a.agents.runs ?? -1) || a.name.localeCompare(b.name),
  );
  const { top, rest } = splitTop(sorted, SECTION_LIMIT);
  const sum = (pick: (row: CompanyUsageWorkspace) => number | null): number | null => {
    let total = 0;
    for (const row of rest) {
      const value = pick(row);
      if (value === null) return null;
      total += value;
    }
    return total;
  };
  const restRuns = sum((row) => row.agents.runs);
  const restFailed = sum((row) => row.agents.runs_failed);
  const succeeded = agents.runs_succeeded ?? 0;
  const failed = agents.runs_failed ?? 0;
  const cancelled = agents.runs_cancelled ?? 0;
  return (
    <>
      <SectionKpis>
        <SectionKpi label={t(($) => $.agents.kpi.agents)} value={format(agents.total)} />
        <SectionKpi label={t(($) => $.agents.kpi.runs)} value={format(agents.runs)} />
        <SectionKpi
          label={t(($) => $.agents.kpi.success_rate)}
          value={success === null ? t(($) => $.unavailable) : `${Math.round(success * 100)}`}
          unit={success === null ? undefined : "%"}
          help={t(($) => $.agents.kpi.success_rate_help)}
        />
        <SectionKpi
          label={t(($) => $.agents.kpi.failed)}
          value={format(agents.runs_failed)}
          help={t(($) => $.agents.kpi.failed_help)}
          warn
        />
      </SectionKpis>
      <SubTitle>{t(($) => $.agents.outcome_title)}</SubTitle>
      <div className="px-1.5">
        {agents.runs === null ? (
          <span className="text-caption text-muted-foreground">{t(($) => $.unavailable)}</span>
        ) : (
          <>
            <StackBar
              segments={[
                { key: t(($) => $.agents.outcome.succeeded, { n: "" }).trim(), value: succeeded, color: "var(--success)" },
                { key: t(($) => $.agents.outcome.failed, { n: "" }).trim(), value: failed, color: "var(--warning)" },
                { key: t(($) => $.agents.outcome.cancelled, { n: "" }).trim(), value: cancelled, color: "var(--muted-foreground)" },
              ]}
            />
            <div className="flex flex-wrap gap-4 pt-2 text-caption text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 rounded-full bg-success" />
                {t(($) => $.agents.outcome.succeeded, { n: succeeded.toLocaleString(locale) })}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
                {t(($) => $.agents.outcome.failed, { n: failed.toLocaleString(locale) })}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground" />
                {t(($) => $.agents.outcome.cancelled, { n: cancelled.toLocaleString(locale) })}
              </span>
            </div>
          </>
        )}
      </div>
      <SubTitle>{t(($) => $.agents.daily_title)}</SubTitle>
      {agents.daily.length === 0 ? (
        <span className="px-1.5 text-caption text-muted-foreground">{t(($) => $.unavailable)}</span>
      ) : (
        <AgentRunsChart daily={agents.daily} />
      )}
      <SubTitle>{t(($) => $.agents.by_workspace)}</SubTitle>
      <DataTable>
        <thead>
          <tr>
            <Th>{t(($) => $.agents.table.workspace)}</Th>
            <Th numeric>{t(($) => $.agents.table.agents)}</Th>
            <Th numeric>{t(($) => $.agents.table.runs)}</Th>
            <Th numeric>{t(($) => $.agents.table.failed)}</Th>
            <Th>{t(($) => $.agents.table.success_rate)}</Th>
          </tr>
        </thead>
        <tbody>
          {top.map((row) => {
            const rowSuccess = runSuccessRate(row.agents);
            return (
              <tr key={row.id}>
                <Td><WorkspaceCell row={row} showCompany={showCompany} /></Td>
                <Td numeric>{format(row.agents.total)}</Td>
                <Td numeric>{format(row.agents.runs)}</Td>
                <Td numeric>{format(row.agents.runs_failed)}</Td>
                <Td>
                  <HBar percent={rowSuccess === null ? null : Math.round(rowSuccess * 100)} />
                </Td>
              </tr>
            );
          })}
          {rest.length > 0 ? (
            <tr>
              <Td muted>{t(($) => $.agents.other, {
                n: rest.length.toLocaleString(locale),
                runs: restRuns === null ? t(($) => $.unavailable) : restRuns.toLocaleString(locale),
                failed: restFailed === null ? t(($) => $.unavailable) : restFailed.toLocaleString(locale),
              })}</Td>
              <Td />
              <Td />
              <Td />
              <Td />
            </tr>
          ) : null}
        </tbody>
      </DataTable>
    </>
  );
}

function TasksBody({
  data,
  rows,
  trend,
  locale,
  showCompany,
  expanded,
  onToggleExpanded,
}: {
  data: CompanyMemberActivity;
  rows: readonly CompanyUsageWorkspace[];
  trend: ReturnType<typeof buildTrend>;
  locale: string;
  showCompany: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const { t } = usePlatformBoardT();
  const rate = completionRate(data.tasks);
  const format = (value: number | null) => (value === null ? t(($) => $.unavailable) : value.toLocaleString(locale));
  const sorted = [...rows].sort(
    (a, b) => (b.tasks.created ?? -1) - (a.tasks.created ?? -1) || a.name.localeCompare(b.name),
  );
  const { top, rest } = splitTop(sorted, SECTION_LIMIT);
  const sum = (pick: (row: CompanyUsageWorkspace) => number | null): number | null => {
    let total = 0;
    for (const row of rest) {
      const value = pick(row);
      if (value === null) return null;
      total += value;
    }
    return total;
  };
  const restCreated = sum((row) => row.tasks.created);
  const restDone = sum((row) => row.tasks.done);
  const restBlocked = sum((row) => row.tasks.blocked);
  const renderTaskRow = (row: CompanyUsageWorkspace, testId?: string) => {
    const mix = workspaceTaskOutcome(row.tasks);
    const rowRate = completionRate(row.tasks);
    return (
      <tr key={row.id} data-testid={testId}>
        <Td><WorkspaceCell row={row} showCompany={showCompany} /></Td>
        <Td numeric>{format(row.tasks.created)}</Td>
        <Td numeric>{format(row.tasks.done)}</Td>
        <Td numeric>{format(row.tasks.completed)}</Td>
        <Td numeric>{format(row.tasks.blocked)}</Td>
        <Td>
          {mix === null ? (
            <span className="text-muted-foreground">{t(($) => $.unavailable)}</span>
          ) : (
            <OutcomeMixBar mix={mix} />
          )}
        </Td>
        <Td>
          <HBar percent={rowRate === null ? null : Math.round(rowRate * 100)} />
        </Td>
      </tr>
    );
  };
  return (
    <>
      <SectionKpis columns={5}>
        <SectionKpi label={t(($) => $.tasks.kpi.created)} value={format(data.tasks.created)} />
        <SectionKpi label={t(($) => $.tasks.kpi.done)} value={format(data.tasks.done)} />
        <SectionKpi
          label={t(($) => $.tasks.kpi.completed)}
          value={format(data.tasks.completed)}
          help={t(($) => $.tasks.kpi.rate_help)}
        />
        <SectionKpi
          label={t(($) => $.tasks.kpi.rate)}
          value={rate === null ? t(($) => $.unavailable) : `${Math.round(rate * 100)}`}
          unit={rate === null ? undefined : "%"}
          help={t(($) => $.tasks.kpi.rate_help)}
        />
        <SectionKpi
          label={t(($) => $.tasks.kpi.blocked)}
          value={format(data.tasks.blocked)}
          help={t(($) => $.tasks.kpi.blocked_help)}
          warn
        />
      </SectionKpis>
      <div className="mt-2 flex flex-wrap gap-4 px-1.5 pb-1.5 text-caption text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-full bg-info" />
          {t(($) => $.tasks.legend_created)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-full bg-success" />
          {t(($) => $.tasks.legend_completed)}
        </span>
      </div>
      <TaskCompletionChart points={trend} />
      <div className="mt-3 mb-1.5 flex flex-wrap items-center gap-4 text-caption text-muted-foreground">
        <span>{t(($) => $.tasks.by_workspace)}</span>
        {(
          [
            ["done", "var(--success)"],
            ["active", "var(--info)"],
            ["blocked", "var(--warning)"],
            ["closed", "var(--muted-foreground)"],
          ] as const
        ).map(([key, color]) => (
          <span key={key} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-block h-2 w-2.5 rounded-sm" style={{ background: color }} />
            {t(($) => $.tasks.outcome[key])}
          </span>
        ))}
      </div>
      <DataTable>
        <thead>
          <tr>
            <Th>{t(($) => $.tasks.table.workspace)}</Th>
            <Th numeric>{t(($) => $.tasks.table.created)}</Th>
            <Th numeric>{t(($) => $.tasks.table.done)}</Th>
            <Th numeric>{t(($) => $.tasks.table.completed)}</Th>
            <Th numeric>{t(($) => $.tasks.table.blocked)}</Th>
            <Th>{t(($) => $.tasks.table.mix)}</Th>
            <Th>{t(($) => $.tasks.table.rate)}</Th>
          </tr>
        </thead>
        <tbody>
          {top.map((row) => renderTaskRow(row))}
          {rest.length > 0 ? (
            expanded ? (
              <>
                {rest.map((row) => renderTaskRow(row, `tasks-rest-row-${row.id}`))}
                <AggregateRow
                  colSpan={7}
                  label={t(($) => $.tasks.other, {
                    n: rest.length.toLocaleString(locale),
                    created: restCreated === null ? t(($) => $.unavailable) : restCreated.toLocaleString(locale),
                    done: restDone === null ? t(($) => $.unavailable) : restDone.toLocaleString(locale),
                    blocked: restBlocked === null ? t(($) => $.unavailable) : restBlocked.toLocaleString(locale),
                  })}
                  total={top.length + rest.length}
                  expanded={expanded}
                  onToggle={onToggleExpanded}
                  testId="tasks-rest"
                />
              </>
            ) : (
              <AggregateRow
                colSpan={7}
                label={t(($) => $.tasks.other, {
                  n: rest.length.toLocaleString(locale),
                  created: restCreated === null ? t(($) => $.unavailable) : restCreated.toLocaleString(locale),
                  done: restDone === null ? t(($) => $.unavailable) : restDone.toLocaleString(locale),
                  blocked: restBlocked === null ? t(($) => $.unavailable) : restBlocked.toLocaleString(locale),
                })}
                total={top.length + rest.length}
                expanded={expanded}
                onToggle={onToggleExpanded}
                testId="tasks-rest"
              />
            )
          ) : null}
        </tbody>
      </DataTable>
      <p className="mt-2 text-caption text-muted-foreground">{t(($) => $.tasks.note)}</p>
    </>
  );
}

function OutcomeMixBar({ mix }: { mix: TaskOutcomeMix }) {
  return (
    <span className="block min-w-28">
      <StackBar
        segments={[
          { key: "done", value: mix.done, color: "var(--success)" },
          { key: "active", value: mix.active, color: "var(--info)" },
          { key: "blocked", value: mix.blocked, color: "var(--warning)" },
          { key: "closed", value: mix.closed, color: "color-mix(in oklab, var(--muted-foreground) 35%, transparent)" },
        ]}
      />
    </span>
  );
}

function ProjectsBody({
  data,
  summary,
  locale,
  showCompany,
}: {
  data: CompanyMemberActivity;
  summary: ReturnType<typeof projectSummary>;
  locale: string;
  showCompany: boolean;
}) {
  const { t } = usePlatformBoardT();
  const rows = data.project_rows;
  const workspaceById = new Map(data.workspaces.map((row) => [row.id, row]));
  const { top, rest } = splitTop(rows, SECTION_LIMIT);
  const restSummary = projectSummary(rest);
  const today = data.to;
  return (
    <>
      <SectionKpis>
        <SectionKpi label={t(($) => $.projects.kpi.total)} value={summary.total.toLocaleString(locale)} />
        <SectionKpi label={t(($) => $.projects.kpi.active)} value={summary.active.toLocaleString(locale)} />
        <SectionKpi label={t(($) => $.projects.kpi.completed)} value={summary.completed.toLocaleString(locale)} />
        <SectionKpi
          label={t(($) => $.projects.kpi.risk)}
          value={summary.atRisk.toLocaleString(locale)}
          help={t(($) => $.projects.kpi.risk_help, {
            overdue: summary.overdue.toLocaleString(locale),
            blocked: summary.blocked.toLocaleString(locale),
          })}
          warn
        />
      </SectionKpis>
      <SubTitle>{t(($) => $.projects.sub)}</SubTitle>
      <DataTable>
        <thead>
          <tr>
            <Th>{t(($) => $.projects.table.project)}</Th>
            <Th>{t(($) => $.projects.table.workspace)}</Th>
            <Th>{t(($) => $.projects.table.owner)}</Th>
            <Th>{t(($) => $.projects.table.due)}</Th>
            <Th>{t(($) => $.projects.table.progress)}</Th>
            <Th>{t(($) => $.projects.table.risk)}</Th>
          </tr>
        </thead>
        <tbody>
          {top.map((row) => (
            <ProjectRow
              key={`${row.workspace_id}:${row.project_id}`}
              row={row}
              ownerEmail={workspaceById.get(row.workspace_id)?.owner_email ?? ""}
              showCompany={showCompany}
              today={today}
              locale={locale}
            />
          ))}
          {rest.length > 0 ? (
            <tr>
              <Td muted>
                {t(($) => $.projects.other, {
                  n: rest.length.toLocaleString(locale),
                  active: restSummary.active.toLocaleString(locale),
                  completed: restSummary.completed.toLocaleString(locale),
                  risk: restSummary.atRisk.toLocaleString(locale),
                })}
              </Td>
              <Td />
              <Td />
              <Td />
              <Td />
              <Td />
            </tr>
          ) : null}
        </tbody>
      </DataTable>
      <p className="mt-2 text-caption text-muted-foreground">{t(($) => $.projects.note)}</p>
    </>
  );
}

function ProjectRow({
  row,
  ownerEmail,
  showCompany,
  today,
  locale,
}: {
  row: CompanyUsageProjectRow;
  ownerEmail: string;
  showCompany: boolean;
  today: string;
  locale: string;
}) {
  const { t } = usePlatformBoardT();
  const owner = ownerDisplayName({ owner_name: row.owner_name, owner_email: ownerEmail });
  const workspaceDisplayName = row.workspace_name.trim() || t(($) => $.unnamed_workspace);
  const companyName = workspaceCompany({ owner_email: ownerEmail });
  const workspaceTitleText = workspaceTitle(
    workspaceDisplayName,
    owner,
    showCompany ? t(($) => $.companies[companyName]) : null,
  );
  const progress = projectProgress(row);
  const days = daysUntil(row.due_date, today);
  let dueText: string;
  let dueClass = "";
  if (!row.due_date) {
    dueText = t(($) => $.projects.due.none);
  } else if (days === null) {
    dueText = shortDate(row.due_date);
  } else if (days < 0) {
    dueText = `${shortDate(row.due_date)} ${t(($) => $.projects.due.overdue, { n: Math.abs(days).toLocaleString(locale) })}`;
    dueClass = "text-warning";
  } else if (days === 0) {
    dueText = `${shortDate(row.due_date)} ${t(($) => $.projects.due.today)}`;
  } else {
    dueText = `${shortDate(row.due_date)} ${t(($) => $.projects.due.remaining, { n: days.toLocaleString(locale) })}`;
  }
  const riskLabel =
    row.risk === "overdue"
      ? t(($) => $.projects.risk.overdue)
      : row.risk === "blocked_or_failed"
        ? t(($) => $.projects.risk.blocked)
        : row.risk === "started_without_task"
          ? t(($) => $.projects.risk.started_without_task)
          : t(($) => $.projects.risk.none);
  return (
    <tr>
      <Td>{row.project_name || row.project_id}</Td>
      <Td muted>
        <span className="flex min-w-0 items-center gap-1.5">
          <WorkspaceName name={workspaceDisplayName} title={workspaceTitleText} className="font-normal" />
          {showCompany ? <CompanyText row={{ owner_email: ownerEmail }} /> : null}
        </span>
      </Td>
      <Td muted>{owner || "—"}</Td>
      <Td>
        <span className={dueClass}>{dueText}</span>
      </Td>
      <Td>
        <HBar percent={progress} tone="info" />
      </Td>
      <Td>
        <span
          className={cn(
            "inline-flex h-5 items-center rounded-sm px-1.5 text-caption font-medium",
            row.risk === "none" ? "border border-border text-muted-foreground" : "bg-warning/10 text-warning",
          )}
          data-risk={row.risk}
        >
          {riskLabel}
        </span>
      </Td>
    </tr>
  );
}

function workspaceModelUsage(row: CompanyUsageWorkspace): { tokens: number | null; cost: number | null } {
  return {
    tokens: row.models === null ? null : row.models.reduce((sum, model) => sum + modelTotalTokens(model), 0),
    cost: row.models === null ? null : row.models.reduce((sum, model) => sum + modelCostOf(model), 0),
  };
}

function modelCostOf(model: CompanyUsageModel): number {
  return modelCost(model);
}

function MembersBody({
  data,
  rows,
  locale,
  showCompany,
  selected,
  onSelect,
  expanded,
  onToggleExpanded,
}: {
  data: CompanyMemberActivity;
  rows: readonly CompanyUsageWorkspace[];
  locale: string;
  showCompany: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const { t } = usePlatformBoardT();
  const sorted = [...rows].sort(
    (a, b) => b.members - a.members || a.name.localeCompare(b.name),
  );
  const { top, rest } = splitTop(sorted, SECTION_LIMIT);
  const selectedRow =
    sorted.find((row) => row.id === selected) ??
    sorted.find((row) => row.id === data.admin_workspace.id) ??
    sorted[0] ??
    null;
  const rowsDetail = selectedRow ? memberDetailRows(selectedRow) : [];
  const statsAvailable = selectedRow ? selectedRow.member_stats !== null : false;
  const codeAvailable = selectedRow ? selectedRow.member_code !== null : false;
  const modelsAvailable = selectedRow ? selectedRow.member_models !== null : false;
  const format = (value: number | null) => (value === null ? t(($) => $.unavailable) : value.toLocaleString(locale));
  const percentOf = (numerator: number, denominator: number): number | null =>
    denominator <= 0 ? null : Math.round((numerator / denominator) * 100);
  const renderWorkspaceRow = (row: CompanyUsageWorkspace, testId = `member-ws-${row.id}`) => {
    const active = selectedRow?.id === row.id;
    return (
      <tr
        key={row.id}
        onClick={() => onSelect(row.id)}
        className={cn("cursor-pointer transition-colors", active ? "bg-surface-selected" : "hover:bg-muted")}
        data-testid={testId}
        data-selected={active}
      >
        <Td><WorkspaceCell row={row} showCompany={showCompany} /></Td>
        <Td numeric>{row.members.toLocaleString(locale)}</Td>
        <Td numeric>{format(row.active_members)}</Td>
        <Td numeric>{format(row.tasks.created)}</Td>
        <Td numeric>{format(row.agents.runs)}</Td>
      </tr>
    );
  };

  const [openMemberId, setOpenMemberId] = useState<string | null>(null);
  const [showFolded, setShowFolded] = useState(false);
  const selectedRowId = selectedRow?.id ?? null;
  useEffect(() => {
    setOpenMemberId(null);
    setShowFolded(false);
  }, [selectedRowId]);
  const { active: activeRows, folded: foldedRows } = splitMemberDetailRows(rowsDetail, statsAvailable);

  const renderMemberRow = (row: (typeof rowsDetail)[number]) => {
    const key = row.userId || "unattributed";
    const open = openMemberId === key;
    const displayName = row.userId
      ? row.name || t(($) => $.members.nameless)
      : t(($) => $.members.unattributed);
    const completion = row.stat
      ? percentOf(row.stat.issues_done, row.stat.issues_created)
      : null;
    const runSuccess = row.stat
      ? percentOf(row.stat.runs_succeeded, row.stat.runs_succeeded + row.stat.runs_failed)
      : null;
    const statNumber = (pick: (stat: NonNullable<typeof row.stat>) => number) =>
      !statsAvailable ? t(($) => $.unavailable) : row.stat ? pick(row.stat).toLocaleString(locale) : "—";
    const codeNumber = (pick: (code: NonNullable<typeof row.code>) => number) =>
      !codeAvailable ? t(($) => $.unavailable) : (row.code ? pick(row.code) : 0).toLocaleString(locale);
    const toggle = () => setOpenMemberId((current) => (current === key ? null : key));
    return (
      <Fragment key={key}>
        <tr
          data-testid={`member-row-${key}`}
          aria-expanded={open}
          className={cn("cursor-pointer transition-colors hover:bg-muted", open && "bg-muted/40")}
          onClick={toggle}
        >
          <Td>{displayName}</Td>
          <Td numeric>
            {!statsAvailable ? t(($) => $.unavailable) : row.stat ? (
              <span>
                {row.stat.issues_created.toLocaleString(locale)}
                <span className="text-muted-foreground"> / </span>
                {row.stat.issues_done.toLocaleString(locale)}
              </span>
            ) : "—"}
          </Td>
          <Td numeric>
            {!statsAvailable ? t(($) => $.unavailable) : !row.stat ? "—" : completion === null ? t(($) => $.no_rate) : `${completion}%`}
          </Td>
          <Td numeric>
            {!statsAvailable ? t(($) => $.unavailable) : !row.stat ? "—" : (
              <span>
                {row.stat.runs.toLocaleString(locale)}
                {row.stat.runs > 0 && runSuccess !== null ? (
                  <span className="ml-1 text-muted-foreground">{`(${runSuccess}%)`}</span>
                ) : null}
              </span>
            )}
          </Td>
          <Td numeric>{!modelsAvailable ? t(($) => $.unavailable) : formatTokenCount(row.tokens)}</Td>
          <Td numeric>{!modelsAvailable ? t(($) => $.unavailable) : formatUsdGrouped(row.cost)}</Td>
          <Td numeric>{codeNumber((code) => code.commits)}</Td>
          <Td numeric>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`member-detail-${key}`}
              aria-label={open ? t(($) => $.members.collapse_row) : t(($) => $.members.expand_row)}
              data-testid={`member-expand-${key}`}
              onClick={(event) => {
                event.stopPropagation();
                toggle();
              }}
              className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            >
              <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden="true" />
            </button>
          </Td>
        </tr>
        {open ? (
          <tr id={`member-detail-${key}`} data-testid={`member-detail-${key}`}>
            <td colSpan={8} className="border-b border-border bg-muted/40 px-2.5 py-2 text-caption text-muted-foreground">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span>
                  {t(($) => $.members.table.priority_score)} {statNumber((stat) => stat.priority_score)}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {t(($) => $.members.table.priority_score_completed)}{" "}
                  {statNumber((stat) => stat.priority_score_completed)}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {t(($) => $.members.table.comments)} {statNumber((stat) => stat.comments)}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {t(($) => $.members.table.repositories)}{" "}
                  {!codeAvailable ? t(($) => $.unavailable) : row.code ? row.code.repositories.toLocaleString(locale) : "—"}
                </span>
                <span aria-hidden="true">·</span>
                <Tooltip disableHoverablePopup={false}>
                  <TooltipTrigger render={<span className="cursor-help underline decoration-dotted underline-offset-2" data-testid="line-delta-tooltip" />}>
                <span>
                  {t(($) => $.members.line_delta)}{" "}
                  {!codeAvailable ? t(($) => $.unavailable) : !row.code ? "—" : (
                    <>
                      <span className="text-success">+{formatLineCount(row.code.additions)}</span>
                      <span className="text-muted-foreground"> / </span>
                      <span className="text-destructive">−{formatLineCount(row.code.deletions)}</span>
                    </>
                  )}
                </span>
                </TooltipTrigger>
                  <TooltipContent side="top" align="start" className="max-w-xs text-left text-caption">
                    {t(($) => $.members.line_delta_note)}
                  </TooltipContent>
                </Tooltip>
                <span aria-hidden="true">·</span>
                <Tooltip disableHoverablePopup={false}>
                  <TooltipTrigger render={<span className="cursor-help" data-testid="models-tooltip" />}>
                  {t(($) => $.members.table.models)}{" "}
                  {!modelsAvailable ? t(($) => $.unavailable) : row.models.length === 0 ? "—" : (
                    <>
                      {row.models.slice(0, 3).join("、")}
                      {row.models.length > 3
                        ? ` ${t(($) => $.members.models_more, { n: row.models.length - 3 })}`
                        : ""}
                    </>
                  )}
                  </TooltipTrigger>
                  <TooltipContent side="top" align="start" className="max-w-xs text-left text-caption">
                    {row.models.join(", ")}
                  </TooltipContent>
                </Tooltip>
              </div>
            </td>
          </tr>
        ) : null}
      </Fragment>
    );
  };

  return (
    <>
      <SubTitle>{t(($) => $.members.by_workspace)}</SubTitle>
      <DataTable>
        <thead>
          <tr>
            <Th>{t(($) => $.members.table.workspace)}</Th>
            <Th numeric>{t(($) => $.members.kpi.members)}</Th>
            <Th numeric>{t(($) => $.members.kpi.active)}</Th>
            <Th numeric>{t(($) => $.members.table.created)}</Th>
            <Th numeric>{t(($) => $.members.table.runs)}</Th>
          </tr>
        </thead>
        <tbody>
          {top.map((row) => renderWorkspaceRow(row))}
          {rest.length > 0 ? (
            expanded ? (
              <>
                {rest.map((row) => renderWorkspaceRow(row, `members-rest-row-${row.id}`))}
                <AggregateRow
                  colSpan={5}
                  label={t(($) => $.members.other, { n: rest.length.toLocaleString(locale) })}
                  total={top.length + rest.length}
                  expanded={expanded}
                  onToggle={onToggleExpanded}
                  testId="members-rest"
                />
              </>
            ) : (
              <AggregateRow
                colSpan={5}
                label={t(($) => $.members.other, { n: rest.length.toLocaleString(locale) })}
                total={top.length + rest.length}
                expanded={expanded}
                onToggle={onToggleExpanded}
                testId="members-rest"
              />
            )
          ) : null}
        </tbody>
      </DataTable>
      <SubTitle>
        {t(($) => $.members.table.member)} · {selectedRow ? selectedRow.name || selectedRow.slug : "—"}
      </SubTitle>
      {selectedRow === null ? null : rowsDetail.length === 0 ? (
        selectedRow.member_stats === null &&
        selectedRow.member_code === null &&
        selectedRow.member_models === null ? (
          <span className="text-caption text-muted-foreground">{t(($) => $.unavailable)}</span>
        ) : (
          <p className="text-caption text-muted-foreground">{t(($) => $.members.empty)}</p>
        )
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-caption" data-testid="members-scope-label">
            <span className="inline-flex h-5 items-center gap-1.5 rounded-sm bg-info/10 px-2 font-medium text-info">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-info" />
              {t(($) => $.members.only_active)}
            </span>
            <span className="text-muted-foreground">
              {t(($) => $.members.active_summary, {
                workspace: selectedRow ? selectedRow.name || selectedRow.slug : "—",
                active: activeRows.length.toLocaleString(locale),
                total: rowsDetail.length.toLocaleString(locale),
              })}
            </span>
          </div>
          <div className="overflow-x-auto">
            <DataTable testId="member-detail-table">
              <thead>
                <tr>
                  <Th>{t(($) => $.members.table.member)}</Th>
                  <Th numeric>{t(($) => $.members.table.created_done)}</Th>
                  <Th numeric>{t(($) => $.members.table.completion_short)}</Th>
                  <Th numeric>{t(($) => $.members.table.runs_short)}</Th>
                  <Th numeric>{t(($) => $.members.table.tokens)}</Th>
                  <Th numeric>{t(($) => $.members.table.cost)}</Th>
                  <Th numeric>{t(($) => $.members.table.commits)}</Th>
                  <Th><span className="sr-only">{t(($) => $.members.table.expand)}</span></Th>
                </tr>
              </thead>
              <tbody>
                {activeRows.map((row) => renderMemberRow(row))}
                {foldedRows.length > 0 ? (
                  <tr data-testid="member-rest-row">
                    <td colSpan={8} className="border-b border-border px-2.5 py-2">
                      <button
                        type="button"
                        aria-expanded={showFolded}
                        aria-controls="member-rest-rows"
                        data-testid="member-rest-toggle"
                        onClick={() => setShowFolded((current) => !current)}
                        className="flex w-full items-center justify-between gap-3 text-left text-caption text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                      >
                        <span>{t(($) => $.members.folded_rest, { n: foldedRows.length.toLocaleString(locale) })}</span>
                        <span className="shrink-0 font-medium text-info">
                          {showFolded
                            ? t(($) => $.members.collapse)
                            : t(($) => $.members.expand_all, { n: foldedRows.length.toLocaleString(locale) })}
                        </span>
                      </button>
                    </td>
                  </tr>
                ) : null}
              </tbody>
              {showFolded && foldedRows.length > 0 ? (
                <tbody id="member-rest-rows">
                  {foldedRows.map((row) => renderMemberRow(row))}
                </tbody>
              ) : null}
            </DataTable>
          </div>
        </>
      )}
      <p className="mt-2 text-caption text-muted-foreground">{t(($) => $.members.note)}</p>
    </>
  );
}

function ModelsBody({
  data,
  rows,
  locale,
  showCompany,
  selected,
  onSelect,
  expanded,
  onToggleExpanded,
}: {
  data: CompanyMemberActivity;
  rows: readonly CompanyUsageWorkspace[];
  locale: string;
  showCompany: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const { t } = usePlatformBoardT();
  const models = data.models;
  const counts = models === null ? null : modelCounts(models);
  const totalTokens = totalModelTokens(models);
  const cost = totalModelCost(models);
  const shares = models === null ? [] : modelShares(models);
  const topShares = shares.slice(0, MODEL_LIMIT);
  const otherShares = shares.slice(MODEL_LIMIT);
  const otherShareTotal = otherShares.reduce((sum, row) => sum + row.share, 0);
  const peakShare = topShares[0]?.share ?? 0;
  const sorted = [...rows].sort((a, b) => {
    const ta = workspaceModelUsage(a).tokens ?? -1;
    const tb = workspaceModelUsage(b).tokens ?? -1;
    return tb - ta || a.name.localeCompare(b.name);
  });
  const { top, rest } = splitTop(sorted, SECTION_LIMIT);
  const restRuns = rest.reduce<number | null>(
    (sum, row) => (row.agents.runs === null ? sum : (sum ?? 0) + row.agents.runs),
    null,
  );
  const restTokens = rest.reduce<number | null>(
    (sum, row) => {
      const tokens = workspaceModelUsage(row).tokens;
      return tokens === null ? sum : (sum ?? 0) + tokens;
    },
    null,
  );
  const restCost = rest.reduce<number | null>(
    (sum, row) => {
      const rowCost = workspaceModelUsage(row).cost;
      return rowCost === null ? sum : (sum ?? 0) + rowCost;
    },
    null,
  );
  const selectedRow =
    sorted.find((row) => row.id === selected) ??
    sorted.find((row) => row.id === data.admin_workspace.id) ??
    sorted[0] ??
    null;
  const renderUsageRow = (row: CompanyUsageWorkspace, testId = `model-ws-${row.id}`) => {
    const usage = workspaceModelUsage(row);
    const users = workspaceUsageMembers(row);
    const active = selectedRow?.id === row.id;
    return (
      <tr
        key={row.id}
        onClick={() => onSelect(row.id)}
        className={cn("cursor-pointer transition-colors", active ? "bg-surface-selected" : "hover:bg-muted")}
        data-testid={testId}
        data-selected={active}
      >
        <Td><WorkspaceCell row={row} showCompany={showCompany} /></Td>
        <Td numeric>{format(row.agents.runs)}</Td>
        <Td numeric>{usage.tokens === null ? t(($) => $.unavailable) : formatTokenCount(usage.tokens)}</Td>
        <Td numeric>{usage.cost === null ? t(($) => $.unavailable) : formatUsdGrouped(usage.cost)}</Td>
        <Td numeric>{users === null ? t(($) => $.unavailable) : t(($) => $.models.users_count, { n: users.toLocaleString(locale) })}</Td>
      </tr>
    );
  };
  const people = selectedRow ? personUsageRows(selectedRow) : [];
  const format = (value: number | null) => (value === null ? t(($) => $.unavailable) : value.toLocaleString(locale));
  const composition = models === null ? null : tokenComposition(models);
  const hitRate = composition === null ? null : cacheHitRatePercent(composition);
  const unitCost = costPerMillionNonCache(cost, composition);
  const details = models === null ? [] : modelDetailRows(models);
  const topDetail = details.slice(0, SECTION_LIMIT);
  const otherDetail = details.slice(SECTION_LIMIT);
  const otherDetailTokens = otherDetail.reduce((sum, row) => sum + row.tokens, 0);
  const otherDetailShare = otherDetail.reduce((sum, row) => sum + row.share, 0);
  const otherDetailCost = otherDetail.reduce((sum, row) => sum + row.cost, 0);
  const dates = data.daily.map((day) => day.date);
  const usageDaily = selectedRow ? usageDailyRows(selectedRow.usage_daily, dates) : null;
  const agentRows = selectedRow
    ? agentUsageRows(selectedRow.usage_agents, t(($) => $.models.usage.unnamed_agent))
    : [];
  const projectRows = selectedRow
    ? projectUsageRows(selectedRow.usage_projects, t(($) => $.models.usage.no_project))
    : [];
  const usageTotalTokens = (selectedRow ? workspaceModelUsage(selectedRow).tokens : null) ?? 0;
  const [usageTab, setUsageTab] = useState<UsageTab>("workspace");
  const [openModelKey, setOpenModelKey] = useState<string | null>(null);
  const usageRows = usageTab === "agent" ? agentRows : usageTab === "project" ? projectRows : [];
  const usageEmpty = t(($) => $.models.usage.empty);
  const usageTabLabels: Record<UsageTab, string> = {
    workspace: t(($) => $.models.usage.by_workspace),
    person: t(($) => $.models.usage.by_person),
    agent: t(($) => $.models.usage.by_agent),
    project: t(($) => $.models.usage.by_project),
  };

  return (
    <>
      <SectionKpis columns={5}>
        <SectionKpi
          label={t(($) => $.models.kpi.tokens)}
          value={
            totalTokens === null || composition === null
              ? t(($) => $.unavailable)
              : formatTokenCount(nonCacheTokens(composition))
          }
          sub={t(($) => $.models.kpi.tokens_sub)}
          help={t(($) => $.models.kpi.tokens_help)}
        />
        <SectionKpi
          label={t(($) => $.models.kpi.cache_hit_rate)}
          value={hitRate === null ? t(($) => $.unavailable) : formatPercent1(hitRate)}
          help={t(($) => $.models.kpi.cache_hit_rate_help)}
        />
        <SectionKpi
          label={t(($) => $.models.kpi.cost)}
          value={cost === null ? t(($) => $.unavailable) : formatUsdGrouped(cost)}
          help={t(($) => $.models.kpi.cost_help)}
          rateHelp
        />
        <SectionKpi
          label={t(($) => $.models.kpi.models)}
          value={counts === null ? t(($) => $.unavailable) : `${counts.models}`}
          unit={counts === null ? undefined : `/ ${counts.providers}`}
        />
        <SectionKpi
          label={t(($) => $.models.kpi.unit_cost)}
          value={unitCost === null ? t(($) => $.unavailable) : formatUsdGrouped(unitCost)}
          unit="/ M"
          help={t(($) => $.models.kpi.unit_cost_help)}
          rateHelp
        />
      </SectionKpis>
      <SubTitle>{t(($) => $.models.composition_title)}</SubTitle>
      <div className="px-1.5">
        {composition === null ? (
          <span className="text-caption text-muted-foreground">{t(($) => $.unavailable)}</span>
        ) : composition.total <= 0 ? (
          <span className="text-caption text-muted-foreground">{t(($) => $.no_rate)}</span>
        ) : (
          <>
            {(() => {
              const legend = [
                { color: COMPOSITION_COLORS.input, label: t(($) => $.models.composition.input), value: composition.input },
                { color: COMPOSITION_COLORS.output, label: t(($) => $.models.composition.output), value: composition.output },
                { color: COMPOSITION_COLORS.cacheRead, label: t(($) => $.models.composition.cache_read), value: composition.cacheRead },
                { color: COMPOSITION_COLORS.cacheWrite, label: t(($) => $.models.composition.cache_write), value: composition.cacheWrite },
              ];
              return (
                <>
                  <StackBar
                    segments={legend.map((item) => ({
                      key: item.label,
                      value: item.value,
                      color: item.color,
                    }))}
                  />
                  <div className="flex flex-wrap gap-4 pt-2 text-caption text-muted-foreground">
                    {legend.map((item) => (
                      <span key={item.label} className="inline-flex items-center gap-1.5">
                        <span aria-hidden="true" className="size-2 rounded-full" style={{ background: item.color }} />
                        {item.label} {formatTokenCount(item.value)} ({formatPercent1(item.value / composition.total)})
                      </span>
                    ))}
                  </div>
                </>
              );
            })()}
          </>
        )}
      </div>
      <SubTitle>{t(($) => $.models.by_model)}</SubTitle>
      <div className="space-y-1 px-1.5">
        {models === null ? (
          <span className="text-caption text-muted-foreground">{t(($) => $.unavailable)}</span>
        ) : topShares.length === 0 ? (
          <span className="text-caption text-muted-foreground">{t(($) => $.no_rate)}</span>
        ) : (
          <>
            {topShares.map((row) => (
              <div key={row.key} className="grid grid-cols-[minmax(140px,220px)_1fr_48px] items-center gap-2 py-0.5 text-caption">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{row.model || row.provider || "—"}</span>
                  {row.routes.length > 0 ? (
                    <span className="shrink-0 truncate text-muted-foreground">{row.routes.join(" ")}</span>
                  ) : null}
                  <span className="truncate text-muted-foreground">{row.provider}</span>
                </span>
                <span className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-info"
                    style={{ width: `${peakShare > 0 ? (row.share / peakShare) * 100 : 0}%` }}
                  />
                </span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {Math.round(row.share * 100)}%
                </span>
              </div>
            ))}
            {otherShares.length > 0 ? (
              <div className="grid grid-cols-[minmax(140px,220px)_1fr_48px] items-center gap-2 py-0.5 text-caption text-muted-foreground">
                <span>{t(($) => $.models.other_models, { n: otherShares.length.toLocaleString(locale) })}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-info"
                    style={{ width: `${peakShare > 0 ? (otherShareTotal / peakShare) * 100 : 0}%` }}
                  />
                </span>
                <span className="text-right tabular-nums">{Math.round(otherShareTotal * 100)}%</span>
              </div>
            ) : null}
          </>
        )}
      </div>
      <SubTitle>{t(($) => $.models.detail_title)}</SubTitle>
      {models === null ? (
        <span className="px-1.5 text-caption text-muted-foreground">{t(($) => $.unavailable)}</span>
      ) : details.length === 0 ? (
        <p className="px-1.5 text-caption text-muted-foreground">{t(($) => $.no_rate)}</p>
      ) : (
        <div className="overflow-x-auto">
          <DataTable>
            <thead>
              <tr>
                <Th>{t(($) => $.models.detail.model)}</Th>
                <Th>{t(($) => $.models.detail.provider)}</Th>
                <Th numeric>{t(($) => $.models.detail.non_cache)}</Th>
                <Th numeric>{t(($) => $.models.detail.cache)}</Th>
                <Th numeric>{t(($) => $.models.detail.tokens)}</Th>
                <Th numeric>{t(($) => $.models.detail.share)}</Th>
                <Th numeric>{t(($) => $.models.detail.cost)}</Th>
              </tr>
            </thead>
            <tbody>
              {topDetail.map((row) => {
                const open = openModelKey === row.key;
                const detailId = `model-detail-extra-${row.key}`;
                return (
                  <Fragment key={row.key}>
                    <tr data-testid={`model-detail-${row.key}`}>
                      <Td>
                        <button
                          type="button"
                          data-testid={`model-expand-${row.key}`}
                          aria-expanded={open}
                          aria-controls={detailId}
                          aria-label={
                            open
                              ? t(($) => $.models.detail.collapse, { model: row.model || row.provider || "—" })
                              : t(($) => $.models.detail.expand, { model: row.model || row.provider || "—" })
                          }
                          onClick={() => setOpenModelKey(open ? null : row.key)}
                          className="inline-flex max-w-full items-center gap-1 rounded-sm text-left outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                        >
                          <ChevronRight
                            aria-hidden="true"
                            className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
                          />
                          <span className="truncate">{row.model || row.provider || "—"}</span>
                          {row.routes.length > 0 ? (
                            <span className="truncate text-caption text-muted-foreground">{row.routes.join(" ")}</span>
                          ) : null}
                        </button>
                      </Td>
                      <Td muted>{row.provider || "—"}</Td>
                      <Td numeric>{formatTokenCount(row.input + row.output)}</Td>
                      <Td numeric>{formatTokenCount(row.cacheRead + row.cacheWrite)}</Td>
                      <Td numeric>{formatTokenCount(row.tokens)}</Td>
                      <Td numeric>{Math.round(row.share * 100)}%</Td>
                      <Td numeric>{formatUsdGrouped(row.cost)}</Td>
                    </tr>
                    <tr id={detailId} hidden={!open}>
                      <Td colSpan={7}>
                        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-sm bg-muted/40 px-2 py-1.5 sm:grid-cols-4">
                          {[
                            [t(($) => $.models.detail.input), row.input],
                            [t(($) => $.models.detail.output), row.output],
                            [t(($) => $.models.detail.cache_read), row.cacheRead],
                            [t(($) => $.models.detail.cache_write), row.cacheWrite],
                          ].map(([label, value]) => (
                            <div key={label as string} className="flex items-baseline justify-between gap-2">
                              <dt className="text-muted-foreground">{label}</dt>
                              <dd className="m-0 tabular-nums">{formatTokenCount(value as number)}</dd>
                            </div>
                          ))}
                        </dl>
                      </Td>
                    </tr>
                  </Fragment>
                );
              })}
              {otherDetail.length > 0 ? (
                <tr>
                  <Td muted>{t(($) => $.models.detail.other, { n: otherDetail.length.toLocaleString(locale) })}</Td>
                  <Td />
                  <Td numeric>—</Td>
                  <Td numeric>—</Td>
                  <Td numeric>{formatTokenCount(otherDetailTokens)}</Td>
                  <Td numeric>{Math.round(otherDetailShare * 100)}%</Td>
                  <Td numeric>{formatUsdGrouped(otherDetailCost)}</Td>
                </tr>
              ) : null}
            </tbody>
          </DataTable>
        </div>
      )}
      <SubTitle>
        {t(($) => $.models.usage_title, { workspace: selectedRow ? selectedRow.name || selectedRow.slug : "—" })}
      </SubTitle>
      {selectedRow === null ? null : (
        <>
          <p className="mb-1.5 px-1.5 text-caption text-muted-foreground">{t(($) => $.models.usage_trend)}</p>
          {usageDaily === null ? (
            <span className="px-1.5 text-caption text-muted-foreground">{t(($) => $.unavailable)}</span>
          ) : (
            <UsageTrendChart points={usageDaily} />
          )}
          <div className="mt-3 mb-1.5 flex flex-wrap items-center justify-between gap-2 px-1.5">
            <div
              role="group"
              aria-label={t(($) => $.models.usage_title, { workspace: selectedRow.name || selectedRow.slug })}
              className="inline-flex rounded-md bg-muted p-0.5"
            >
              {USAGE_TABS.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={usageTab === tab}
                  data-testid={`usage-mode-${tab}`}
                  onClick={() => setUsageTab(tab)}
                  className={cn(
                    "h-6 rounded-sm px-2.5 text-caption transition-colors outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
                    usageTab === tab
                      ? "bg-card font-medium text-foreground shadow-surface"
                      : "text-muted-foreground",
                  )}
                >
                  {usageTabLabels[tab]}
                </button>
              ))}
            </div>
            <span className="text-caption text-muted-foreground">
              {usageTab === "workspace"
                ? t(($) => $.models.usage.workspace_hint)
                : t(($) => $.models.by_person, { workspace: selectedRow.name || selectedRow.slug })}
            </span>
          </div>
          {usageTab === "workspace" ? (
            <div className="overflow-x-auto">
              <DataTable>
                <thead>
                  <tr>
                    <Th>{t(($) => $.models.table.workspace)}</Th>
                    <Th numeric>{t(($) => $.models.table.runs)}</Th>
                    <Th numeric>{t(($) => $.models.table.tokens)}</Th>
                    <Th numeric>{t(($) => $.models.table.cost)}</Th>
                    <Th numeric>{t(($) => $.models.table.users)}</Th>
                  </tr>
                </thead>
                <tbody>
                  {top.map((row) => renderUsageRow(row))}
                  {rest.length > 0 ? (
                    expanded ? (
                      <>
                        {rest.map((row) => renderUsageRow(row, `models-rest-row-${row.id}`))}
                        <AggregateRow
                          colSpan={5}
                          label={t(($) => $.models.other, {
                            n: rest.length.toLocaleString(locale),
                            runs: restRuns === null ? t(($) => $.unavailable) : restRuns.toLocaleString(locale),
                            tokens: restTokens === null ? t(($) => $.unavailable) : formatTokenCount(restTokens),
                            cost: restCost === null ? t(($) => $.unavailable) : formatUsdGrouped(restCost),
                            uncosted: t(($) => $.no_rate),
                          })}
                          total={top.length + rest.length}
                          expanded={expanded}
                          onToggle={onToggleExpanded}
                          testId="models-rest"
                        />
                      </>
                    ) : (
                      <AggregateRow
                        colSpan={5}
                        label={t(($) => $.models.other, {
                          n: rest.length.toLocaleString(locale),
                          runs: restRuns === null ? t(($) => $.unavailable) : restRuns.toLocaleString(locale),
                          tokens: restTokens === null ? t(($) => $.unavailable) : formatTokenCount(restTokens),
                          cost: restCost === null ? t(($) => $.unavailable) : formatUsdGrouped(restCost),
                          uncosted: t(($) => $.no_rate),
                        })}
                        total={top.length + rest.length}
                        expanded={expanded}
                        onToggle={onToggleExpanded}
                        testId="models-rest"
                      />
                    )
                  ) : null}
                </tbody>
              </DataTable>
            </div>
          ) : usageTab === "person" ? (
            people.length === 0 ? (
              <p className="px-1.5 text-caption text-muted-foreground">{t(($) => $.models.person.empty)}</p>
            ) : (
              <div className="overflow-x-auto">
                <DataTable>
                  <thead>
                    <tr>
                      <Th>{t(($) => $.models.person.member)}</Th>
                      <Th>{t(($) => $.models.person.model_distribution)}</Th>
                      <Th numeric>{t(($) => $.models.person.runs)}</Th>
                      <Th numeric>{t(($) => $.models.person.tokens)}</Th>
                      <Th numeric>{t(($) => $.models.person.cost)}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {people.map((person) => (
                      <tr key={person.key} data-testid={`person-row-${person.key}`}>
                        <Td>
                          {person.unattributed ? t(($) => $.models.person.unattributed) : person.name || person.userId}
                        </Td>
                        <Td>
                          <PersonModelDistribution models={person.modelUsage} />
                        </Td>
                        <Td numeric>{person.runs === null ? "—" : person.runs.toLocaleString(locale)}</Td>
                        <Td numeric>{formatTokenCount(person.tokens)}</Td>
                        <Td numeric>{formatUsdGrouped(person.cost)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              </div>
            )
          ) : usageRows.length === 0 ? (
            <p className="px-1.5 text-caption text-muted-foreground">
              {usageTab === "agent" && selectedRow.usage_agents === null
                ? t(($) => $.unavailable)
                : usageTab === "project" && selectedRow.usage_projects === null
                  ? t(($) => $.unavailable)
                  : usageEmpty}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <DataTable>
                <thead>
                  <tr>
                    <Th>{t(($) => $.models.usage.name)}</Th>
                    <Th numeric>{t(($) => $.models.usage.tokens)}</Th>
                    <Th numeric>{t(($) => $.models.usage.share)}</Th>
                    <Th numeric>{t(($) => $.models.usage.cost)}</Th>
                    <Th>{t(($) => $.models.usage.models)}</Th>
                  </tr>
                </thead>
                <tbody>
                  {usageRows.map((row) => (
                    <tr key={row.key || "other"} data-testid={`usage-row-${row.key || "other"}`}>
                      <Td>{row.name}</Td>
                      <Td numeric>{formatTokenCount(row.tokens)}</Td>
                      <Td numeric>
                        {usageTotalTokens > 0 ? `${Math.round((row.tokens / usageTotalTokens) * 100)}%` : "—"}
                      </Td>
                      <Td numeric>{formatUsdGrouped(row.cost)}</Td>
                      <Td muted>{row.models.slice(0, 3).join("、")}{row.models.length > 3 ? ` +${row.models.length - 3}` : ""}</Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            </div>
          )}
        </>
      )}
    </>
  );
}

function PersonModelDistribution({ models }: { models: readonly PersonModelUsage[] }) {
  if (models.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <div
      className="flex max-w-3xl flex-wrap gap-x-4 gap-y-2 whitespace-normal"
      data-testid="person-model-distribution"
    >
      {models.map((model) => {
        const label = model.model || model.provider || "—";
        return (
          <div
            key={model.key}
            className="grid max-w-64 min-w-0 grid-cols-[minmax(0,auto)_auto] items-baseline gap-x-1.5 gap-y-0.5"
            title={`${model.provider ? `${model.provider} · ` : ""}${label} · ${formatTokenCount(model.tokens)}`}
            data-testid={`person-model-${model.key}`}
            data-share={Math.round(model.share * 100)}
          >
            <span className="truncate text-foreground">{label}</span>
            <span className="tabular-nums text-muted-foreground">{formatTokenCount(model.tokens)}</span>
            <span aria-hidden="true" className="col-span-2 block h-1 overflow-hidden rounded-sm bg-muted">
              <span
                className="block h-full rounded-sm bg-info"
                style={{ width: `${Math.round(model.share * 100)}%` }}
              />
            </span>
          </div>
        );
      })}
    </div>
  );
}

function codeOriginShare(origin: NonNullable<CompanyUsageWorkspace["origin"]>): number | null {
  if (origin.total <= 0) return null;
  return (origin.multica + origin.multica_inferred) / origin.total;
}

function codeShareText(
  data: CompanyMemberActivity,
  _locale: string,
  t: ReturnType<typeof usePlatformBoardT>["t"],
): string {
  let agent = 0;
  let total = 0;
  let anyOrigin = false;
  for (const row of data.workspaces) {
    if (!row.origin) continue;
    anyOrigin = true;
    agent += row.origin.multica + row.origin.multica_inferred;
    total += row.origin.total;
  }
  if (!anyOrigin || total <= 0) return t(($) => $.no_rate);
  return `${Math.round((agent / total) * 100)}%`;
}

function CodeBody({
  data,
  rows,
  locale,
  showCompany,
}: {
  data: CompanyMemberActivity;
  rows: readonly CompanyUsageWorkspace[];
  locale: string;
  showCompany: boolean;
}) {
  const { t } = usePlatformBoardT();
  const code = data.code;
  const shareText = codeShareText(data, locale, t);
  const sorted = sortCodeWorkspaceRows(rows);
  const { top, rest } = splitTop(sorted, SECTION_LIMIT);
  const [expanded, setExpanded] = useState(false);
  const format = (value: number | null) => (value === null ? t(($) => $.unavailable) : value.toLocaleString(locale));
  const activeWorkspaces = rows.filter((row) => (row.code.commits ?? 0) > 0).length;
  const topLine = topLineWorkspace(rows);
  const lines = codeLinesText(code.additions, code.deletions);
  const linesValue =
    code.additions === null && code.deletions === null
      ? t(($) => $.unavailable)
      : `${lines.additions} / ${lines.deletions}`;
  const linesSub = topLine
    ? t(($) => $.code.kpi.lines_sub, { share: `${topLine.share}%`, workspace: topLine.name })
    : t(($) => $.code.kpi.lines_sub_plain);
  const renderRow = (row: CompanyUsageWorkspace) => {
    const state = codeRowState(row);
    const share = row.origin ? codeOriginShare(row.origin) : null;
    const rowLines = codeLinesText(row.code.additions, row.code.deletions);
    return (
      <tr key={row.id} data-testid={`code-row-${row.id}`}>
        <Td>
          <WorkspaceCell row={row} showCompany={showCompany} />
        </Td>
        <Td>
          {state === "unreadable" ? (
            <span className="text-muted-foreground">{t(($) => $.unavailable)}</span>
          ) : state === "unclassified" ? (
            <span className="inline-flex items-center gap-1">
              <span className="text-muted-foreground">{t(($) => $.no_rate)}</span>
              <HelpTip text={t(($) => $.code.unclassified_help)} />
            </span>
          ) : state === "classified" && share !== null ? (
            <span className="inline-flex w-full min-w-[120px] items-center gap-2">
              <span className="flex h-2 min-w-12 flex-1 overflow-hidden rounded-sm bg-muted-foreground/20">
                <span
                  aria-hidden="true"
                  className="block h-full bg-chart-1"
                  style={{ width: `${share * 100}%` }}
                />
              </span>
              <span className="w-9 shrink-0 text-right font-medium tabular-nums">
                {Math.round(share * 100)}%
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">{t(($) => $.no_rate)}</span>
          )}
        </Td>
        <Td numeric>
          {state === "unreadable" ? (
            <span className="text-muted-foreground">{t(($) => $.unavailable)}</span>
          ) : (
            t(($) => $.code.commits_count, { n: (row.code.commits ?? 0).toLocaleString(locale) })
          )}
        </Td>
        <Td numeric muted>
          {row.code.repositories === null
            ? t(($) => $.unavailable)
            : t(($) => $.code.repo_count, { n: row.code.repositories.toLocaleString(locale) })}
        </Td>
        <Td numeric>
          <span className="whitespace-nowrap">
            <span className={row.code.additions === null ? "text-muted-foreground" : "text-success"}>
              {rowLines.additions}
            </span>
            <span className="text-muted-foreground"> / </span>
            <span className={row.code.deletions === null ? "text-muted-foreground" : "text-destructive"}>
              {rowLines.deletions}
            </span>
          </span>
        </Td>
      </tr>
    );
  };
  return (
    <>
      <SectionKpis columns={4}>
        <SectionKpi
          label={t(($) => $.code.kpi.commits)}
          value={format(code.commits)}
          sub={
            code.repositories === null
              ? t(($) => $.unavailable)
              : t(($) => $.code.kpi.commits_sub, { n: code.repositories.toLocaleString(locale) })
          }
        />
        <SectionKpi
          label={t(($) => $.code.kpi.share)}
          value={shareText}
          sub={t(($) => $.code.kpi.share_sub)}
          help={t(($) => $.code.kpi.share_help)}
        />
        <SectionKpi
          label={t(($) => $.code.kpi.active)}
          value={`${activeWorkspaces.toLocaleString(locale)} / ${rows.length.toLocaleString(locale)}`}
          sub={t(($) => $.code.kpi.active_sub)}
        />
        <SectionKpi
          label={t(($) => $.code.kpi.lines)}
          value={linesValue}
          valueNode={
            code.additions === null && code.deletions === null ? undefined : (
              <span className="inline-flex items-baseline">
                <span className={code.additions === null ? "text-muted-foreground" : "text-success"}>
                  {lines.additions}
                </span>
                <span className="text-muted-foreground">{" / "}</span>
                <span className={code.deletions === null ? "text-muted-foreground" : "text-destructive"}>
                  {lines.deletions}
                </span>
              </span>
            )
          }
          sub={linesSub}
          help={t(($) => $.code.kpi.lines_help)}
        />
      </SectionKpis>
      <div className="mt-3 mb-1.5 flex flex-wrap items-center gap-4 text-caption text-muted-foreground">
        <span>{t(($) => $.code.by_workspace)}</span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2 w-2.5 rounded-sm bg-chart-1" />
          {t(($) => $.code.legend_agent)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2 w-2.5 rounded-sm bg-muted-foreground/25" />
          {t(($) => $.code.legend_non_agent)}
        </span>
      </div>
      <SubTitle>{t(($) => $.code.table.subtitle)}</SubTitle>
      <div className="overflow-x-auto">
        <DataTable testId="code-table">
          <thead data-testid="code-thead">
            <tr>
              <Th>{t(($) => $.code.table.workspace)}</Th>
              <Th>{t(($) => $.code.table.share)}</Th>
              <Th numeric>{t(($) => $.code.table.commits)}</Th>
              <Th numeric>{t(($) => $.code.table.repos)}</Th>
              <Th numeric>{t(($) => $.code.table.lines)}</Th>
            </tr>
          </thead>
          <tbody>
            {top.map(renderRow)}
            {rest.length > 0 ? (
              <tr>
                <td colSpan={5} className="border-b border-border px-2.5 py-2">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls="code-rest-rows"
                    onClick={() => setExpanded((current) => !current)}
                    data-testid="code-rest-toggle"
                    className="flex w-full items-center justify-between gap-3 text-left text-caption text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                  >
                    <span>{t(($) => $.code.other, { n: rest.length.toLocaleString(locale) })}</span>
                    <span className="shrink-0 font-medium text-info">
                      {expanded ? t(($) => $.code.collapse) : t(($) => $.code.expand_all)}
                    </span>
                  </button>
                </td>
              </tr>
            ) : null}
          </tbody>
          {expanded && rest.length > 0 ? (
            <tbody id="code-rest-rows">{rest.map(renderRow)}</tbody>
          ) : null}
        </DataTable>
      </div>
      <p className="mt-2 text-caption text-muted-foreground">{t(($) => $.code.note)}</p>
    </>
  );
}
