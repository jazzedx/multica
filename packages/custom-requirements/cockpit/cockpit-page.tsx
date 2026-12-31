"use client";

import { NextStepCard } from "./next-step-card";
import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useModalStore } from "@multica/core/modals";
import { paths, useRequiredWorkspaceSlug } from "@multica/core/paths";
import { selectableProjects } from "@multica/core/projects";
import { projectListOptions } from "@multica/core/projects/queries";
import type { Project } from "@multica/core/types";
import { OmacBridgeClient, useOmacBridgeState } from "@multica/custom-omac";
import type { ContractRecord } from "@multica/custom-omac/model";
import { PageHeader } from "@multica/views/layout/page-header";
import { useOptionalNavigation } from "@multica/views/navigation";
import { useDeliveryRequirements } from "../delivery-control/use-delivery-requirements";
import { COCKPIT_COPY } from "./copy";
import { DocsWorkbench } from "./docs";
import { fiveStageOfRequirement } from "./five-stage";
import { RequirementStageBadge } from "../stage-chain/stage-badge";
import { chainStageOfRow } from "../stage-chain/model";
import {
  requirementProgress,
  type RequirementProgress,
} from "./model";
import { DevWorkbench } from "./dev/dev-workbench";
import { pendingAnalysisRequirements } from "./dev/model";
import { IntakePanel, P3_COPY } from "./p3";
import { RequirementDetail } from "./requirement-detail";
import { ResearchWorkbench } from "./research/research-workbench";
import { useRequirementContext } from "./use-requirement-context";
import {
  DOCS_SCENARIO_URL_PARAMS,
  REQUIREMENT_ID_LIST_RE,
  WORKBENCH_IDS,
  isRetroRequirement,
  parseDocsViewParam,
  projectRequirements,
  readLastProjectId,
  requirementOriginLabel,
  resolveCockpitProjectContext,
  sliceRequirements,
  workbenchEmptyCopy,
  workbenchUrl,
  writeLastProjectId,
  type CockpitProjectState,
  type ResearchWorkbenchTarget,
  type WorkbenchId,
  type WorkbenchRequirement,
} from "./workbench-model";

export interface CockpitPageProps {
  /** Current workbench route; `/cockpit` defaults to the research workbench. */
  workbench?: WorkbenchId;
}

/**
 * FDE workbench shell: shared header (three-workbench switcher, persistent
 * project and requirement selectors) over the active workbench's slice of the
 * project requirement pool.
 *
 * `?project=` is the single source of truth for shared project context;
 * `?req=` selects a requirement in the shared pool. Missing project context
 * never mounts workbench content.
 */
