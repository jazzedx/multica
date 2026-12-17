"use client";

import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, LoaderCircle, RefreshCw } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useModalStore } from "@multica/core/modals";
import { useRequiredWorkspaceSlug } from "@multica/core/paths";
import { selectableProjects } from "@multica/core/projects";
import { projectListOptions } from "@multica/core/projects/queries";
import type { Project } from "@multica/core/types";
import { OmacBridgeClient, OmacWorkspace, useOmacBridgeState } from "@multica/custom-omac";
import type { ContractRecord, OmacRequirementContext } from "@multica/custom-omac/model";
import { PageHeader } from "@multica/views/layout/page-header";
import { useOptionalNavigation } from "@multica/views/navigation";
import { useDeliveryRequirements } from "../delivery-control/use-delivery-requirements";
import { COCKPIT_COPY } from "./copy";
import { DocsWorkbench } from "./docs";
import {
  buildFiveStageTrack,
  fiveStageOfRequirement,
  type FiveStageTrackItem,
} from "./five-stage";
import {
  linkedContractsForRequirement,
  requirementProgress,
  type RequirementProgress,
} from "./model";
import { RequirementDetail } from "./requirement-detail";
import { RetroArchivePanel } from "./retro-archive";
import { ResearchWorkbench } from "./research/research-workbench";
import { useRequirementContext } from "./use-requirement-context";
import {
  WORKBENCH_IDS,
  isRetroRequirement,
  projectRequirements,
  readLastProjectId,
  requirementOriginLabel,
  resolveCockpitProjectContext,
  sliceRequirements,
  workbenchEmptyCopy,
  workbenchSliceLabel,
  workbenchUrl,
  writeLastProjectId,
  type CockpitProjectState,
  type WorkbenchId,
  type WorkbenchRequirement,
} from "./workbench-model";

export interface CockpitPageProps {
  /** Current workbench route; `/cockpit` defaults to the research workbench. */
  workbench?: WorkbenchId;
}

