"use client";

import { ChevronDown, ChevronRight } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { cn } from "@multica/ui/lib/utils";
import { COLLAB_COPY } from "./copy";
import { CollabNetwork } from "./graph";
import { STATUS_META, STATUS_ORDER } from "./network";
import type { CollabGraph } from "./contract";
import type { StationCard } from "./projection";
import type { Network, WorkbenchDensity, WorkbenchDirectory } from "./workbench-types";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";

const LEGEND = STATUS_ORDER;

const DENSITIES: readonly WorkbenchDensity[] = ["overview", "detail"];

/** The collapsible collaboration network card shared by the general and research layouts. */
export function NetworkCard({
  state,
  graph,
  directory,
  network,
  station,
  lockedIds,
  selectedId,
  animate,
  open,
  bodyId,
  leaderSquadId,
  onToggle,
  dispatch,
}: {
  state: WorkbenchState;
  graph: CollabGraph;
  directory: WorkbenchDirectory;
  network: Network;
  station: StationCard | null;
  lockedIds: ReadonlySet<string>;
  selectedId: string | null;
  animate: boolean;
  open: boolean;
  bodyId: string;
  leaderSquadId: string | null;
  onToggle: () => void;
  dispatch: (action: WorkbenchAction) => void;
}) {
  return (
    <Card className="min-w-0 gap-4 shadow-none">
      <CardHeader className="gap-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="font-heading text-title-sm">{COLLAB_COPY.network.title}</CardTitle>
            <p className="mt-1 text-caption text-muted-foreground">
              {open ? COLLAB_COPY.network.hint : COLLAB_COPY.network.collapsedHint}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={onToggle}
            className="shrink-0"
          >
            {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
            {open ? COLLAB_COPY.network.hide : COLLAB_COPY.network.show}
          </Button>
        </div>
      </CardHeader>
      <CardContent id={bodyId} className="flex min-w-0 flex-col gap-3">
        {open ? (
          <>
            <div className="flex flex-col gap-2">
              <ul aria-label={COLLAB_COPY.network.legend} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {LEGEND.map((status) => (
                  <li key={status} className="flex items-center gap-1.5 text-caption text-muted-foreground">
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
            {leaderSquadId ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={state.expandedSquads.includes(leaderSquadId)}
                onClick={() => dispatch({ type: "toggle_squad", squadId: leaderSquadId })}
                className="self-start"
              >
                {state.expandedSquads.includes(leaderSquadId) ? (
                  <ChevronDown className="size-4" />
                ) : (
                  <ChevronRight className="size-4" />
                )}
                {state.expandedSquads.includes(leaderSquadId)
                  ? COLLAB_COPY.network.collapse
                  : COLLAB_COPY.network.expand}
              </Button>
            ) : null}
            <div className="min-w-0">
              <CollabNetwork
                network={network}
                station={station}
                graph={graph}
                directory={directory}
                lockedIds={lockedIds}
                selectedId={selectedId}
                density={state.density}
                animate={animate}
                onSelect={(selection) => dispatch({ type: "select", selection })}
              />
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-1.5">
            <p className="text-caption text-muted-foreground">
              {COLLAB_COPY.network.summary(graph.nodes.length, graph.edges.length)}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
