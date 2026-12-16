"use client";

import { useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { AlertCircle, LoaderCircle, RefreshCw } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { OmacBridgeClient, OmacWorkspace, useOmacBridgeState } from "@multica/custom-omac";
import type { ContractRecord, OmacRequirementContext } from "@multica/custom-omac/model";
import { PageHeader } from "@multica/views/layout/page-header";
import { useOptionalNavigation } from "@multica/views/navigation";
import { SPEC_STATUS_LABELS } from "../delivery-control/copy";
import { useDeliveryRequirements } from "../delivery-control/use-delivery-requirements";
import type { Requirement } from "../delivery-control/model";
import { COCKPIT_COPY } from "./copy";
import {
  FIVE_STAGES,
  buildFiveStageTrack,
  fiveStageOfRequirement,
  type FiveStageTrackItem,
} from "./five-stage";
import {
  cockpitPath,
  cockpitVersionBadge,
  linkedContractsForRequirement,
  readViewPreference,
  requirementChangeSummary,
  requirementProgress,
  viewFromParam,
  writeViewPreference,
  type CockpitView,
} from "./model";
import { RequirementDetail } from "./requirement-detail";
import type { RequirementPrdSource } from "./requirement-context";
import { RetroArchivePanel } from "./retro-archive";
import { useRequirementContext } from "./use-requirement-context";

const VIEWS: readonly CockpitView[] = ["business", "engineering"];

/**
 * The dual-cabin cockpit: one shell with a five-stage rail, a per-browser
 * cabin preference and a version badge over the delivery console's
 * requirement projection and the omac bridge's linked blueprints.
 */
export function CockpitPage() {
  const navigation = useOptionalNavigation();
  const { requirements, isLoading, isError, refresh } = useDeliveryRequirements();
  const [bridge] = useState(() => new OmacBridgeClient());
  const omac = useOmacBridgeState(bridge);
  const [view, setView] = useState<CockpitView>(() => {
    const fromQuery = viewFromParam(navigation?.searchParams.get("view"));
    return fromQuery ?? readViewPreference();
  });
  const [selectedId, setSelectedId] = useState<string | null>(
    () => navigation?.searchParams.get("req")?.trim() || null,
  );

  const selected = useMemo(
    () =>
      selectedId
        ? requirements.find((row) => row.id === selectedId || row.issueId === selectedId) ?? null
        : null,
    [requirements, selectedId],
  );
  const track = useMemo(
    () => buildFiveStageTrack(requirements, selected?.id ?? null),
    [requirements, selected],
  );
  const { context: requirementContext, prd } = useRequirementContext(selected);
  const linked = useMemo(
    () => linkedContractsForRequirement(selected, omac.state.contracts),
    [selected, omac.state.contracts],
  );
  const badge = useMemo(
    () => cockpitVersionBadge(selected, omac.state.contracts),
    [selected, omac.state.contracts],
  );
  const change = useMemo(
    () => requirementChangeSummary(selected, omac.state.contracts, requirementContext),
    [selected, omac.state.contracts, requirementContext],
  );
  const linkedCount = linked.length;
  const isRetro = selected ? fiveStageOfRequirement(selected) === "retro" : false;

  const replaceUrl = (nextView: CockpitView, nextSelected: Requirement | null) => {
    if (!navigation) return;
    navigation.replace(
      cockpitPath(navigation.pathname, navigation.hash, nextView, nextSelected?.id ?? null),
    );
  };

  const changeView = (nextView: CockpitView) => {
    setView(nextView);
    writeViewPreference(nextView);
    replaceUrl(nextView, selected);
  };

  const selectRequirement = (requirement: Requirement) => {
    setSelectedId(requirement.id);
    replaceUrl(view, requirement);
  };

  const openHref = (href: string | undefined) => {
    if (href) navigation?.push(href);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <PageHeader className="bg-background">
        <h1 className="min-w-0 flex-1 truncate text-title-sm font-semibold">{COCKPIT_COPY.title}</h1>
        <div
          role="group"
          aria-label={COCKPIT_COPY.viewSwitcherLabel}
          className="grid shrink-0 grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1"
        >
          {VIEWS.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => changeView(key)}
              className={cn(
                "rounded-md px-3 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                "hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                view === key
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground",
              )}
            >
              {key === "business" ? COCKPIT_COPY.businessTab : COCKPIT_COPY.engineeringTab}
            </button>
          ))}
        </div>
        <span className="hidden min-w-0 max-w-64 truncate text-caption text-muted-foreground lg:block">
          {selected
            ? `${COCKPIT_COPY.selectedRequirement}：${selected.id} ${selected.title}`
            : COCKPIT_COPY.noRequirementSelected}
        </span>
        {badge ? (
          <Badge variant={badge.linked ? "secondary" : "outline"} className="shrink-0">
            {`${badge.specLabel} · ${badge.blueprintLabel}`}
          </Badge>
        ) : null}
        {change.pending ? (
          <Badge variant="destructive" className="shrink-0">
            {COCKPIT_COPY.specChangedPending}
          </Badge>
        ) : null}
      </PageHeader>

      <FiveStageTrack track={track} />

      {selected && isRetro ? (
        <RetroArchivePanel requirement={selected} contracts={linked} prd={prd} />
      ) : null}

      <section
        aria-label={COCKPIT_COPY.businessTab}
        hidden={view !== "business"}
        className={cn(
          "min-h-0 flex-1 flex-col gap-3 p-4 sm:p-6",
          view === "business" ? "flex" : "hidden",
        )}
      >
        <BusinessCabin
          requirements={requirements}
          contracts={omac.state.contracts}
          loading={isLoading}
          listError={isError}
          selected={selected}
          prd={prd}
          requirementContext={requirementContext}
          onRetry={refresh}
          onSelect={selectRequirement}
          onOpen={openHref}
          onChanged={refresh}
          onOpenEngineering={() => changeView("engineering")}
        />
      </section>

      <section
        aria-label={COCKPIT_COPY.engineeringTab}
        hidden={view !== "engineering"}
        className={cn(
          "min-h-0 flex-1 flex-col gap-3 p-4 sm:p-6",
          view === "engineering" ? "flex" : "hidden",
        )}
      >
        <EngineeringCabin
          bridge={bridge}
          omac={omac}
          selected={selected}
          linkedCount={linkedCount}
          requirementContext={requirementContext}
        />
      </section>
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

