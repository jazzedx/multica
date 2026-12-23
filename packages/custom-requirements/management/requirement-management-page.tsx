"use client";

import { useMemo, useState } from "react";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { paths, useRequiredWorkspaceSlug } from "@multica/core/paths";
import type { ManagedRequirementNode } from "./model";
import { cn } from "@multica/ui/lib/utils";
import { useOptionalNavigation } from "@multica/views/navigation";
import { workbenchUrl } from "../cockpit/workbench-model";
import { MANAGEMENT_COPY as COPY } from "./copy";
import { HierarchyTable } from "./hierarchy-table";
import { ManualRequirementDialog } from "./manual-requirement-dialog";
import {
  DEFAULT_MANAGEMENT_QUERY,
  MANAGEMENT_PHASE_FILTERS,
  MANAGEMENT_PRIORITIES,
  MANAGEMENT_SOURCES,
  hasActiveFilters,
  managementUrl,
  parseManagementQuery,
  type ManagementPhaseFilter,
  type ManagementQuery,
  type ManagementSource,
} from "./model";
import { RequirementDetailPanel } from "./requirement-detail-panel";
import { useManagementRequirements } from "./use-management-requirements";

const SOURCE_OPTIONS: readonly ManagementSource[] = MANAGEMENT_SOURCES;

function StateCard({
  text,
  title,
  hint,
  tone,
  role,
  loading = false,
  action,
}: {
  text?: string;
  title?: string;
  hint?: string;
  tone?: "destructive";
  role?: "status" | "alert";
  loading?: boolean;
  action?: React.ReactNode;
}) {
  const destructive = tone === "destructive";
  return (
    <div
      role={role}
      className={cn(
        "grid min-h-48 place-items-center rounded-xl border border-dashed p-8 text-center",
        destructive
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : "text-muted-foreground",
      )}
    >
      <div className="grid max-w-md justify-items-center gap-2">
        {title ? <p className="text-title-sm font-semibold text-foreground">{title}</p> : null}
        {text ? (
          <p className="flex items-center gap-2 text-body">
            {loading ? (
              <LoaderCircle
                className="size-4 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : destructive ? (
              <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
            ) : null}
            {text}
          </p>
        ) : null}
        {hint ? <p className="text-caption text-muted-foreground">{hint}</p> : null}
        {action}
      </div>
    </div>
  );
}

function MetricCard({
  label,
  value,
  breakdown,
  alert = false,
}: {
  label: string;
  value: number;
  breakdown: string;
  alert?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-xl border bg-card p-3">
      <div className="text-caption text-muted-foreground">{label}</div>
      <div
        className={cn(
          "mt-1 text-title font-semibold tabular-nums",
          alert ? "text-destructive" : "text-foreground",
        )}
      >
        {value}
      </div>
      <div className="mt-0.5 min-w-0 break-words text-caption text-muted-foreground">
        {breakdown}
      </div>
    </div>
  );
}

