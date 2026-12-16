"use client";

import { useId, useMemo, useState } from "react";
import { useReducedMotion } from "@multica/core/appearance";
import { AlertCircle, Check, ChevronDown, ChevronRight, Info, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { cn } from "@multica/ui/lib/utils";
import { useIsMobile } from "@multica/ui/hooks/use-mobile";
import { COLLAB_COPY } from "./copy";
import { isStepUnlocked } from "./config";
import { CollabNetwork, StepChain, selectionNodeId } from "./graph";
import { STATUS_META, STATUS_ORDER, buildNetwork } from "./network";
import { ChatPanel, InputsAndPeople, SidePanel } from "./side-panel";
import type { ChatMessage } from "./panels";
import type { Gatekeeper } from "./materials";
import { primaryActionFor, type PrimaryActionButton, type WorkbenchPrimaryAction } from "./workbench-actions";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";
import { stationCards } from "./projection";
import type { CollabGraph } from "./contract";
import type { WorkbenchDensity, WorkbenchDirectory, WorkbenchSnapshot, StepMaterial } from "./workbench-types";

/** The statuses a reader has to tell apart at a glance, in the legend's order. */
const LEGEND = STATUS_ORDER;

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

const DENSITIES: readonly WorkbenchDensity[] = ["overview", "detail"];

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

function PrimaryActionBar({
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
        "flex flex-col gap-3 rounded-xl border px-4 py-3.5 shadow-sm sm:flex-row sm:items-center sm:justify-between",
        PRIMARY_TONE[action.tone],
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 text-caption font-semibold",
            PRIMARY_TAG_TONE[action.tone],
          )}
        >
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          {action.tag}
        </span>
        <h2 className="font-heading text-title-sm font-semibold">{action.heading}</h2>
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-label">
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

  return (
    <div className="flex w-full min-w-0 flex-col gap-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        {requirement ? (
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-caption font-medium text-muted-foreground">{COLLAB_COPY.page.title}</p>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className="min-w-0 break-words font-heading text-title">{requirement.title}</h1>
              <span className="rounded-md border px-1.5 py-0.5 font-mono text-caption text-muted-foreground">
                {requirement.identifier}
              </span>
            </div>
          </div>
        ) : (
          <h2 className="font-heading text-title">{COLLAB_COPY.page.title}</h2>
        )}
      </header>

      {primary ? <PrimaryActionBar action={primary} dispatch={dispatch} /> : null}

      {state.notice && NoticeIcon ? (
        <div
          role={state.notice.tone === "error" ? "alert" : "status"}
          className={cn(
            "flex items-start gap-2 rounded-xl border px-3 py-2.5 text-label",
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
            <Card className="min-w-0 gap-4 shadow-none">
              <CardHeader className="gap-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <CardTitle className="font-heading text-title-sm">{COLLAB_COPY.network.title}</CardTitle>
                    <p className="mt-1 text-caption text-muted-foreground">
                      {networkOpen ? COLLAB_COPY.network.hint : COLLAB_COPY.network.collapsedHint}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-expanded={networkOpen}
                    aria-controls={networkBodyId}
                    onClick={() => setNetworkOpen((open) => !open)}
                    className="shrink-0"
                  >
                    {networkOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    {networkOpen ? COLLAB_COPY.network.hide : COLLAB_COPY.network.show}
                  </Button>
                </div>
              </CardHeader>
              <CardContent id={networkBodyId} className="flex min-w-0 flex-col gap-3">
                {networkOpen ? (
                  <>
                    <div className="flex flex-col gap-2">
                      <ul
                        aria-label={COLLAB_COPY.network.legend}
                        className="flex flex-wrap items-center gap-x-3 gap-y-1"
                      >
                        {LEGEND.map((status) => (
                          <li
                            key={status}
                            className="flex items-center gap-1.5 text-caption text-muted-foreground"
                          >
                            <span
                              className={cn(
                                "size-2 rounded-full",
                                status === "not_started"
                                  ? "bg-muted-foreground/40"
                                  : STATUS_META[status].ring.replace("stroke-", "bg-"),
                              )}
                            />
                            {STATUS_META[status].label}
                          </li>
                        ))}
                      </ul>
                      <div
                        role="group"
                        aria-label={COLLAB_COPY.density.label}
                        className="grid self-start grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1"
                      >
                        {DENSITIES.map((density) => (
                          <button
                            key={density}
                            type="button"
                            aria-pressed={state.density === density}
                            onClick={() => dispatch({ type: "set_density", density })}
                            className={cn(
                              "rounded-md px-3 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                              "hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none",
                              state.density === density
                                ? "bg-background font-medium text-foreground shadow-sm"
                                : "text-muted-foreground",
                            )}
                          >
                            {COLLAB_COPY.density[density]}
                          </button>
                        ))}
                      </div>
                    </div>
                    {leader?.squadId ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-expanded={state.expandedSquads.includes(leader.squadId)}
                        onClick={() => dispatch({ type: "toggle_squad", squadId: leader.squadId as string })}
                        className="self-start"
                      >
                        {state.expandedSquads.includes(leader.squadId) ? (
                          <ChevronDown className="size-4" />
                        ) : (
                          <ChevronRight className="size-4" />
                        )}
                        {state.expandedSquads.includes(leader.squadId)
                          ? COLLAB_COPY.network.collapse
                          : COLLAB_COPY.network.expand}
                      </Button>
                    ) : null}
                    <div className="min-w-0">
                      <CollabNetwork
                        network={network}
                        stations={stations}
                        graph={graph}
                        directory={directory}
                        lockedIds={lockedIds}
                        selectedId={selectedId}
                        density={state.density}
                        animate={moving}
                        onSelect={(selection) => dispatch({ type: "select", selection })}
                      />
                    </div>
                  </>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <p className="text-caption break-words text-foreground">
                      {stations.map((station) => station.title).join(" → ")}
                    </p>
                    <p className="text-caption text-muted-foreground">
                      {COLLAB_COPY.network.summary(graph.nodes.length, graph.edges.length)}
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="order-2 min-w-0 lg:order-2">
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

          <div className="order-1 min-w-0 lg:order-3">
            <ChatPanel state={state} comments={comments} dispatch={dispatch} />
          </div>
        </aside>
      </div>
    </div>
  );
}
