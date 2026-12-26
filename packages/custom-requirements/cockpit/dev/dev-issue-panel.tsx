"use client";

import {
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { issueStatusListOptions } from "@multica/core/issue-statuses";
import { issueWorkflowListOptions, resolveProjectWorkflow } from "@multica/core/issue-workflows";
import { childrenByParentsOptions, useCreateIssue } from "@multica/core/issues";
import { projectListOptions } from "@multica/core/projects/queries";
import type { Issue, IssuePriority, IssueWorkflow, Project } from "@multica/core/types";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@multica/ui/components/ui/sheet";
import { cn } from "@multica/ui/lib/utils";
import {
  buildRequirementHierarchy,
  canCreateDevIssue,
  devIssueDraft,
  devStageTrack,
  devWorkflowStart,
  featureEntriesOf,
  isBlockedDevIssue,
  isDoneDevIssue,
  type FeatureDevState,
  type ManagedDevIssue,
  type ManagedFeatureEntry,
} from "../../management/model";
import { DEV_COPY } from "./copy";
import { workbenchUrl, type WorkbenchRequirement } from "../workbench-model";

const COPY = DEV_COPY.issueZone;

const DEV_STATE_FILTERS: readonly ("all" | FeatureDevState)[] = [
  "all",
  "needs_docs",
  "no_issue",
  "in_dev",
  "blocked",
  "done",
];

export interface DevIssuePanelProps {
  wsId: string;
  slug: string;
  project: Project;
  /** Every requirement of the current project (Epics and Feature/Story). */
  requirements: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
}

const EMPTY_CHILDREN: ReadonlyMap<string, readonly Issue[]> = new Map();

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function featureEntryOf(
  entries: readonly ManagedFeatureEntry[],
  selected: WorkbenchRequirement | null,
): ManagedFeatureEntry | null {
  if (!selected) return null;
  return (
    entries.find(
      (entry) =>
        entry.feature.requirement.id === selected.id ||
        (selected.issueId && entry.feature.requirement.issueId === selected.issueId),
    ) ?? null
  );
}

function stageTrackOf(
  issue: ManagedDevIssue,
  workflows: readonly IssueWorkflow[],
  statusNames: Readonly<Record<string, string>>,
) {
  const workflow = issue.workflowId
    ? workflows.find((entry) => entry.id === issue.workflowId) ?? null
    : null;
  return devStageTrack(workflow, issue.statusKey, statusNames);
}

function IssuePipelineCard({
  issue,
  workflows,
  statusNames,
  projectTitles,
}: {
  issue: ManagedDevIssue;
  workflows: readonly IssueWorkflow[];
  statusNames: Readonly<Record<string, string>>;
  projectTitles: ReadonlyMap<string, string>;
}) {
  const track = stageTrackOf(issue, workflows, statusNames);
  const blocked = isBlockedDevIssue(issue);
  const done = isDoneDevIssue(issue);
  return (
    <li data-linked-issue={issue.id} className="min-w-0 rounded-lg border bg-card p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-mono text-caption text-muted-foreground">{issue.id}</span>
        <span className="min-w-0 break-words text-label font-medium">{issue.title}</span>
        <Badge variant={blocked ? "destructive" : done ? "secondary" : "outline"}>
          {issue.statusLabel}
        </Badge>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-2 text-caption text-muted-foreground">
        <span>
          {issue.projectId
            ? (issue.projectTitle ?? projectTitles.get(issue.projectId) ?? issue.projectId)
            : COPY.projectFallback}
        </span>
        <span aria-hidden="true">{"·"}</span>
        <span>{issue.workflowName ?? COPY.workflowFallback}</span>
      </div>
      {track.length > 0 ? (
        <ol aria-label={COPY.stageTrackLabel(issue.id)} className="mt-1.5 flex flex-wrap gap-1">
          {track.map((step) => (
            <li
              key={step.key}
              data-stage-state={step.state}
              className={cn(
                "rounded-md border px-1.5 py-0.5 text-caption",
                step.state === "current"
                  ? "border-primary bg-primary/10 font-medium text-primary"
                  : step.state === "done"
                    ? "bg-muted text-foreground"
                    : "border-border text-muted-foreground",
              )}
            >
              {step.label}
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/**
 * Feature/Story → Multica Issue: the dev workbench input queue. Only
 * Feature/Story items (L1) enter the queue; creating an issue parents it under
 * the Feature/Story (no 需求 label), targets a project and starts on the bound
 * workflow's first column (`workflowStartStatus`).
 */
export function DevIssuePanel({
  wsId,
  slug,
  project,
  requirements,
  selected,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
}: DevIssuePanelProps) {
  const queryClient = useQueryClient();
  const createIssue = useCreateIssue();
  const projectsQuery = useQuery(projectListOptions(wsId));
  const workflowsQuery = useQuery(issueWorkflowListOptions(wsId));
  const statusesQuery = useQuery(issueStatusListOptions(wsId));

  const projects = useMemo(
    () => (projectsQuery.data ?? []) as Project[],
    [projectsQuery.data],
  );
  const workflows = useMemo<readonly IssueWorkflow[]>(
    () => workflowsQuery.data ?? [],
    [workflowsQuery.data],
  );
  const statusNames = useMemo(
    () =>
      Object.fromEntries((statusesQuery.data ?? []).map((entry) => [entry.key, entry.name])) as Record<
        string,
        string
      >,
    [statusesQuery.data],
  );
  const statusCategories = useMemo(
    () =>
      Object.fromEntries(
        (statusesQuery.data ?? []).map((entry) => [entry.key, entry.category]),
      ) as Record<string, "unstarted" | "started" | "done" | "closed">,
    [statusesQuery.data],
  );
  const projectTitles = useMemo(
    () => new Map(projects.map((entry) => [entry.id, entry.title])),
    [projects],
  );

  const featureIssueIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of requirements) {
      if (row.issueId && row.level === "L1") ids.add(row.issueId);
    }
    return [...ids].sort();
  }, [requirements]);

  const childrenQuery = useQuery(
    childrenByParentsOptions(wsId, featureIssueIds, queryClient),
  );
  const devIssuesByParentId = childrenQuery.data ?? EMPTY_CHILDREN;

  const entries = useMemo(() => {
    const nodes = buildRequirementHierarchy({
      requirements,
      devIssuesByParentId,
      projects,
      workflows,
      statusNames,
      statusCategories,
    });
    return featureEntriesOf(nodes);
  }, [requirements, devIssuesByParentId, projects, workflows, statusNames, statusCategories]);

  const active = useMemo(() => featureEntryOf(entries, selected), [entries, selected]);
  const activeFeature = active?.feature ?? null;
  const activeEpic = active?.epic ?? null;
  const activeFeatureId = activeFeature?.requirement.id ?? "";

  const [filter, setFilter] = useState<"all" | FeatureDevState>("all");
  const [queueOpen, setQueueOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [targetProjectId, setTargetProjectId] = useState(project.id);
  const [priority, setPriority] = useState<IssuePriority>("medium");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setShowForm(false);
    setNotice(null);
    setError(null);
  }, [activeFeatureId]);

  useEffect(() => {
    if (!activeFeature || !activeEpic) return;
    const draft = devIssueDraft(activeFeature, activeEpic);
    setTitle(draft.title);
    setDescription(draft.description);
    setTargetProjectId(project.id);
    setPriority("medium");
    setError(null);
  }, [activeFeature, activeEpic, project.id]);

  const stateCounts = useMemo(() => {
    const counts: Record<"all" | FeatureDevState, number> = {
      all: entries.length,
      needs_docs: 0,
      no_issue: 0,
      in_dev: 0,
      blocked: 0,
      done: 0,
    };
    for (const entry of entries) counts[entry.feature.devState] += 1;
    return counts;
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter !== "all" && entry.feature.devState !== filter) return false;
      if (!needle) return true;
      const feature = entry.feature.requirement;
      return (
        feature.id.toLowerCase().includes(needle) ||
        feature.title.toLowerCase().includes(needle) ||
        entry.epic.requirement.id.toLowerCase().includes(needle) ||
        entry.epic.requirement.title.toLowerCase().includes(needle)
      );
    });
  }, [entries, filter, search]);

  const targetProject = useMemo(
    () => projects.find((entry) => entry.id === targetProjectId) ?? null,
    [projects, targetProjectId],
  );
  const workflow = useMemo(
    () => resolveProjectWorkflow(workflows, targetProject),
    [workflows, targetProject],
  );
  const start = useMemo(() => devWorkflowStart(workflow, statusNames), [workflow, statusNames]);

  const hasDevIssues = (activeFeature?.devIssues.length ?? 0) > 0;
  const needsDocs = activeFeature ? !canCreateDevIssue(activeFeature) : false;
  const formVisible = Boolean(activeFeature) && !needsDocs && (!hasDevIssues || showForm);
  const queriesReady = !projectsQuery.isLoading && !workflowsQuery.isLoading;

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeFeature || creating) return;
    if (!title.trim()) {
      setError(COPY.titleRequired);
      return;
    }
    if (!targetProject) {
      setError(COPY.projectRequired);
      return;
    }
    const parentIssueId = activeFeature.requirement.issueId;
    if (!parentIssueId) {
      setError(COPY.parentUnavailable);
      return;
    }
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createIssue.mutateAsync({
        title: title.trim(),
        description: description.trim() || undefined,
        project_id: targetProject.id,
        parent_issue_id: parentIssueId,
        status: start.key,
        priority,
      });
      const createdId = created.identifier || created.id;
      setNotice(COPY.created(createdId));
      setShowForm(false);
      await childrenQuery.refetch();
      onChanged();
    } catch (cause) {
      setError(`${COPY.createFailed}${errorText(cause)}`);
    } finally {
      setCreating(false);
    }
  };

  const inputClass =
    "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

  const docsHref = workbenchUrl(slug, "docs", { project: project.id });

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="min-w-0">
        <h2 className="font-heading text-title-sm font-semibold">{COPY.title}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{COPY.hint}</p>
      </div>

      <div
        className="@container/wb flex min-h-0 min-w-0 flex-1 flex-col"
        data-issue-panel
      >
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-3 @min-[812px]/wb:grid-cols-[240px_minmax(0,1fr)]">
        <div className="col-span-full @min-[812px]/wb:hidden">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-queue-toggle
            onClick={() => setQueueOpen(true)}
          >
            {COPY.queueToggle(entries.length)}
          </Button>
        </div>

        <section
          aria-label={COPY.queueTitle}
          className="hidden min-h-0 min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 @min-[812px]/wb:flex"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h3 className="text-label font-semibold">{COPY.queueTitle}</h3>
            <span className="text-caption tabular-nums text-muted-foreground">
              {`${filteredEntries.length} / ${entries.length}`}
            </span>
          </div>
          <label className="block">
            <span className="sr-only">{COPY.stateFilterLabel}</span>
            <select
              aria-label={COPY.stateFilterLabel}
              data-issue-state-filter
              value={filter}
              onChange={(event) => setFilter(event.target.value as "all" | FeatureDevState)}
              className={inputClass}
            >
              {DEV_STATE_FILTERS.map((key) => (
                <option key={key} value={key}>
                  {`${key === "all" ? COPY.filterAll : COPY.devStates[key]}（${stateCounts[key]}）`}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="sr-only">{COPY.searchLabel}</span>
            <input
              type="search"
              aria-label={COPY.searchLabel}
              placeholder={COPY.searchPlaceholder}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className={inputClass}
            />
          </label>
          {entries.length === 0 ? (
            <div className="grid gap-2 rounded-lg border border-dashed p-3 text-caption text-muted-foreground">
              <p>{COPY.queueEmpty}</p>
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="self-start"
                onClick={() => onOpenWorkbench(docsHref)}
              >
                {COPY.goDocs}
              </Button>
            </div>
          ) : filteredEntries.length === 0 ? (
            <p className="text-caption text-muted-foreground">{COPY.noMatch}</p>
          ) : (
            <ul className="grid min-h-0 gap-1.5 overflow-y-auto">
              {filteredEntries.map((entry) => {
                const feature = entry.feature;
                const row = feature.requirement;
                const isActive = activeFeatureId === row.id;
                const linked = feature.devIssues;
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      data-feature={row.id}
                      aria-pressed={isActive}
                      onClick={() => onSelectRequirement(row.id)}
                      className={cn(
                        "w-full min-w-0 rounded-lg border p-2 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                        isActive ? "border-primary bg-primary/5" : "bg-background",
                      )}
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        <Badge variant="outline">{COPY.levelBadge[row.level]}</Badge>
                        <span className="font-mono text-caption text-muted-foreground">{row.id}</span>
                        <span className="min-w-0 break-words text-label font-medium">{row.title}</span>
                      </div>
                      <div className="mt-1 truncate text-caption text-muted-foreground">
                        {`${COPY.parentEpic}: ${entry.epic.requirement.id} ${entry.epic.requirement.title}`}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge
                          variant={
                            feature.devState === "blocked"
                              ? "destructive"
                              : feature.devState === "in_dev" || feature.devState === "done"
                                ? "secondary"
                                : "outline"
                          }
                        >
                          {COPY.devStates[feature.devState]}
                        </Badge>
                        {linked.length > 0 ? (
                          <Badge variant="secondary">
                            {COPY.linkedIssueCount(linked.length)}
                          </Badge>
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <Sheet open={queueOpen} onOpenChange={setQueueOpen}>
          <SheetContent side="left" className="w-[min(320px,85vw)] overflow-y-auto">
            <SheetHeader>
              <SheetTitle>{COPY.queueSheetTitle}</SheetTitle>
            </SheetHeader>
            <div className="flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto px-4 pb-4">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 className="text-label font-semibold">{COPY.queueTitle}</h3>
                <span className="text-caption tabular-nums text-muted-foreground">
                  {`${filteredEntries.length} / ${entries.length}`}
                </span>
              </div>
              <label className="block">
                <span className="sr-only">{COPY.stateFilterLabel}</span>
                <select
                  aria-label={COPY.stateFilterLabel}
                  data-issue-state-filter
                  value={filter}
                  onChange={(event) => setFilter(event.target.value as "all" | FeatureDevState)}
                  className={inputClass}
                >
                  {DEV_STATE_FILTERS.map((key) => (
                    <option key={key} value={key}>
                      {`${key === "all" ? COPY.filterAll : COPY.devStates[key]}（${stateCounts[key]}）`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="sr-only">{COPY.searchLabel}</span>
                <input
                  type="search"
                  aria-label={COPY.searchLabel}
                  placeholder={COPY.searchPlaceholder}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className={inputClass}
                />
              </label>
              {entries.length === 0 ? (
                <div className="grid gap-2 rounded-lg border border-dashed p-3 text-caption text-muted-foreground">
                  <p>{COPY.queueEmpty}</p>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="self-start"
                    onClick={() => onOpenWorkbench(docsHref)}
                  >
                    {COPY.goDocs}
                  </Button>
                </div>
              ) : filteredEntries.length === 0 ? (
                <p className="text-caption text-muted-foreground">{COPY.noMatch}</p>
              ) : (
                <ul className="grid min-h-0 gap-1.5 overflow-y-auto">
                  {filteredEntries.map((entry) => {
                    const feature = entry.feature;
                    const row = feature.requirement;
                    const isActive = activeFeatureId === row.id;
                    const linked = feature.devIssues;
                    return (
                      <li key={row.id}>
                        <button
                          type="button"
                          data-feature={row.id}
                          aria-pressed={isActive}
                          onClick={() => onSelectRequirement(row.id)}
                          className={cn(
                            "w-full min-w-0 rounded-lg border p-2 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                            isActive ? "border-primary bg-primary/5" : "bg-background",
                          )}
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-1">
                            <Badge variant="outline">{COPY.levelBadge[row.level]}</Badge>
                            <span className="font-mono text-caption text-muted-foreground">{row.id}</span>
                            <span className="min-w-0 break-words text-label font-medium">{row.title}</span>
                          </div>
                          <div className="mt-1 truncate text-caption text-muted-foreground">
                            {`${COPY.parentEpic}: ${entry.epic.requirement.id} ${entry.epic.requirement.title}`}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            <Badge
                              variant={
                                feature.devState === "blocked"
                                  ? "destructive"
                                  : feature.devState === "in_dev" || feature.devState === "done"
                                    ? "secondary"
                                    : "outline"
                              }
                            >
                              {COPY.devStates[feature.devState]}
                            </Badge>
                            {linked.length > 0 ? (
                              <Badge variant="secondary">
                                {COPY.linkedIssueCount(linked.length)}
                              </Badge>
                            ) : null}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </SheetContent>
        </Sheet>

        <section
          aria-label={COPY.createTitle}
          className="min-h-0 min-w-0 rounded-xl border bg-card p-4"
        >
          {activeFeature && activeEpic ? (
            <div className="grid gap-3">
              <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant="outline">{COPY.levelBadge[activeFeature.requirement.level]}</Badge>
                  <span className="font-mono text-caption text-muted-foreground">
                    {activeFeature.requirement.id}
                  </span>
                  <h3 className="min-w-0 break-words text-title-sm font-semibold">
                    {activeFeature.requirement.title}
                  </h3>
                </div>
                <p className="mt-1 text-caption text-muted-foreground">
                  {`${COPY.parentEpic}: ${activeEpic.requirement.id} ${activeEpic.requirement.title}`}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  <Badge
                    variant={
                      activeFeature.devState === "blocked"
                        ? "destructive"
                        : activeFeature.devState === "in_dev" || activeFeature.devState === "done"
                          ? "secondary"
                          : "outline"
                    }
                  >
                    {COPY.devStates[activeFeature.devState]}
                  </Badge>
                  {hasDevIssues ? (
                    <Badge variant="secondary">
                      {COPY.linkedIssueCount(activeFeature.devIssues.length)}
                    </Badge>
                  ) : null}
                </div>
              </div>

              {notice ? (
                <p
                  role="status"
                  className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground"
                >
                  {notice}
                </p>
              ) : null}

              {needsDocs ? (
                <p className="rounded-lg border border-dashed px-3 py-3 text-caption text-muted-foreground">
                  {COPY.needsDocsNotice}
                </p>
              ) : formVisible ? (
                <form aria-label={COPY.createTitle} onSubmit={submitCreate} className="grid gap-3">
                  <label className="grid gap-1 text-caption">
                    <span className="font-medium text-foreground">{COPY.fieldTitle}</span>
                    <input
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      className={inputClass}
                    />
                  </label>
                  <label className="grid gap-1 text-caption">
                    <span className="font-medium text-foreground">{COPY.fieldDescription}</span>
                    <textarea
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      rows={4}
                      className={inputClass}
                    />
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="grid gap-1 text-caption">
                      <span className="font-medium text-foreground">{COPY.fieldProject}</span>
                      <select
                        value={targetProjectId}
                        onChange={(event) => setTargetProjectId(event.target.value)}
                        className={inputClass}
                      >
                        <option value="" disabled>
                          {COPY.fieldProjectPlaceholder}
                        </option>
                        {projects.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-caption">
                      <span className="font-medium text-foreground">{COPY.fieldPriority}</span>
                      <select
                        value={priority}
                        onChange={(event) => setPriority(event.target.value as IssuePriority)}
                        className={inputClass}
                      >
                        {(
                          ["urgent", "high", "medium", "low", "none"] as const
                        ).map((value) => (
                          <option key={value} value={value}>
                            {COPY.priorityLabels[value]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div
                    data-workflow-preview
                    className="grid gap-1 rounded-lg border bg-muted/20 p-3 text-caption"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-foreground">{COPY.fieldWorkflow}</span>
                      <Badge variant="outline" data-bound-workflow={workflow?.id ?? ""}>
                        {workflow?.name ?? COPY.fieldWorkflowUnset}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">{COPY.fieldWorkflowHint}</p>
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground">{COPY.fieldStart}</span>
                      <Badge variant="secondary" data-start-status={start.key}>
                        {start.label}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">{COPY.fieldStartHint}</p>
                  </div>
                  {error ? (
                    <p role="alert" className="text-caption text-destructive">
                      {error}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" size="sm" disabled={creating || !queriesReady}>
                      {creating ? COPY.submitting : COPY.submit}
                    </Button>
                    {hasDevIssues ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setShowForm(false);
                          setError(null);
                        }}
                      >
                        {COPY.cancelCreate}
                      </Button>
                    ) : null}
                  </div>
                </form>
              ) : activeFeature.devIssues.length > 0 ? (
                <div className="grid gap-2">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <h4 className="text-label font-semibold">{COPY.linkedTitle}</h4>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setShowForm(true);
                        setNotice(null);
                        setError(null);
                      }}
                    >
                      {COPY.createAnother}
                    </Button>
                  </div>
                  <ul className="grid gap-2">
                    {activeFeature.devIssues.map((issue) => (
                      <IssuePipelineCard
                        key={issue.issueId}
                        issue={issue}
                        workflows={workflows}
                        statusNames={statusNames}
                        projectTitles={projectTitles}
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="grid min-h-40 place-items-center text-body text-muted-foreground">
              {COPY.selectHint}
            </p>
          )}
        </section>
        </div>
      </div>
    </div>
  );
}