function FilterBar({
  query,
  projects,
  onChange,
  onClear,
}: {
  query: ManagementQuery;
  projects: ReadonlyArray<{ id: string; title: string }>;
  onChange: (patch: Partial<ManagementQuery>) => void;
  onClear: () => void;
}) {
  const selectClass =
    "h-8 min-w-0 rounded-md border bg-background px-2 text-label text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
  return (
    <div
      role="search"
      aria-label={COPY.filtersLabel}
      className="flex min-w-0 flex-wrap items-center gap-2"
    >
      <label className="flex min-w-0 flex-1 items-center gap-1.5 text-caption text-muted-foreground">
        <span className="sr-only">{COPY.searchLabel}</span>
        <input
          type="search"
          aria-label={COPY.searchLabel}
          placeholder={COPY.searchPlaceholder}
          value={query.q}
          onChange={(event) => onChange({ q: event.target.value })}
          className="h-8 min-w-40 flex-1 rounded-md border bg-background px-2.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        />
      </label>
      <select
        aria-label={COPY.projectLabel}
        value={query.project}
        onChange={(event) => onChange({ project: event.target.value })}
        className={selectClass}
      >
        <option value="">{COPY.projectAll}</option>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.title}
          </option>
        ))}
      </select>
      <select
        aria-label={COPY.sourceLabel}
        value={query.source}
        onChange={(event) => onChange({ source: event.target.value as ManagementQuery["source"] })}
        className={selectClass}
      >
        <option value="all">{COPY.sourceAll}</option>
        {SOURCE_OPTIONS.map((source) => (
          <option key={source} value={source}>
            {COPY.sources[source]}
          </option>
        ))}
      </select>
      <select
        aria-label={COPY.priorityLabel}
        value={query.priority}
        onChange={(event) => onChange({ priority: event.target.value as ManagementQuery["priority"] })}
        className={selectClass}
      >
        <option value="all">{COPY.priorityAll}</option>
        {MANAGEMENT_PRIORITIES.map((priority) => (
          <option key={priority} value={priority}>
            {priority}
          </option>
        ))}
      </select>
      <label className="flex items-center gap-1.5 text-label">
        <input
          type="checkbox"
          checked={query.blocked}
          onChange={(event) => onChange({ blocked: event.target.checked })}
          className="size-4 rounded-sm border accent-primary focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        />
        <span>{COPY.blockedLabel}</span>
      </label>
      {hasActiveFilters(query) ? (
        <Button type="button" size="xs" variant="outline" onClick={onClear}>
          {COPY.clearFilters}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Requirement management ledger: Epic → Feature/Story → dev Issue across the
 * workspace, with phase tabs, filters, URL-persisted selection and a right-hand
 * chain detail. Creation/editing stays in the three workbenches this page links to.
 */
export function RequirementManagementPage() {
  const navigation = useOptionalNavigation();
  const slug = useRequiredWorkspaceSlug();
  const basePath = paths.workspace(slug).cockpitRequirements();
  const [localQuery, setLocalQuery] = useState<ManagementQuery>(DEFAULT_MANAGEMENT_QUERY);
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [manualOpen, setManualOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const searchString = navigation ? navigation.searchParams.toString() : "";
  const query = useMemo<ManagementQuery>(() => {
    if (navigation) return parseManagementQuery(searchString);
    return localQuery;
  }, [navigation, searchString, localQuery]);

  const state = useManagementRequirements(query);
  const projectTitles = useMemo(
    () => new Map(state.projects.map((project) => [project.id, project.title])),
    [state.projects],
  );

  const updateQuery = (patch: Partial<ManagementQuery>) => {
    const next: ManagementQuery = { ...query, ...patch };
    if (navigation) {
      navigation.replace(managementUrl(basePath, next));
    } else {
      setLocalQuery(next);
    }
  };

  const clearFilters = () =>
    updateQuery({ source: "all", project: "", priority: "all", blocked: false, q: "" });

  const clearAllFilters = () =>
    updateQuery({
      phase: "all",
      source: "all",
      project: "",
      priority: "all",
      blocked: false,
      q: "",
    });

  const openWorkbench = (
    workbench: "research" | "docs" | "dev",
    req: string | null = null,
    zone: string | null = null,
    project: string | null = query.project || null,
  ) => {
    if (!navigation) return;
    navigation.push(
      workbenchUrl(slug, workbench, {
        project,
        req,
        zone,
      }),
    );
  };

  const openDocsFor = (node: ManagedRequirementNode) => {
    const epic = state.nodes.find(
      (candidate) =>
        candidate.requirement.id === node.requirement.id ||
        candidate.requirement.id === node.parentId,
    );
    const target = epic ?? node;
    openWorkbench(
      "docs",
      target.requirement.id,
      null,
      target.requirement.projectId ?? (query.project || null),
    );
  };

  const openDevFor = (node: ManagedRequirementNode) => {
    const isFeature = node.parentId !== null;
    openWorkbench(
      "dev",
      node.requirement.id,
      isFeature ? "issues" : null,
      node.requirement.projectId ?? (query.project || null),
    );
  };

  const toggleCollapse = (epicId: string) => {
    setCollapsedIds((current) => {
      const next = new Set(current);
      if (next.has(epicId)) next.delete(epicId);
      else next.add(epicId);
      return next;
    });
  };

  const header = (
    <header className="flex min-w-0 flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-heading text-title font-semibold">{COPY.pageTitle}</h1>
        <p className="mt-1 max-w-3xl text-caption text-muted-foreground">{COPY.pageHint}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setManualOpen(true)}>
          {COPY.manualOpen}
        </Button>
        <Button type="button" size="sm" onClick={() => openWorkbench("research", null, "output")}>
          {COPY.createEpic}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() =>
            openWorkbench(
              "docs",
              state.selectedEpic?.requirement.id ?? null,
              null,
              state.selectedEpic?.requirement.projectId ?? (query.project || null),
            )
          }
        >
          {COPY.openDocsWorkbench}
        </Button>
      </div>
    </header>
  );

  const createEpicAction = (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Button type="button" size="sm" variant="outline" onClick={() => setManualOpen(true)}>
        {COPY.manualOpen}
      </Button>
      <Button type="button" size="sm" onClick={() => openWorkbench("research", null, "output")}>
        {COPY.createEpic}
      </Button>
    </div>
  );

  let body: React.ReactNode;
  if (state.isLoading) {
    body = <StateCard role="status" text={COPY.loading} loading />;
  } else if (state.isError) {
    body = (
      <StateCard
        role="alert"
        text={COPY.loadFailed}
        tone="destructive"
        action={
          <Button type="button" variant="outline" size="sm" onClick={state.refresh}>
            {COPY.retry}
          </Button>
        }
      />
    );
  } else if (state.notSeeded) {
    body = (
      <StateCard
        title={COPY.notSeededTitle}
        hint={COPY.notSeededHint}
        action={
          <Button type="button" variant="outline" size="sm" onClick={state.refresh}>
            {COPY.retry}
          </Button>
        }
      />
    );
  } else if (state.nodes.length === 0) {
    body = <StateCard title={COPY.emptyTitle} hint={COPY.emptyHint} action={createEpicAction} />;
  } else {
    const { metrics } = state;
    const otherSources =
      metrics.epicsBySource.docs + metrics.epicsBySource.dev + metrics.epicsBySource.unknown;
    body = (
      <>
        <div className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            label={COPY.metrics.epics}
            value={metrics.epics}
            breakdown={COPY.metrics.epicsBreakdown(
              metrics.epicsBySource.research,
              metrics.epicsBySource.manual,
              otherSources,
            )}
          />
          <MetricCard
            label={COPY.metrics.features}
            value={metrics.features}
            breakdown={COPY.metrics.featuresBreakdown(metrics.featuresWithoutIssue)}
          />
          <MetricCard
            label={COPY.metrics.devIssues}
            value={metrics.devIssues}
            breakdown={COPY.metrics.devIssuesBreakdown(
              metrics.devIssuesInProgress,
              metrics.devIssuesDone,
            )}
          />
          <MetricCard
            label={COPY.metrics.blocked}
            value={metrics.blocked}
            breakdown={COPY.metrics.blockedBreakdown(metrics.blocked)}
            alert={metrics.blocked > 0}
          />
        </div>

        <div
          role="tablist"
          aria-label={COPY.tabsLabel}
          className="flex min-w-0 flex-wrap items-center gap-1 self-start rounded-lg bg-muted/60 p-1"
        >
          {MANAGEMENT_PHASE_FILTERS.map((phase: ManagementPhaseFilter) => {
            const active = query.phase === phase;
            return (
              <button
                key={phase}
                type="button"
                role="tab"
                data-phase={phase}
                aria-selected={active}
                onClick={() => updateQuery({ phase })}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  "hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                  active ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground",
                )}
              >
                <span>{COPY.tabs[phase]}</span>
                <span className="text-caption tabular-nums text-muted-foreground">
                  {state.counts[phase]}
                </span>
              </button>
            );
          })}
        </div>

        <FilterBar
          query={query}
          projects={state.projects.map((project) => ({ id: project.id, title: project.title }))}
          onChange={updateQuery}
          onClear={clearFilters}
        />

        <div className="flex min-h-0 flex-1 flex-col gap-3 xl:flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            {state.visible.length === 0 ? (
              <div className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-center">
                <div className="grid justify-items-center gap-2">
                  <p className="text-body text-muted-foreground">{COPY.noMatch}</p>
                  {hasActiveFilters(query) || query.phase !== "all" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={clearAllFilters}
                    >
                      {COPY.clearFilters}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <HierarchyTable
                nodes={state.visible}
                selectedId={state.selected?.requirement.id ?? null}
                collapsedIds={collapsedIds}
                projectTitles={projectTitles}
                onToggleCollapse={toggleCollapse}
                onSelect={(node) => updateQuery({ req: node.requirement.id })}
                onOpenDocs={openDocsFor}
                onOpenDev={openDevFor}
              />
            )}
            <p className="text-caption text-muted-foreground">
              {COPY.summary(state.visible.length)}
              {state.total > state.loaded
                ? ` · ${COPY.pageTruncated(state.loaded, state.total)}`
                : null}
            </p>
          </div>
          {state.selected ? (
            <RequirementDetailPanel
              node={state.selected}
              epic={state.selectedEpic}
              workflows={state.workflows}
              statusNames={state.statusNames}
              projectTitles={projectTitles}
              hiddenNotice={state.selectedHidden}
              onClearFilters={clearAllFilters}
              onOpenResearch={() => {
                const epic = state.selectedEpic ?? state.selected;
                openWorkbench(
                  "research",
                  epic ? epic.requirement.id : null,
                  epic ? "output" : null,
                  epic?.requirement.projectId ?? (query.project || null),
                );
              }}
              onOpenDocs={openDocsFor}
              onOpenDev={openDevFor}
            />
          ) : (
            <aside
              aria-label={COPY.detail.title}
              className="grid min-h-40 min-w-0 place-items-center rounded-xl border border-dashed p-4 text-center text-caption text-muted-foreground xl:w-[372px] xl:shrink-0"
            >
              {COPY.detail.selectHint}
            </aside>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto bg-background p-4 text-foreground sm:p-6">
      {header}
      {notice ? (
        <p
          role="status"
          className="min-w-0 break-words rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground"
        >
          {notice}
        </p>
      ) : null}
      {state.devIssuesError ? (
        <p role="status" className="text-caption text-muted-foreground">
          {COPY.devIssuesLoadFailed}
        </p>
      ) : null}
      {body}
      <ManualRequirementDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        wsId={state.wsId}
        projects={state.projects}
        workflows={state.workflows}
        defaultProjectId={query.project || (state.projects.length === 1 ? state.projects[0]!.id : "")}
        onCreated={(identifier) => {
          setNotice(COPY.manualCreated(identifier));
          state.refresh();
        }}
      />
    </div>
  );
}