export function CockpitPage({ workbench = "research" }: CockpitPageProps) {
  const navigation = useOptionalNavigation();
  const wsId = useWorkspaceId();
  const slug = useRequiredWorkspaceSlug();
  const searchParams = navigation?.searchParams ?? new URLSearchParams();
  const projectParam = searchParams.get("project")?.trim() || null;
  const reqParam = searchParams.get("req")?.trim() || null;
  const scenarioRaw = searchParams.get("scenario")?.trim().toLowerCase() ?? "";
  const docsScenarioParam = (DOCS_SCENARIO_URL_PARAMS as readonly string[]).includes(scenarioRaw)
    ? (scenarioRaw as (typeof DOCS_SCENARIO_URL_PARAMS)[number])
    : null;
  const reqsRaw = searchParams.get("reqs")?.replace(/\s+/g, "").toUpperCase() ?? "";
  const docsRequirementIds = REQUIREMENT_ID_LIST_RE.test(reqsRaw) ? reqsRaw.split(",") : [];
  const reqPendingRaw = searchParams.get("reqPending")?.replace(/\s+/g, "").toUpperCase() ?? "";
  const docsPendingRequirementIds = REQUIREMENT_ID_LIST_RE.test(reqPendingRaw)
    ? reqPendingRaw.split(",").filter((id) => docsRequirementIds.includes(id))
    : [];
  const docsViewParam = parseDocsViewParam(searchParams.get("docsView"));
  const devIssuesOpen =
    workbench === "dev" && (searchParams.get("zone")?.trim() || null) === "issues";

  const projectsQuery = useQuery(projectListOptions(wsId));
  const projects = useMemo(() => (projectsQuery.data ?? []) as Project[], [projectsQuery.data]);
  const lastProjectId = useMemo(() => (wsId ? readLastProjectId(wsId) : null), [wsId]);
  const projectState = useMemo(
    () =>
      resolveCockpitProjectContext({
        projectParam,
        projects,
        loading: projectsQuery.isLoading,
        error: projectsQuery.isError,
        lastProjectId,
      }),
    [projectParam, projects, projectsQuery.isLoading, projectsQuery.isError, lastProjectId],
  );
  const selectedProject = projectState.status === "ready" ? projectState.project : null;

  const requirementsState = useDeliveryRequirements(selectedProject?.id ?? null);
  const [bridge] = useState(() => new OmacBridgeClient());
  const omac = useOmacBridgeState(bridge);

  const projectRows = useMemo(
    () => projectRequirements(requirementsState.requirements, selectedProject?.id ?? null),
    [requirementsState.requirements, selectedProject?.id],
  );
  const sliceRows = useMemo(
    () => sliceRequirements(projectRows, workbench),
    [projectRows, workbench],
  );
  const sliceCounts = useMemo(() => {
    const counts: Record<WorkbenchId, number> = { research: 0, docs: 0, dev: 0 };
    for (const key of WORKBENCH_IDS) counts[key] = sliceRequirements(projectRows, key).length;
    return counts;
  }, [projectRows]);
  const pendingAnalysisRows = useMemo(
    () => (workbench === "dev" ? pendingAnalysisRequirements(projectRows, sliceRows) : []),
    [workbench, projectRows, sliceRows],
  );
  const [devDirectInputOpen, setDevDirectInputOpen] = useState(false);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const selected = useMemo(
    () =>
      reqParam
        ? projectRows.find((row) => row.id === reqParam || row.issueId === reqParam) ?? null
        : null,
    [projectRows, reqParam],
  );
  const { context: requirementContext, prd } = useRequirementContext(selected);

  useEffect(() => {
    if (projectState.status !== "restore" || !navigation) return;
    navigation.replace(
      workbenchUrl(slug, workbench, {
        project: projectState.project.id,
        req: reqParam,
        docsView: docsViewParam,
      }),
    );
  }, [projectState, navigation, slug, workbench, reqParam, docsViewParam]);

  useEffect(() => {
    if (projectState.status === "ready" && wsId) {
      writeLastProjectId(wsId, projectState.project.id);
    }
  }, [projectState, wsId]);

  useEffect(() => {
    setDevDirectInputOpen(false);
  }, [workbench, selectedProject?.id]);

  const projectChoices = useMemo(
    () => selectableProjects(projects, selectedProject?.id ?? projectParam),
    [projects, selectedProject?.id, projectParam],
  );

  const switchWorkbench = (target: WorkbenchId) => {
    if (!navigation || target === workbench) return;
    navigation.push(
      workbenchUrl(slug, target, {
        project: selectedProject?.id ?? projectParam,
        req: reqParam,
      }),
    );
  };

  const selectProject = (projectId: string) => {
    if (!navigation) return;
    navigation.replace(
      workbenchUrl(slug, workbench, {
        project: projectId || null,
        req: null,
      }),
    );
  };

  const selectRequirement = (requirementId: string) => {
    if (!navigation) return;
    navigation.replace(
      workbenchUrl(slug, workbench, {
        project: selectedProject?.id ?? projectParam,
        req: requirementId || null,
      }),
    );
  };

  const openHref = (href: string | undefined) => {
    if (href) navigation?.push(href);
  };

  const openResearchWorkbench = (target: ResearchWorkbenchTarget) => {
    if (!navigation) return;
    navigation.push(
      workbenchUrl(slug, "research", {
        project: selectedProject?.id ?? projectParam,
        req: reqParam,
        entry: target.entryId ?? null,
        category: target.categoryKey ?? null,
        zone: target.zone ?? null,
        intake: target.intake ?? null,
      }),
    );
  };

  const selectedOutsideSlice =
    selected && !sliceRows.some((row) => row.id === selected.id) ? selected : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <PageHeader className="h-auto min-h-12 flex-wrap bg-background py-1.5 min-[1180px]:h-12 min-[1180px]:flex-nowrap min-[1180px]:py-0">
        <h1 className="sr-only">{COCKPIT_COPY.title}</h1>
        <div
          role="group"
          aria-label={COCKPIT_COPY.workbenchSwitcherLabel}
          className="grid shrink-0 grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1"
        >
          {WORKBENCH_IDS.map((key) => {
            const label = COCKPIT_COPY.workbenchLabels[key];
            const count = sliceCounts[key];
            const active = workbench === key;
            return (
              <button
                key={key}
                type="button"
                data-workbench={key}
                data-count={count}
                aria-pressed={active}
                aria-label={COCKPIT_COPY.workbenchCountLabel(label, count)}
                title={COCKPIT_COPY.workbenchCountLabel(label, count)}
                onClick={() => switchWorkbench(key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  "hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                  active
                    ? "bg-background font-medium text-foreground shadow-sm"
                    : "text-muted-foreground",
                )}
              >
                <span className="sm:hidden">{COCKPIT_COPY.workbenchShortLabels[key]}</span>
                <span className="hidden sm:inline">{label}</span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-flex min-w-5 items-center justify-center rounded-full px-1 text-caption tabular-nums",
                    active ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => navigation?.push(paths.workspace(slug).cockpitPipeline())}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border bg-background px-2.5 text-label text-foreground transition-colors duration-150 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none"
        >
          {COCKPIT_COPY.pipelineConsole}
        </button>
        <label className="flex min-w-0 shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
          <span className="shrink-0" aria-hidden="true">
            {COCKPIT_COPY.projectFieldLabel}
          </span>
          <span className="sr-only">{COCKPIT_COPY.projectSelectorLabel}</span>
          <select
            aria-label={COCKPIT_COPY.projectSelectorLabel}
            title={selectedProject?.title}
            value={projectState.status === "ready" ? projectState.project.id : ""}
            disabled={projectsQuery.isLoading || projects.length === 0}
            onChange={(event) => selectProject(event.target.value)}
            className="h-8 max-w-56 min-w-0 truncate rounded-md border bg-background px-2 text-label text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            <option value="" disabled>
              {projects.length === 0 && !projectsQuery.isLoading
                ? COCKPIT_COPY.noVisibleProjectsOption
                : COCKPIT_COPY.projectPlaceholder}
            </option>
            {projectChoices.map((project) => (
              <option key={project.id} value={project.id}>
                {project.title}
              </option>
            ))}
          </select>
        </label>
        {sliceRows.length > 0 || selected ? (
          <label className="flex min-w-0 shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
            <span className="shrink-0" aria-hidden="true">
              {COCKPIT_COPY.requirementFieldLabel}
            </span>
            <span className="sr-only">{COCKPIT_COPY.requirementSelectorLabel}</span>
            <select
              aria-label={COCKPIT_COPY.requirementSelectorLabel}
              title={selected ? `${selected.id} ${selected.title}` : undefined}
              value={selected ? selected.id : ""}
              disabled={requirementsState.isLoading}
              onChange={(event) => selectRequirement(event.target.value)}
              className="h-8 max-w-64 min-w-0 truncate rounded-md border bg-background px-2 text-label text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            >
              <option value="" disabled>
                {COCKPIT_COPY.requirementPlaceholder}
              </option>
              {sliceRows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.id} {row.title}
                </option>
              ))}
              {selectedOutsideSlice ? (
                <option value={selectedOutsideSlice.id}>
                  {`${selectedOutsideSlice.id} ${selectedOutsideSlice.title}（${COCKPIT_COPY.requirementOutsideSlice}）`}
                </option>
              ) : null}
            </select>
          </label>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-expanded={intakeOpen}
          onClick={() => setIntakeOpen((current) => !current)}
        >
          {P3_COPY.intakeTitle}
        </Button>
        {navigation ? (
          <Button
            type="button"
            size="xs"
            variant="link"
            title="项目需求池：管理全部需求（新建、筛选、查看详情）"
            onClick={() => navigation.push(paths.workspace(slug).cockpitRequirements())}
          >
            {COCKPIT_COPY.requirementsManagement}
          </Button>
        ) : null}
      </PageHeader>

      {intakeOpen ? (
        <div className="px-4 pt-3 sm:px-6">
          <IntakePanel
            wsId={wsId ?? undefined}
            projectId={selectedProject?.id}
            projects={projects.map((project) => ({ id: project.id, title: project.title }))}
          />
        </div>
      ) : null}

      {projectState.status !== "ready" ? (
        <ProjectStatePanel
          state={projectState}
          loading={projectsQuery.isLoading}
          onRetry={() => void projectsQuery.refetch()}
        />
      ) : (
        <section
          aria-label={COCKPIT_COPY.workbenchLabels[workbench]}
          className={cn(
            "flex min-h-0 flex-1 flex-col gap-3 p-4 sm:p-6",
            workbench === "research" || workbench === "docs"
              ? "overflow-hidden"
              : "overflow-y-auto",
          )}
        >
          {selected && !requirementsState.isLoading && !requirementsState.isError ? (
            <NextStepCard wsId={wsId} slug={slug} row={selected} open={openHref} />
          ) : null}
          {requirementsState.isLoading ? (
            <StateCard role="status" text={COCKPIT_COPY.loadingRequirements} loading />
          ) : requirementsState.isError ? (
            <StateCard
              role="alert"
              text={COCKPIT_COPY.loadRequirementsFailed}
              tone="destructive"
              action={
                <Button type="button" variant="outline" size="sm" onClick={requirementsState.refresh}>
                  {COCKPIT_COPY.retry}
                </Button>
              }
            />
          ) : workbench === "docs" ? (
            <>
              {selected && isRetroRequirement(selected) ? (
                <RetroReadonlyNotice onGoDev={() => switchWorkbench("dev")} />
              ) : null}
              <DocsWorkbench
                wsId={wsId}
                project={projectState.project}
                requirements={sliceRows}
                projectRequirements={projectRows}
                initialScenario={docsScenarioParam}
                initialView={docsViewParam}
                deliverableRequirementIds={docsRequirementIds}
                deliverablePendingRequirementIds={docsPendingRequirementIds}
                contracts={omac.state.contracts}
                selected={selected}
                prd={prd}
                onSelectRequirement={selectRequirement}
                onChanged={requirementsState.refresh}
                onOpenWorkbench={openHref}
                onOpenResearchWorkbench={openResearchWorkbench}
              />
            </>
          ) : workbench === "research" ? (
            <>
              {selected && isRetroRequirement(selected) ? (
                <RetroReadonlyNotice onGoDev={() => switchWorkbench("dev")} />
              ) : null}
              <ResearchWorkbench
                wsId={wsId ?? ""}
                slug={slug}
                project={projectState.project}
                candidates={sliceRows}
                projectRequirements={projectRows}
                selected={selected}
                contracts={omac.state.contracts}
                prd={prd}
                requirementContext={requirementContext}
                onSelectRequirement={selectRequirement}
                onChanged={requirementsState.refresh}
                onOpenWorkbench={openHref}
              />
            </>
          ) : projectRows.length === 0 && workbench !== "dev" ? (
            <EmptyGuidance workbench={workbench} />
          ) : workbench === "dev" &&
            projectRows.length > 0 &&
            sliceRows.length === 0 &&
            pendingAnalysisRows.length === 0 &&
            !selected &&
            !devDirectInputOpen &&
            !devIssuesOpen ? (
            <SliceEmptyState
              workbench="dev"
              sliceCounts={sliceCounts}
              onSwitchWorkbench={switchWorkbench}
              onOpenDirectInput={() => setDevDirectInputOpen(true)}
            />
          ) : workbench === "dev" ? (
            <DevWorkbench
              wsId={wsId ?? ""}
              slug={slug}
              project={projectState.project}
              requirements={sliceRows}
              projectRequirements={projectRows}
              pendingAnalysis={pendingAnalysisRows}
              selected={selected}
              contracts={omac.state.contracts}
              prd={prd}
              requirementContext={requirementContext}
              bridge={bridge}
              omac={omac}
              openDirectInput={devDirectInputOpen}
              openIssues={devIssuesOpen}
              onSelectRequirement={selectRequirement}
              onChanged={requirementsState.refresh}
              onOpenWorkbench={openHref}
            />
          ) : (
            <>
              {selected && isRetroRequirement(selected) ? (
                <RetroReadonlyNotice onGoDev={() => switchWorkbench("dev")} />
              ) : null}
              <div className="flex min-w-0 flex-wrap items-end justify-between gap-2">
                <div>
                  <h2 className="font-heading text-title-sm font-semibold">
                    {COCKPIT_COPY.requirementsTitle}
                  </h2>
                  <p className="mt-1 text-caption text-muted-foreground">
                    {COCKPIT_COPY.requirementsHint[workbench]}
                  </p>
                </div>
                <Badge variant="outline">{COCKPIT_COPY.requirementCount(sliceRows.length)}</Badge>
              </div>

              <div className="flex min-h-0 flex-1 flex-col gap-3 xl:flex-row">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
                  {sliceRows.length === 0 ? (
                    <SliceEmptyState
                      workbench={workbench}
                      sliceCounts={sliceCounts}
                      onSwitchWorkbench={switchWorkbench}
                    />
                  ) : (
                    <RequirementTable
                      requirements={sliceRows}
                      workbench={workbench}
                      contracts={omac.state.contracts}
                      selectedId={selected?.id ?? null}
                      onSelect={(row) => selectRequirement(row.id)}
                      onOpen={openHref}
                    />
                  )}
                </div>
                {selected ? (
                  <RequirementDetail
                    requirement={selected}
                    contracts={omac.state.contracts}
                    prd={prd}
                    requirementContext={requirementContext}
                    workbench={workbench}
                    onChanged={requirementsState.refresh}
                    onSwitchWorkbench={switchWorkbench}
                    onOpenWorkbench={openHref}
                  />
                ) : null}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}

function StateCard({
  text,
  tone,
  loading = false,
  action,
  title,
  hint,
  role,
}: {
  text?: string;
  tone?: "destructive";
  loading?: boolean;
  action?: React.ReactNode;
  title?: string;
  hint?: string;
  role?: "status" | "alert" | "region";
}) {
  const destructive = tone === "destructive";
  return (
    <div
      role={role}
      className={cn(
        "grid min-h-40 place-items-center rounded-xl border border-dashed p-8 text-center",
        destructive
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : "text-muted-foreground",
      )}
    >
      <div className="grid max-w-md justify-items-center gap-2">
        {title ? <p className="text-title-sm font-semibold text-foreground">{title}</p> : null}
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
        {hint ? <p className="text-caption text-muted-foreground">{hint}</p> : null}
        {action}
      </div>
    </div>
  );
}

function ProjectStatePanel({
  state,
  loading,
  onRetry,
}: {
  state: Exclude<CockpitProjectState, { status: "ready" }>;
  loading: boolean;
  onRetry: () => void;
}) {
  switch (state.status) {
    case "loading":
      return (
        <div className="p-4 sm:p-6">
          <StateCard role="status" text={COCKPIT_COPY.loadingProjects} loading={loading} />
        </div>
      );
    case "error":
      return (
        <div className="p-4 sm:p-6">
          <StateCard
            role="alert"
            text={COCKPIT_COPY.projectsLoadFailed}
            tone="destructive"
            action={
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                {COCKPIT_COPY.retry}
              </Button>
            }
          />
        </div>
      );
    case "no-projects":
      return (
        <div className="p-4 sm:p-6">
          <StateCard
            title={COCKPIT_COPY.noProjectsTitle}
            hint={COCKPIT_COPY.noProjectsHint}
            action={
              <Button
                type="button"
                size="sm"
                onClick={() => useModalStore.getState().open("create-project")}
              >
                {COCKPIT_COPY.createProject}
              </Button>
            }
          />
        </div>
      );
    case "unavailable":
      return (
        <div className="p-4 sm:p-6">
          <StateCard
            title={COCKPIT_COPY.projectUnavailableTitle}
            hint={COCKPIT_COPY.projectUnavailableHint}
          />
        </div>
      );
    case "restore":
      return (
        <div className="p-4 sm:p-6">
          <StateCard role="status" text={COCKPIT_COPY.loadingProjects} loading />
        </div>
      );
    case "select":
      return (
        <div className="p-4 sm:p-6">
          <StateCard title={COCKPIT_COPY.projectSelectTitle} hint={COCKPIT_COPY.projectSelectHint} />
        </div>
      );
  }
}

function EmptyGuidance({ workbench }: { workbench: WorkbenchId }) {
  const copy = workbenchEmptyCopy(workbench);
  return (
    <div className="grid min-h-48 place-items-center rounded-xl border border-dashed p-8 text-center">
      <div className="max-w-lg">
        <p className="text-title-sm font-semibold text-foreground">{copy.title}</p>
        <p className="mt-2 text-body text-muted-foreground">{copy.hint}</p>
      </div>
    </div>
  );
}

function SliceEmptyState({
  workbench,
  sliceCounts,
  onSwitchWorkbench,
  onOpenDirectInput,
}: {
  workbench: WorkbenchId;
  sliceCounts: Readonly<Record<WorkbenchId, number>>;
  onSwitchWorkbench: (workbench: WorkbenchId) => void;
  onOpenDirectInput?: () => void;
}) {
  const otherWorkbenches = WORKBENCH_IDS.filter(
    (key) => key !== workbench && sliceCounts[key] > 0,
  );
  return (
    <div className="grid min-h-48 place-items-center rounded-xl border border-dashed p-6 text-center text-body text-muted-foreground">
      <div className="grid max-w-lg justify-items-center gap-2">
        <p className="font-medium text-foreground">{COCKPIT_COPY.sliceEmptyTitle}</p>
        <p className="text-caption">{COCKPIT_COPY.sliceEmptyHint}</p>
        {otherWorkbenches.length > 0 ? (
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            {otherWorkbenches.map((key) => (
              <Button
                key={key}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSwitchWorkbench(key)}
              >
                {COCKPIT_COPY.sliceGoWorkbench(COCKPIT_COPY.workbenchLabels[key], sliceCounts[key])}
              </Button>
            ))}
          </div>
        ) : null}
        {onOpenDirectInput ? (
          <div className="mt-2 grid justify-items-center gap-1.5">
            <p className="text-caption">{COCKPIT_COPY.sliceDirectInputHint}</p>
            <Button type="button" size="sm" onClick={onOpenDirectInput}>
              {COCKPIT_COPY.sliceDirectInputAction}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function RetroReadonlyNotice({ onGoDev }: { onGoDev: () => void }) {
  return (
    <section
      aria-label={COCKPIT_COPY.retroReadonlyTitle}
      className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3"
    >
      <div className="min-w-0 flex-1">
        <h2 className="text-label font-semibold">{COCKPIT_COPY.retroReadonlyTitle}</h2>
        <p className="mt-0.5 text-caption text-muted-foreground">{COCKPIT_COPY.retroReadonlyHint}</p>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onGoDev}>
        {COCKPIT_COPY.retroGoDev}
      </Button>
    </section>
  );
}

function RequirementTable({
  requirements,
  workbench,
  contracts,
  selectedId,
  onSelect,
  onOpen,
}: {
  requirements: readonly WorkbenchRequirement[];
  workbench: WorkbenchId;
  contracts: readonly ContractRecord[];
  selectedId: string | null;
  onSelect: (requirement: WorkbenchRequirement) => void;
  onOpen: (href: string | undefined) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-xl border bg-card">
      <table className="w-full min-w-[760px] border-collapse text-left text-label">
        <thead>
          <tr className="bg-muted/40 text-caption text-muted-foreground">
            <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colId}</th>
            <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colTitle}</th>
            <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colStage}</th>
            <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colOrigin}</th>
            <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colStatus}</th>
            <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colPriority}</th>
            <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colProgress}</th>
            {workbench !== "research" ? <th className="px-3 py-2 font-medium" /> : null}
          </tr>
        </thead>
        <tbody>
          {requirements.map((row) => {
            const selectedRow = row.id === selectedId;
            const progress: RequirementProgress | null = requirementProgress(row, contracts);
            const open = (event: MouseEvent | KeyboardEvent) => {
              event.stopPropagation();
              onOpen(row.href);
            };
            const stage = fiveStageOfRequirement(row);
            const chainStage = chainStageOfRow(row);
            return (
              <tr
                key={row.id}
                data-requirement={row.id}
                data-selected={selectedRow}
                data-stage={stage}
                data-chain-stage={chainStage.key}
                tabIndex={0}
                onClick={() => onSelect(row)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onSelect(row);
                }}
                className={cn(
                  "cursor-pointer border-t transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                  selectedRow ? "bg-primary/5" : undefined,
                )}
              >
                <td className="whitespace-nowrap px-3 py-2 font-mono text-caption text-muted-foreground">
                  {row.id}
                </td>
                <td className="px-3 py-2 font-medium">{row.title}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  <RequirementStageBadge stage={chainStage} />
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  {requirementOriginLabel(row)}
                </td>
                <td className="whitespace-nowrap px-3 py-2">{row.status}</td>
                <td className="whitespace-nowrap px-3 py-2">{row.priority}</td>
                <td
                  className="px-3 py-2 tabular-nums"
                  data-progress={progress ? progress.percent : ""}
                >
                  {progress
                    ? COCKPIT_COPY.progressValue(progress.percent)
                    : COCKPIT_COPY.progressUnavailable}
                </td>
                {workbench !== "research" ? (
                  <td className="px-3 py-2 text-right">
                    {row.href ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={open}
                        onKeyDown={open}
                      >
                        {COCKPIT_COPY.openWorkbench}
                      </Button>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
