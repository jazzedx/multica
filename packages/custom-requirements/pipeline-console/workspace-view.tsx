"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  FolderKanban,
  ListTodo,
  LoaderCircle,
  RefreshCw,
  Search,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "@multica/views/navigation";
import { CONSOLE_COPY } from "./copy";
import { formatRelative, RUN_STATUS_LABEL, RUN_STATUS_TONE } from "./model";
import {
  buttonClass,
  cardLabelClass,
  headingClass,
  MonoTag,
  Panel,
  PanelHeader,
  subTextClass,
  TonePill,
} from "./primitives";
import {
  buildWorkspaceRunIndex,
  lookupWorkspaceRun,
  normalizeWorkspaceFilters,
  parseWorkspaceEnvelope,
  WORKSPACE_ENDPOINT,
  WORKSPACE_STATUS_FILTERS,
  workspaceAssigneeLabel,
  workspaceChainStageOf,
  workspaceProjectLabel,
  workspaceStatusLabel,
  workspaceStatusTone,
  type WorkspaceEnvelope,
  type WorkspaceFilterPatch,
  type WorkspaceFilters,
  type WorkspaceNodeRef,
  type WorkspaceProjectSummary,
  type WorkspaceRunRef,
  type WorkspaceStatusFilter,
} from "./workspace-model";
import { RequirementStageBadge } from "../stage-chain/stage-badge";

const WS_COPY = CONSOLE_COPY.workspacePage;

const STATUS_FILTER_LABEL: Record<WorkspaceStatusFilter, string> = {
  all: WS_COPY.statusAll,
  unstarted: WS_COPY.statusUnstarted,
  started: WS_COPY.statusStarted,
  done: WS_COPY.statusDone,
  closed: WS_COPY.statusClosed,
};

export interface WorkspaceViewProps {
  filters?: {
    q?: string | null;
    status?: string | null;
    project?: string | null;
    page?: number | null;
  };
  onFiltersChange: (patch: WorkspaceFilterPatch) => void;
  /** Live pipeline state used only to link work items to their run; null when unavailable or demo. */
  pipeline?: {
    runs: readonly WorkspaceRunRef[];
    nodes: readonly WorkspaceNodeRef[];
  } | null;
  onOpenRun?: (runId: string, nodeId: string | null) => void;
}

async function fetchWorkspaceEnvelope(filters: WorkspaceFilters): Promise<WorkspaceEnvelope> {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.status !== "all") params.set("status", filters.status);
  if (filters.project !== "all") params.set("project", filters.project);
  if (filters.page > 1) params.set("page", String(filters.page));
  const query = params.toString();
  const raw = await api.request(`${WORKSPACE_ENDPOINT}${query ? `?${query}` : ""}`);
  const parsed = parseWorkspaceEnvelope(raw);
  if (!parsed) throw new Error(WS_COPY.unavailableGeneric);
  return parsed;
}

function WorkspaceLoading() {
  return (
    <div role="status" aria-busy="true" className="space-y-3.5">
      <div className="space-y-2">
        <div className="h-7 w-40 animate-pulse rounded-md bg-[#e2e8f0] motion-reduce:animate-none" />
        <div className="h-4 w-96 max-w-full animate-pulse rounded-md bg-[#eef2f7] motion-reduce:animate-none" />
      </div>
      <div className="grid grid-cols-1 gap-3 min-[1180px]:grid-cols-4">
        {[0, 1, 2, 3].map((item) => (
          <Panel key={item} className="h-[104px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
        ))}
      </div>
      <Panel className="h-[168px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
      <Panel className="h-[320px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
      <div className="flex items-center gap-2 text-[12px] text-[#64748b]">
        <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {WS_COPY.loading}
      </div>
    </div>
  );
}

