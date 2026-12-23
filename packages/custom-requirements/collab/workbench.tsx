"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { useReducedMotion } from "@multica/core/appearance";
import { AlertCircle, Check, Info, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useIsMobile } from "@multica/ui/hooks/use-mobile";
import { COLLAB_COPY } from "./copy";
import { isStepUnlocked } from "./config";
import { StepChain, selectionNodeId } from "./graph";
import { buildNetwork } from "./network";
import { NetworkCard } from "./network-card";
import { ChatPanel, InputsAndPeople, SidePanel } from "./side-panel";
import { ResearchWorkspace } from "./research";
import { EMPTY_RESEARCH_BRIEF, isResearchStep, type ResearchBrief } from "./research-brief";
import { AnalysisWorkspace, type AnalysisWriteBackRequest, type AnalysisWriteBackResult } from "./analysis";
import { EMPTY_ANALYSIS_BRIEF, isAnalysisStep, type AnalysisBrief } from "./analysis-brief";
import type { ChatMessage } from "./panels";
import type { Gatekeeper } from "./materials";
import { primaryActionFor, type PrimaryActionButton, type WorkbenchPrimaryAction } from "./workbench-actions";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";
import { stationCards } from "./projection";
import type { CollabGraph } from "./contract";
import type { WorkbenchDirectory, WorkbenchSnapshot, StepMaterial } from "./workbench-types";

const NOTICE_ICON = {
  error: AlertCircle,
  success: Check,
  info: Info,
} as const;

const NOTICE_CLASS = {
  error: "border-destructive/30 bg-destructive/5 text-destructive",
  success: "border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300",
  info: "border-border bg-muted/40 text-foreground",
} as const;

const PRIMARY_TONE: Record<WorkbenchPrimaryAction["tone"], string> = {
  gate: "border-amber-500/30 bg-amber-500/5",
  info: "border-sky-500/30 bg-sky-500/5",
  success: "border-emerald-500/30 bg-emerald-500/5",
};

const PRIMARY_TAG_TONE: Record<WorkbenchPrimaryAction["tone"], string> = {
  gate: "text-amber-700 dark:text-amber-300",
  info: "text-sky-700 dark:text-sky-300",
  success: "text-emerald-700 dark:text-emerald-300",
};

function primaryDispatch(
  button: PrimaryActionButton,
  action: WorkbenchPrimaryAction,
  dispatch: (action: WorkbenchAction) => void,
) {
  switch (button.key) {
    case "approve":
      if (action.gateId) dispatch({ type: "decide_gate", gateId: action.gateId, decision: "approve" });
      return;
    case "return":
      if (action.gateId) dispatch({ type: "decide_gate", gateId: action.gateId, decision: "return" });
      return;
    case "configure":
      dispatch({ type: "select", selection: { kind: "step", id: action.stepId } });
      return;
    case "start":
      dispatch({ type: "start_step", stepId: action.stepId });
      return;
    case "accept":
      dispatch({ type: "accept_step", stepId: action.stepId });
      return;
  }
}