interface BusinessCabinProps {
  requirements: readonly Requirement[];
  contracts: readonly ContractRecord[];
  loading: boolean;
  listError: boolean;
  selected: Requirement | null;
  prd: RequirementPrdSource | null;
  requirementContext: OmacRequirementContext | null;
  onRetry: () => void;
  onSelect: (requirement: Requirement) => void;
  onOpen: (href: string | undefined) => void;
  onChanged: () => void;
  onOpenEngineering: () => void;
}

function BusinessCabin({
  requirements,
  contracts,
  loading,
  listError,
  selected,
  prd,
  requirementContext,
  onRetry,
  onSelect,
  onOpen,
  onChanged,
  onOpenEngineering,
}: BusinessCabinProps) {
  const selectedId = selected?.id ?? null;
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{COCKPIT_COPY.requirementsTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{COCKPIT_COPY.requirementsHint}</p>
        </div>
        <Badge variant="outline">{COCKPIT_COPY.requirementCount(requirements.length)}</Badge>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 xl:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {loading ? (
        <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed p-8 text-body text-muted-foreground">
          <p role="status" className="flex items-center gap-2">
            <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {COCKPIT_COPY.loadingRequirements}
          </p>
        </div>
      ) : listError ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-label text-destructive"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{COCKPIT_COPY.loadRequirementsFailed}</span>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {COCKPIT_COPY.retry}
          </Button>
        </div>
      ) : requirements.length === 0 ? (
        <div className="grid min-h-48 place-items-center rounded-xl border border-dashed p-8 text-center text-body text-muted-foreground">
          <p>{COCKPIT_COPY.emptyRequirements}</p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto rounded-xl border bg-card">
          <table className="w-full min-w-[920px] border-collapse text-left text-label">
            <thead>
              <tr className="bg-muted/40 text-caption text-muted-foreground">
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colId}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colTitle}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colStage}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colStatus}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colSpec}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colQuestions}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colSlices}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colProgress}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colPriority}</th>
                <th className="px-3 py-2 font-medium">{COCKPIT_COPY.colTodos}</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {requirements.map((row) => {
                const selectedRow = row.id === selectedId;
                const stage = fiveStageOfRequirement(row);
                const stageLabel = FIVE_STAGES.find((entry) => entry.key === stage)?.label ?? stage;
                const progress = requirementProgress(row, contracts);
                const open = (event: MouseEvent | KeyboardEvent) => {
                  event.stopPropagation();
                  onOpen(row.href);
                };
                return (
                  <tr
                    key={row.id}
                    data-requirement={row.id}
                    data-selected={selectedRow}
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
                    <td className="whitespace-nowrap px-3 py-2">{stageLabel}</td>
                    <td className="whitespace-nowrap px-3 py-2">{row.status}</td>
                    <td className="whitespace-nowrap px-3 py-2">{SPEC_STATUS_LABELS[row.specStatus]}</td>
                    <td className="px-3 py-2 tabular-nums">{row.openQuestions}</td>
                    <td className="px-3 py-2 tabular-nums">
                      {COCKPIT_COPY.sliceValue(row.slices.done, row.slices.total)}
                    </td>
                    <td
                      className="px-3 py-2 tabular-nums"
                      data-progress={progress ? progress.percent : ""}
                    >
                      {progress
                        ? COCKPIT_COPY.progressValue(progress.percent)
                        : COCKPIT_COPY.progressUnavailable}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{row.priority}</td>
                    <td className="px-3 py-2 tabular-nums">{COCKPIT_COPY.todoCount(row.todos.length)}</td>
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
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
          )}
        </div>
        {selected ? (
          <RequirementDetail
            requirement={selected}
            contracts={contracts}
            prd={prd}
            requirementContext={requirementContext}
            onChanged={onChanged}
            onOpenEngineering={onOpenEngineering}
            onOpenWorkbench={onOpen}
          />
        ) : null}
      </div>
    </>
  );
}

interface EngineeringCabinProps {
  bridge: OmacBridgeClient;
  omac: ReturnType<typeof useOmacBridgeState>;
  selected: Requirement | null;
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
    <>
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
    </>
  );
}