function WorkspaceError({
  message,
  code,
  onRetry,
}: {
  message: string;
  code?: string;
  onRetry: () => void;
}) {
  return (
    <div className="grid min-h-[320px] place-items-center">
      <Panel className="w-full max-w-xl p-6">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#fef3f2] text-[#b42318]">
            <AlertTriangle className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-bold text-[#0f172a]">{WS_COPY.unavailableTitle}</h2>
            <p className="mt-1 text-[12.5px] leading-5 text-[#475569]">{message}</p>
            {code ? <p className="mt-1 font-mono text-[10.5px] text-[#94a3b8]">{code}</p> : null}
            <div className="mt-4">
              <button
                type="button"
                onClick={onRetry}
                className={cn(buttonClass.base, buttonClass.default)}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {WS_COPY.retry}
              </button>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}

function MetricCard({
  label,
  value,
  hint,
  icon,
  iconClass,
}: {
  label: string;
  value: number;
  hint: string;
  icon: ReactNode;
  iconClass: string;
}) {
  return (
    <Panel className="p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className={cardLabelClass}>{label}</div>
        <div className={cn("grid size-7 place-items-center rounded-lg", iconClass)}>{icon}</div>
      </div>
      <div className="mt-1 text-[22px] leading-7 font-bold tracking-[-0.2px] text-[#0f172a] tabular-nums">
        {value}
      </div>
      <div className="mt-0.5 text-[11px] text-[#64748b]">{hint}</div>
    </Panel>
  );
}

function ProjectCard({
  project,
  active,
  onSelect,
}: {
  project: WorkspaceProjectSummary;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "rounded-[10px] border p-3 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
        active
          ? "border-[#4f46e5] bg-[#eef2ff]"
          : "border-[#e2e8f0] bg-white hover:bg-[#f8fafc]",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <FolderKanban
            className={cn("size-3.5 shrink-0", active ? "text-[#4f46e5]" : "text-[#94a3b8]")}
            aria-hidden="true"
          />
          <span className="truncate text-[12.5px] font-semibold text-[#0f172a]">
            {project.title}
          </span>
        </span>
        <span className="font-mono text-[11px] text-[#475569]">{project.total}</span>
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[#eef2f7]">
        <span
          className="block h-full rounded-full bg-[#4f46e5]"
          style={{ width: `${Math.min(100, Math.max(0, project.progress))}%` }}
        />
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px] text-[#64748b]">
        <span>{WS_COPY.distributionProgress(project.done, project.total)}</span>
        <span className="font-mono">{WS_COPY.distributionPercent(project.progress)}</span>
      </div>
    </button>
  );
}

export function WorkspaceView({
  filters: rawFilters,
  onFiltersChange,
  pipeline = null,
  onOpenRun,
}: WorkspaceViewProps) {
  const filters = useMemo(
    () =>
      normalizeWorkspaceFilters({
        q: rawFilters?.q,
        status: rawFilters?.status,
        project: rawFilters?.project,
        page: rawFilters?.page,
      }),
    [rawFilters?.q, rawFilters?.status, rawFilters?.project, rawFilters?.page],
  );
  const runIndex = useMemo(
    () => (pipeline ? buildWorkspaceRunIndex(pipeline.runs, pipeline.nodes) : null),
    [pipeline],
  );
  const [searchDraft, setSearchDraft] = useState(filters.q);
  const onFiltersChangeRef = useRef(onFiltersChange);
  useEffect(() => {
    onFiltersChangeRef.current = onFiltersChange;
  }, [onFiltersChange]);

  useEffect(() => {
    setSearchDraft(filters.q);
  }, [filters.q]);

  useEffect(() => {
    const trimmed = searchDraft.trim();
    if (trimmed === filters.q) return;
    const timer = window.setTimeout(() => {
      onFiltersChangeRef.current({ q: trimmed, page: 1 });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q]);

  const query = useQuery({
    queryKey: [
      "custom-pipeline-console",
      "workspace",
      filters.q,
      filters.status,
      filters.project,
      filters.page,
    ],
    queryFn: () => fetchWorkspaceEnvelope(filters),
    placeholderData: (previousData) => previousData,
    retry: false,
  });

  if (query.isLoading) return <WorkspaceLoading />;

  const envelope = query.data ?? null;
  if (query.isError) {
    return (
      <WorkspaceError
        message={query.error instanceof Error ? query.error.message : WS_COPY.unavailableMessage}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (envelope && !envelope.available) {
    return (
      <WorkspaceError
        message={envelope.message}
        code={envelope.code}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!envelope || !envelope.available) {
    return (
      <WorkspaceError message={WS_COPY.loadingHint} onRetry={() => void query.refetch()} />
    );
  }

  const data = envelope;
  const refreshing = query.isFetching;
  const list = data.list;
  const from = list.total === 0 ? 0 : (list.page - 1) * list.page_size + 1;
  const to = Math.min(list.total, list.page * list.page_size);
  const totalPages = Math.max(1, list.total_pages);
  const hasActiveFilters =
    Boolean(filters.q) || filters.status !== "all" || filters.project !== "all";

  const selectProject = (project: WorkspaceProjectSummary) => {
    const next = filters.project === project.key ? "all" : project.key;
    onFiltersChange({ project: next, page: 1 });
  };

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className={headingClass}>{WS_COPY.title}</h1>
            <TonePill tone="indigo" dot={false} className="px-2 text-[10.5px]">
              {WS_COPY.realDataNote}
            </TonePill>
          </div>
          <p className={cn("mt-1 max-w-[840px]", subTextClass)}>{WS_COPY.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => void query.refetch()}
          disabled={refreshing}
          className={cn(buttonClass.base, buttonClass.default)}
        >
          <RefreshCw
            className={cn("size-3.5", refreshing ? "animate-spin motion-reduce:animate-none" : "")}
            aria-hidden="true"
          />
          {refreshing ? WS_COPY.refreshing : WS_COPY.refresh}
        </button>
      </div>

      {data.truncated ? (
        <div className="flex items-start gap-2 rounded-[10px] border border-[#fedf89] bg-[#fffaeb] px-3.5 py-2.5 text-[11.5px] leading-5 text-[#92400e]">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{WS_COPY.truncatedNotice}</span>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 min-[1180px]:grid-cols-4">
        <MetricCard
          label={WS_COPY.metricTotal}
          value={data.metrics.total}
          hint={WS_COPY.metricTotalHint(data.metrics.projects)}
          icon={<ListTodo className="size-3.5 text-[#4f46e5]" aria-hidden="true" />}
          iconClass="bg-[#eef2ff]"
        />
        <MetricCard
          label={WS_COPY.metricInProgress}
          value={data.metrics.in_progress}
          hint={WS_COPY.metricInProgressHint(data.metrics.not_started)}
          icon={<CircleDot className="size-3.5 text-[#0f766e]" aria-hidden="true" />}
          iconClass="bg-[#ccfbf1]"
        />
        <MetricCard
          label={WS_COPY.metricDone}
          value={data.metrics.done}
          hint={WS_COPY.metricDoneHint(data.metrics.closed)}
          icon={<Building2 className="size-3.5 text-[#16a34a]" aria-hidden="true" />}
          iconClass="bg-[#dcfce7]"
        />
        <MetricCard
          label={WS_COPY.metricUpdated}
          value={data.metrics.updated_last_7d}
          hint={WS_COPY.metricUpdatedHint(data.metrics.not_started, data.metrics.closed)}
          icon={<CalendarClock className="size-3.5 text-[#7c3aed]" aria-hidden="true" />}
          iconClass="bg-[#ede9fe]"
        />
      </div>

      <Panel>
        <PanelHeader title={WS_COPY.distributionTitle} subtitle={WS_COPY.distributionSub} />
        <div className="grid grid-cols-1 gap-2 p-3.5 min-[1180px]:grid-cols-3">
          {data.projects.map((project) => (
            <ProjectCard
              key={project.key}
              project={project}
              active={filters.project === project.key}
              onSelect={() => selectProject(project)}
            />
          ))}
        </div>
      </Panel>

      <Panel className="overflow-hidden">
        <PanelHeader title={WS_COPY.listTitle} subtitle={WS_COPY.listSub} />
        <div className="flex flex-wrap items-center gap-2 border-b border-[#eef2f7] px-3.5 py-2.5">
          <label className="relative min-w-[220px] flex-1">
            <span className="sr-only">{WS_COPY.searchLabel}</span>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[#94a3b8]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={WS_COPY.searchPlaceholder}
              aria-label={WS_COPY.searchLabel}
              className="h-[34px] w-full rounded-lg border border-[#e2e8f0] bg-white pr-2.5 pl-8 text-[12.5px] text-[#0f172a] placeholder:text-[#94a3b8] focus:border-[#4f46e5] focus:outline-none"
            />
          </label>
          <label className="flex items-center gap-1.5 text-[11.5px] text-[#64748b]">
            <span>{WS_COPY.projectFilterLabel}</span>
            <select
              value={filters.project}
              onChange={(event) =>
                onFiltersChange({ project: event.target.value, page: 1 })
              }
              aria-label={WS_COPY.projectFilterLabel}
              className="h-[34px] max-w-[220px] rounded-lg border border-[#e2e8f0] bg-white px-2 text-[12px] text-[#0f172a] focus:border-[#4f46e5] focus:outline-none"
            >
              <option value="all">{WS_COPY.projectAllOption}</option>
              {data.projects.map((project) => (
                <option key={project.key} value={project.key}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div
          className="flex flex-wrap items-center gap-1 border-b border-[#eef2f7] px-3.5 py-2"
          role="group"
          aria-label={WS_COPY.statusFilterLabel}
        >
          {WORKSPACE_STATUS_FILTERS.map((key) => {
            const active = filters.status === key;
            const count =
              key === "all" ? data.metrics.total : data.metrics.by_category[key];
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => onFiltersChange({ status: key, page: 1 })}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                  active
                    ? "bg-[#eef2ff] text-[#3730a3]"
                    : "text-[#64748b] hover:bg-[#f8fafc] hover:text-[#0f172a]",
                )}
              >
                {STATUS_FILTER_LABEL[key]}
                <span
                  className={cn(
                    "rounded-full px-1 text-[10px] tabular-nums",
                    active ? "bg-white text-[#4f46e5]" : "text-[#94a3b8]",
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {list.items.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <div className="text-[13px] font-semibold text-[#0f172a]">
              {data.total_all === 0 ? WS_COPY.emptyTitle : WS_COPY.emptyFilteredTitle}
            </div>
            <p className="mt-1 text-[12px] text-[#64748b]">
              {data.total_all === 0 ? WS_COPY.emptyHint : WS_COPY.emptyFilteredHint}
            </p>
            {data.total_all > 0 && hasActiveFilters ? (
              <button
                type="button"
                onClick={() => {
                  setSearchDraft("");
                  onFiltersChange({ q: "", status: "all", project: "all", page: 1 });
                }}
                className={cn(buttonClass.base, buttonClass.default, "mt-3")}
              >
                {WS_COPY.clearFilters}
              </button>
            ) : null}
          </div>
        ) : (
          <div>
            <div className="hidden grid-cols-[minmax(0,1.6fr)_96px_110px_120px_150px_80px] gap-3 border-b border-[#eef2f7] bg-[#f8fafc] px-4 py-2 text-[10.5px] font-semibold tracking-[0.5px] text-[#64748b] uppercase min-[1180px]:grid">
              <span>{WS_COPY.columns.item}</span>
              <span>{WS_COPY.columns.status}</span>
              <span>{WS_COPY.columns.assignee}</span>
              <span>{WS_COPY.columns.project}</span>
              <span>{WS_COPY.columns.pipeline}</span>
              <span>{WS_COPY.columns.updated}</span>
            </div>
            {list.items.map((item) => {
              const runMatch = runIndex ? lookupWorkspaceRun(runIndex, item) : null;
              const chainStage = workspaceChainStageOf(item);
              return (
                <div
                  key={item.id}
                  className="grid grid-cols-1 gap-2 border-b border-[#eef2f7] px-4 py-3 text-left transition-colors duration-150 last:border-b-0 hover:bg-[#f8fafc] motion-reduce:transition-none min-[1180px]:grid-cols-[minmax(0,1.6fr)_96px_110px_120px_150px_80px] min-[1180px]:items-center min-[1180px]:gap-3"
                >
                  <div className="min-w-0">
                    <AppLink
                      href={item.url}
                      aria-label={WS_COPY.openIssueLabel(item.identifier)}
                      className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-sm focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                    >
                      <MonoTag>{item.identifier}</MonoTag>
                      <span className="truncate text-[12.5px] font-semibold text-[#0f172a] hover:underline">
                        {item.title}
                      </span>
                    </AppLink>
                    {item.parent_id ? (
                      <div className="mt-1 text-[10.5px] text-[#94a3b8]">
                        {WS_COPY.parentHint(item.parent_identifier ?? item.parent_id.slice(0, 8))}
                      </div>
                    ) : null}
                  </div>
                  <div>
                    {chainStage ? (
                      <RequirementStageBadge stage={chainStage} />
                    ) : (
                      <TonePill tone={workspaceStatusTone(item.status_category)}>
                        {workspaceStatusLabel(item)}
                      </TonePill>
                    )}
                  </div>
                  <div className="truncate text-[11.5px] text-[#334155]">
                    {workspaceAssigneeLabel(item)}
                  </div>
                  <div className="truncate text-[11.5px] text-[#475569]">
                    {workspaceProjectLabel(item)}
                  </div>
                  <div className="min-w-0">
                    {runIndex === null ? (
                      <span
                        className="text-[11px] text-[#94a3b8]"
                        title={WS_COPY.pipelineUnknownHint}
                      >
                        {WS_COPY.pipelineUnknown}
                      </span>
                    ) : runMatch ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span title={runMatch.runTitle}>
                          <TonePill tone={RUN_STATUS_TONE[runMatch.status]}>
                            {RUN_STATUS_LABEL[runMatch.status]}
                          </TonePill>
                        </span>
                        {onOpenRun ? (
                          <button
                            type="button"
                            onClick={() => onOpenRun(runMatch.runId, runMatch.nodeId)}
                            aria-label={WS_COPY.openRunLabel(runMatch.runTitle)}
                            className="rounded-sm text-[11px] font-semibold text-[#4f46e5] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none"
                          >
                            {WS_COPY.pipelineOpenRun}
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <span
                        className="text-[11px] text-[#94a3b8]"
                        title={WS_COPY.pipelineNoRunHint}
                      >
                        {WS_COPY.pipelineNoRun}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#94a3b8]">
                    {formatRelative(item.updated_at)}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eef2f7] px-3.5 py-2.5 text-[11.5px] text-[#64748b]">
          <span>
            {list.total === 0
              ? WS_COPY.pageEmpty
              : WS_COPY.pageRange(from, to, list.total)}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={list.page <= 1}
              onClick={() => onFiltersChange({ page: Math.max(1, list.page - 1) })}
              className={cn(buttonClass.base, buttonClass.default, buttonClass.small)}
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
              {WS_COPY.prevPage}
            </button>
            <span className="font-mono text-[11px] text-[#475569]">
              {WS_COPY.pageNumber(list.page, totalPages)}
            </span>
            <button
              type="button"
              disabled={!list.has_more}
              onClick={() => onFiltersChange({ page: list.page + 1 })}
              className={cn(buttonClass.base, buttonClass.default, buttonClass.small)}
            >
              {WS_COPY.nextPage}
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
