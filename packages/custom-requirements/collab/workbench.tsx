"use client";

import { useMemo } from "react";
import { useReducedMotion } from "@multica/core/appearance";
import { AlertCircle, Check, ChevronDown, ChevronRight, Info, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { cn } from "@multica/ui/lib/utils";
import { useIsMobile } from "@multica/ui/hooks/use-mobile";
import { COLLAB_COPY } from "./copy";
import { CollabNetwork, StepChain, selectionNodeId } from "./graph";
import { STATUS_META, STATUS_ORDER, buildNetwork } from "./network";
import { ChatPanel, InputsAndPeople, SidePanel } from "./side-panel";
import type { ChatMessage } from "./panels";
import type { Gatekeeper } from "./materials";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";
import type { CollabGraph } from "./contract";
import type { WorkbenchDensity, WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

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

export interface CollabWorkbenchProps {
  state: WorkbenchState;
  /** The contract's projection of the configuration and the adapter's run facts. */
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
  comments: readonly ChatMessage[];
  dispatch: (action: WorkbenchAction) => void;
  brief?: { title: string; href: string } | null;
  /** Roles of the default template the workspace could not bind. */
  setupIssues?: readonly string[];
  /** Overrides the Appearance setting; tests pass it to keep the output still. */
  animate?: boolean;
  /** The person a gate waits for, from the root issue's project. */
  gatekeeper?: Gatekeeper | null;
}

/**
 * The collaboration workbench: the numbered chain on top, then three columns.
 * Left is what goes in (the brief, the people) and the conversation; the
 * middle is the squad network; the right is the form, product or run detail
 * behind whatever is selected. The components only render `state` and hand
 * every user intent to `dispatch`.
 */
export function CollabWorkbench({
  state,
  graph,
  snapshot,
  directory,
  comments,
  dispatch,
  brief = null,
  setupIssues = [],
  animate,
  gatekeeper = null,
}: CollabWorkbenchProps) {
  const reduced = useReducedMotion();
  const moving = animate ?? !reduced;
  const stacked = useIsMobile();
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
  const selectedStepId = state.selection?.kind === "step" ? state.selection.id : null;
  const chainStatuses = Object.fromEntries(
    graph.nodes.filter((node) => node.id.startsWith("step:") || node.id.startsWith("gate:")).map((node) => [node.id, node.status]),
  );
  const NoticeIcon = state.notice ? NOTICE_ICON[state.notice.tone] : null;
  const leader = network.nodes.find((node) => node.kind === "leader" && node.squadId);

  return (
    <div className="flex w-full min-w-0 flex-col gap-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-heading text-title">{COLLAB_COPY.page.title}</h2>
        <div
          role="group"
          aria-label={COLLAB_COPY.density.label}
          className="grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1"
        >
          {DENSITIES.map((density) => (
            <button
              key={density}
              type="button"
              aria-pressed={state.density === density}
              onClick={() => dispatch({ type: "set_density", density })}
              className={cn(
                "rounded-md px-3 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                "hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                state.density === density
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground",
              )}
            >
              {COLLAB_COPY.density[density]}
            </button>
          ))}
        </div>
      </header>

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

      <Card className="gap-4 py-4 shadow-none">
        <CardHeader>
          <CardTitle className="font-heading text-title-sm">{COLLAB_COPY.chain.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <StepChain
            chain={graph.chain}
            statuses={chainStatuses}
            currentId={graph.current?.slice("step:".length) ?? null}
            selectedId={selectedStepId}
            onSelect={(id) => dispatch({ type: "select", selection: { kind: "step", id } })}
          />
        </CardContent>
      </Card>

      <div className="grid min-w-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[272px_minmax(0,1fr)_340px]">
        <Card className="order-1 min-w-0 gap-4 shadow-none lg:order-2">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <div className="flex flex-col gap-1">
              <CardTitle className="font-heading text-title-sm">{COLLAB_COPY.network.title}</CardTitle>
              <p className="text-caption text-muted-foreground">{COLLAB_COPY.network.hint}</p>
            </div>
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
                      status === "not_started" ? "bg-muted-foreground/40" : STATUS_META[status].ring.replace("stroke-", "bg-"),
                    )}
                  />
                  {STATUS_META[status].label}
                </li>
              ))}
            </ul>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {leader?.squadId ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={state.expandedSquads.includes(leader.squadId)}
                onClick={() => dispatch({ type: "toggle_squad", squadId: leader.squadId as string })}
                className="mb-3"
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
            <CollabNetwork
              network={network}
              selectedId={selectedId}
              density={state.density}
              animate={moving}
              stacked={stacked}
              onSelect={(selection) => dispatch({ type: "select", selection })}
            />
          </CardContent>
        </Card>

        <aside className="order-2 min-w-0 lg:order-3" aria-label={COLLAB_COPY.panel.overviewTitle}>
          <SidePanel
            state={state}
            graph={graph}
            snapshot={snapshot}
            directory={directory}
            dispatch={dispatch}
            gatekeeper={gatekeeper}
          />
        </aside>

        <aside className="order-3 flex min-w-0 flex-col gap-4 lg:order-1" aria-label={COLLAB_COPY.inputs.title}>
          <InputsAndPeople
            config={state.config}
            directory={directory}
            brief={brief}
            setupIssues={setupIssues}
          />
          <ChatPanel state={state} comments={comments} dispatch={dispatch} />
        </aside>
      </div>
    </div>
  );
}