/**
 * FDE workbench shell: shared header (three-workbench switcher, persistent
 * project and requirement selectors, non-clickable five-stage progress rail)
 * over the active workbench's slice of the project requirement pool.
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
  const selected = useMemo(
    () =>
      reqParam
        ? projectRows.find((row) => row.id === reqParam || row.issueId === reqParam) ?? null
        : null,
    [projectRows, reqParam],
  );
  const track = useMemo(
    () => buildFiveStageTrack(projectRows, selected?.id ?? null),
    [projectRows, selected?.id],
  );
  const { context: requirementContext, prd } = useRequirementContext(selected);
  const linkedCount = useMemo(
    () =>
      selected
        ? linkedContractsForRequirement(selected, omac.state.contracts).length
        : 0,
    [selected, omac.state.contracts],
  );

  useEffect(() => {
    if (projectState.status !== "restore" || !navigation) return;
    navigation.replace(
      workbenchUrl(slug, workbench, { project: projectState.project.id, req: reqParam }),
    );
  }, [projectState, navigation, slug, workbench, reqParam]);

  useEffect(() => {
    if (projectState.status === "ready" && wsId) {
      writeLastProjectId(wsId, projectState.project.id);
    }
  }, [projectState, wsId]);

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

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <PageHeader className="bg-background">
        <h1 className="min-w-0 shrink-0 truncate text-title-sm font-semibold">
          {COCKPIT_COPY.title}
        </h1>
        <div
          role="group"
          aria-label={COCKPIT_COPY.workbenchSwitcherLabel}
          className="grid shrink-0 grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1"
        >
          {WORKBENCH_IDS.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={workbench === key}
              onClick={() => switchWorkbench(key)}
              className={cn(
                "rounded-md px-2.5 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                "hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                workbench === key
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground",
              )}
            >
              {COCKPIT_COPY.workbenchLabels[key]}
            </button>
          ))}
        </div>
        <label className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
          <span className="sr-only">{COCKPIT_COPY.projectSelectorLabel}</span>
          <select
            aria-label={COCKPIT_COPY.projectSelectorLabel}
            value={projectState.status === "ready" ? projectState.project.id : ""}
            disabled={projectsQuery.isLoading || projects.length === 0}
            onChange={(event) => selectProject(event.target.value)}
            className="h-8 max-w-44 min-w-0 truncate rounded-md border bg-background px-2 text-label text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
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
        <label className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
          <span className="sr-only">{COCKPIT_COPY.requirementSelectorLabel}</span>
          <select
            aria-label={COCKPIT_COPY.requirementSelectorLabel}
            value={
              selected && sliceRows.some((row) => row.id === selected.id) ? selected.id : ""
            }
            disabled={!selectedProject || requirementsState.isLoading || sliceRows.length === 0}
            onChange={(event) => selectRequirement(event.target.value)}
            className="h-8 max-w-52 min-w-0 truncate rounded-md border bg-background px-2 text-label text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            <option value="" disabled>
              {!selectedProject
                ? COCKPIT_COPY.requirementSelectorDisabledHint
                : sliceRows.length === 0
                  ? COCKPIT_COPY.requirementSelectorEmptyHint
                  : COCKPIT_COPY.requirementPlaceholder}
            </option>
            {sliceRows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.id} {row.title}
              </option>
            ))}
          </select>
        </label>
      </PageHeader>

      <FiveStageTrack track={track} />

      {projectState.status !== "ready" ? (
        <ProjectStatePanel
          state={projectState}
          loading={projectsQuery.isLoading}
          onRetry={() => void projectsQuery.refetch()}
        />
      ) : (
        <section
          aria-label={COCKPIT_COPY.workbenchLabels[workbench]}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 sm:p-6"
        >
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
                selected={selected}
                prd={prd}
                onSelectRequirement={selectRequirement}
                onChanged={requirementsState.refresh}
                onOpenWorkbench={openHref}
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
                selected={selected}
                contracts={omac.state.contracts}
                prd={prd}
                requirementContext={requirementContext}
                onSelectRequirement={selectRequirement}
                onChanged={requirementsState.refresh}
                onOpenWorkbench={openHref}
              />
            </>
          ) : projectRows.length === 0 ? (
            <EmptyGuidance workbench={workbench} />
          ) : (
            <>
              {selected && isRetroRequirement(selected) && workbench !== "dev" ? (
                <RetroReadonlyNotice onGoDev={() => switchWorkbench("dev")} />
              ) : null}
              {selected && isRetroRequirement(selected) && workbench === "dev" ? (
                <RetroArchivePanel
                  requirement={selected}
                  contracts={linkedContractsForRequirement(selected, omac.state.contracts)}
                  prd={prd}
                />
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
                    <div className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-center text-body text-muted-foreground">
                      <div>
                        <p className="font-medium text-foreground">{COCKPIT_COPY.sliceEmptyTitle}</p>
                        <p className="mt-1 text-caption">{COCKPIT_COPY.sliceEmptyHint}</p>
                      </div>
                    </div>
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

              {workbench === "dev" ? (
                <EngineeringCabin
                  bridge={bridge}
                  omac={omac}
                  selected={selected}
                  linkedCount={linkedCount}
                  requirementContext={requirementContext}
                />
              ) : null}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function FiveStageTrack({ track }: { track: readonly FiveStageTrackItem[] }) {
  return (
    <section
      aria-label={COCKPIT_COPY.stageTrackLabel}
      className="grid shrink-0 grid-cols-5 gap-2 border-b px-4 py-2.5 sm:px-6"
    >
      {track.map((stage) => (
        <div
          key={stage.key}
          data-stage={stage.key}
          data-active={stage.active}
          data-count={stage.count}
          className={cn(
            "flex min-w-0 items-center justify-between gap-2 rounded-lg border px-3 py-2",
            stage.active ? "border-primary/40 bg-primary/5" : "border-border bg-card",
          )}
        >
          <div className="min-w-0">
            <div className="truncate text-label font-medium">{stage.label}</div>
            <div className="truncate text-caption text-muted-foreground">{stage.detail}</div>
          </div>
          <Badge variant={stage.active ? "secondary" : "outline"} className="shrink-0 tabular-nums">
            {COCKPIT_COPY.stageCount(stage.count)}
          </Badge>
        </div>
      ))}
    </section>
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
            <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colSlice}</th>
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
            return (
              <tr
                key={row.id}
                data-requirement={row.id}
                data-selected={selectedRow}
                data-stage={stage}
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
                  <Badge variant="outline">{workbenchSliceLabel(workbench, row)}</Badge>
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

interface EngineeringCabinProps {
  bridge: OmacBridgeClient;
  omac: ReturnType<typeof useOmacBridgeState>;
  selected: WorkbenchRequirement | null;
  linkedCount: number;
  requirementContext: OmacRequirementContext | null;
}

function EngineeringCabin({
  bridge,
  omac,
  selected,
  linkedCount,
  requirementContext,
}: EngineeringCabinProps) {
  const connectionLabel =
    omac.connection === "connected"
      ? COCKPIT_COPY.bridgeConnected
      : omac.connection === "loading"
        ? COCKPIT_COPY.bridgeConnecting
        : COCKPIT_COPY.bridgeDisconnected;

  return (
    <div className="flex h-[560px] min-h-[420px] shrink-0 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border bg-card px-4 py-3">
        {selected ? (
          <>
            <Badge variant="secondary" className="shrink-0">
              {COCKPIT_COPY.linkedRequirementChip(selected.id)}
            </Badge>
            <span className="min-w-0 flex-1 truncate text-label font-medium">{selected.title}</span>
            {linkedCount > 0 ? (
              <Badge variant="outline" className="shrink-0">
                {COCKPIT_COPY.linkedContracts(linkedCount)}
              </Badge>
            ) : null}
          </>
        ) : (
          <p className="min-w-0 flex-1 text-caption text-muted-foreground">
            {COCKPIT_COPY.noLinkedRequirementHint}
          </p>
        )}
        <Badge variant={omac.connection === "error" ? "destructive" : "outline"} className="shrink-0">
          {omac.connection === "loading" ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {connectionLabel}
        </Badge>
      </div>

      {omac.connection === "error" ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-label text-destructive"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">
            {`${COCKPIT_COPY.bridgeError} ${omac.connectionError ?? ""}`.trim()}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={omac.reconnect}>
            <RefreshCw aria-hidden="true" />
            {COCKPIT_COPY.reconnect}
          </Button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-hidden rounded-xl border bg-background">
        <OmacWorkspace
          bridge={bridge}
          state={omac.state}
          onState={omac.setState}
          initialParentIssueId={selected ? selected.issueId ?? selected.id : undefined}
          requirementContext={requirementContext}
          linkedRequirement={
            selected ? { id: selected.id, label: `${selected.id} ${selected.title}` } : null
          }
        />
      </div>
    </div>
  );
}