export function PrimaryActionBar({
  action,
  dispatch,
}: {
  action: WorkbenchPrimaryAction;
  dispatch: (action: WorkbenchAction) => void;
}) {
  return (
    <section
      aria-label={COLLAB_COPY.primary.region}
      className={cn(
        "flex shrink-0 flex-col gap-2 rounded-xl border px-3 py-2.5 shadow-sm sm:flex-row sm:items-center sm:justify-between",
        PRIMARY_TONE[action.tone],
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span
            className={cn(
              "inline-flex items-center gap-1.5 text-caption font-semibold",
              PRIMARY_TAG_TONE[action.tone],
            )}
          >
            <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
            {action.tag}
          </span>
          <h2 className="min-w-0 font-heading text-title-sm font-semibold">{action.heading}</h2>
        </div>
        <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-caption">
          <div className="flex min-w-0 gap-1.5">
            <dt className="shrink-0 text-muted-foreground">{COLLAB_COPY.primary.whoLabel}</dt>
            <dd className="min-w-0 break-words">{action.who}</dd>
          </div>
          <div className="flex min-w-0 gap-1.5">
            <dt className="shrink-0 text-muted-foreground">{COLLAB_COPY.primary.whatLabel}</dt>
            <dd className="min-w-0 break-words">{action.what}</dd>
          </div>
        </dl>
        {action.blockedHint ? (
          <p className="flex items-start gap-1.5 text-caption text-destructive">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{action.blockedHint}</span>
          </p>
        ) : null}
      </div>
      {action.buttons.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {action.buttons.map((button) => (
            <Button
              key={button.key}
              type="button"
              size="sm"
              variant={button.variant}
              disabled={button.disabled}
              aria-busy={button.busy}
              onClick={() => primaryDispatch(button, action, dispatch)}
            >
              {button.busy ? button.busyLabel : button.label}
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export interface CollabWorkbenchProps {
  state: WorkbenchState;
  /** The contract's projection of the configuration and the adapter's run facts. */
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
  comments: readonly ChatMessage[];
  dispatch: (action: WorkbenchAction) => void;
  brief?: { title: string; href: string } | null;
  /** Files uploaded to the root issue, shown as step inputs. */
  materials?: readonly StepMaterial[];
  /** Hands selected files to the upload effect. */
  onUploadMaterials?: (files: File[]) => void;
  /** Roles of the default template the workspace could not bind. */
  setupIssues?: readonly string[];
  /** Overrides the Appearance setting; tests pass it to keep the output still. */
  animate?: boolean;
  /** The person a gate waits for, from the root issue's project. */
  gatekeeper?: Gatekeeper | null;
  /** False when the root issue is closed: never offer to start its flow. */
  canStart?: boolean;
  /** The requirement this workbench belongs to, shown above the flow. */
  requirement?: { title: string; identifier: string } | null;
  /** The workflow the flow was read from, shown as a compact caption. */
  source?: string;
  /** Structured discovery brief for the research station workspace. */
  research?: ResearchBrief;
  /** Structured spec parsed from the requirement body or its PRD document. */
  analysis?: AnalysisBrief;
  /** The registered PRD document the analysis station links and adopts into. */
  prd?: { id: string; title: string; href: string } | null;
  /** The registered UED document the analysis station's wireframe slot links. */
  ued?: { id: string; title: string; href: string } | null;
  /** Writes an adopted review comment into the PRD or the requirement issue. */
  onAdoptComment?: (request: AnalysisWriteBackRequest) => Promise<AnalysisWriteBackResult>;
  /** Optional assistant agent picker for the research station's questioning composer. */
  assistantPicker?: ReactNode;
}

/**
 * The collaboration workbench: the primary action for the current step on
 * top, then the numbered chain and the current step's work area. The squad
 * network starts collapsed and the inputs, people and conversation sit in the
 * right rail on desktop; narrow screens put the work area first. The
 * components only render `state` and hand every user intent to `dispatch`.
 */
export function CollabWorkbench({
  state,
  graph,
  snapshot,
  directory,
  comments,
  dispatch,
  brief = null,
  materials = [],
  onUploadMaterials,
  setupIssues = [],
  animate,
  gatekeeper = null,
  canStart = true,
  requirement = null,
  source,
  research = EMPTY_RESEARCH_BRIEF,
  analysis = EMPTY_ANALYSIS_BRIEF,
  prd = null,
  ued = null,
  onAdoptComment,
  assistantPicker,
}: CollabWorkbenchProps) {
  const reduced = useReducedMotion();
  const moving = animate ?? !reduced;
  const stacked = useIsMobile();
  const networkBodyId = useId();
  const [networkOpen, setNetworkOpen] = useState(false);
  const network = useMemo(
    () =>
      buildNetwork(
        { config: state.config, graph, snapshot, directory },
        {
          expandedSquads: state.expandedSquads,
          layout: stacked ? "stacked" : "wide",
        },
      ),
    [state.config, graph, snapshot, directory, state.expandedSquads, stacked],
  );
  const selectedId = selectionNodeId(state.selection, network);
  const stations = useMemo(() => stationCards(state.config, graph), [state.config, graph]);
  const selectedStepId = useMemo(() => {
    if (state.selection?.kind !== "step") return null;
    const id = state.selection.id;
    if (state.config.steps.some((step) => step.id === id)) return id;
    return state.config.gates.find((gate) => gate.id === id)?.afterStep ?? null;
  }, [state.selection, state.config]);
  const lockedIds = new Set<string>();
  for (const station of stations) {
    if (station.status !== "not_started") continue;
    if (!isStepUnlocked(state.config, station.stepId, snapshot.facts.approvedGates)) {
      lockedIds.add(station.stepId);
    }
  }
  const NoticeIcon = state.notice ? NOTICE_ICON[state.notice.tone] : null;
  const leader = network.nodes.find((node) => node.kind === "leader" && node.squadId);
  const primary = primaryActionFor({
    config: state.config,
    graph,
    snapshot,
    directory,
    currentStepId: state.position.currentStep,
    approvedGates: state.position.approvedGates,
    busyKey: state.busyKey,
    lockedSteps: state.lockedSteps,
    hasDraft: state.draft !== null,
    gatekeeper,
    canStart,
  });
  // The chain above already lists every step; the relation card details the
  // one the reader is looking at: the selected node's step, else the current
  // or actionable step.
  const selectedNode = selectedId ? network.nodes.find((node) => node.id === selectedId) : undefined;
  const selectedNodeStepIds = selectedNode?.stepIds;
  const focusedStation = useMemo(() => {
    const candidates = [
      ...(selectedStepId ? [selectedStepId] : []),
      ...(selectedNodeStepIds ?? []),
      primary?.focusId ?? "",
      state.position.currentStep ?? "",
    ].filter(Boolean);
    for (const stepId of candidates) {
      const station = stations.find((candidate) => candidate.stepId === stepId);
      if (station) return station;
    }
    return stations[0] ?? null;
  }, [selectedStepId, selectedNodeStepIds, primary?.focusId, state.position.currentStep, stations]);
  const researchStep = state.config.steps.find(isResearchStep);
  const researchMode = Boolean(
    researchStep && state.selection?.kind === "step" && state.selection.id === researchStep.id,
  );
  const selection = state.selection;
  const analysisMode = Boolean(
    selection?.kind === "step" &&
      state.config.steps.some((step) => step.id === selection.id && isAnalysisStep(step)),
  );

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col gap-3 overflow-hidden p-3 sm:p-4">
      <header className="flex min-w-0 shrink-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="shrink-0 text-caption font-medium text-muted-foreground">{COLLAB_COPY.page.title}</span>
        {requirement ? (
          <>
            <h1 className="min-w-0 break-words font-heading text-title-sm font-semibold">{requirement.title}</h1>
            <span className="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-caption text-muted-foreground">
              {requirement.identifier}
            </span>
          </>
        ) : (
          <h2 className="font-heading text-title-sm font-semibold">{COLLAB_COPY.page.title}</h2>
        )}
        {source ? (
          <span className="ml-auto min-w-0 max-w-full truncate text-caption text-muted-foreground">{source}</span>
        ) : null}
      </header>

      {primary ? <PrimaryActionBar action={primary} dispatch={dispatch} /> : null}

      {state.notice && NoticeIcon ? (
        <div
          role={state.notice.tone === "error" ? "alert" : "status"}
          className={cn(
            "flex shrink-0 items-start gap-2 rounded-xl border px-3 py-2 text-label",
            NOTICE_CLASS[state.notice.tone],
          )}
        >
          <NoticeIcon className="mt-0.5 size-4 shrink-0" />
          <p className="min-w-0 flex-1 break-words">{state.notice.text}</p>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={COLLAB_COPY.notice.dismiss}
            className="-mr-1 -mt-0.5 shrink-0"
            onClick={() => dispatch({ type: "dismiss_notice" })}
          >
            <X className="size-4" />
          </Button>
        </div>
      ) : null}

      <StepChain
        stations={stations}
        currentId={primary?.focusId ?? null}
        lockedIds={lockedIds}
        selectedId={selectedStepId}
        onSelect={(id) => dispatch({ type: "select", selection: { kind: "step", id } })}
      />

      {researchMode || analysisMode ? (
        researchMode ? (
          <ResearchWorkspace
            state={state}
            graph={graph}
            snapshot={snapshot}
            directory={directory}
            comments={comments}
            dispatch={dispatch}
            brief={brief}
            materials={materials}
            uploading={state.busyKey === "materials"}
            onUpload={(files) => {
              onUploadMaterials?.(files);
            }}
            setupIssues={setupIssues}
            gatekeeper={gatekeeper}
            research={research}
            assistantPicker={assistantPicker}
          />
        ) : (
          <AnalysisWorkspace
            state={state}
            graph={graph}
            snapshot={snapshot}
            comments={comments}
            dispatch={dispatch}
            brief={brief}
            gatekeeper={gatekeeper}
            research={research}
            analysis={analysis}
            prd={prd}
            ued={ued}
            onAdoptComment={onAdoptComment}
          />
        )
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          <div className="grid min-w-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
            <section className="min-w-0" aria-label={COLLAB_COPY.page.requiredWork}>
              <SidePanel
                state={state}
                graph={graph}
                snapshot={snapshot}
                directory={directory}
                dispatch={dispatch}
                gatekeeper={gatekeeper}
              />
            </section>

            <aside
              className="flex min-w-0 flex-col gap-4"
              aria-label={COLLAB_COPY.page.assist}
            >
              <div className="order-3 min-w-0 lg:order-1">
                <NetworkCard
                  state={state}
                  graph={graph}
                  directory={directory}
                  network={network}
                  station={focusedStation}
                  lockedIds={lockedIds}
                  selectedId={selectedId}
                  animate={moving}
                  open={networkOpen}
                  bodyId={networkBodyId}
                  leaderSquadId={leader?.squadId ?? null}
                  onToggle={() => setNetworkOpen((open) => !open)}
                  dispatch={dispatch}
                />
              </div>

              <div className="order-2 min-w-0">
                <InputsAndPeople
                  config={state.config}
                  directory={directory}
                  brief={brief}
                  setupIssues={setupIssues}
                  materials={materials}
                  uploading={state.busyKey === "materials"}
                  onUpload={(files) => {
                    onUploadMaterials?.(files);
                  }}
                />
              </div>
            </aside>
          </div>

          <div className="min-w-0">
            <ChatPanel state={state} comments={comments} dispatch={dispatch} />
          </div>
        </div>
      )}
    </div>
  );
}
