"use client";

import { useMemo, useState } from "react";
import { Maximize2, TriangleAlert, Workflow, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@multica/ui/components/ui/dialog";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { SQUAD_GRAPH_WINDOWS, type SquadGraphWindow } from "@multica/core/squads";
import { useActorName } from "@multica/core/workspace/hooks";
import { SegmentedToggle } from "../common/segmented-toggle";
import { useT } from "../i18n";
import { ObjectPanelSection, ObjectSection, ObjectSectionEmpty } from "../layout/object-page";
import {
  RequesterMark,
  SQUAD_GRAPH_EXPANDED_SIZE,
  SQUAD_GRAPH_INLINE_SIZE,
  SquadGraphCanvas,
} from "./squad-graph-canvas";
import { SquadGraphDetail } from "./squad-graph-detail";
import type { SquadGraphSize } from "./squad-graph-layout";
import { NO_REQUESTER, buildSquadGraphModel, squadGraphLit, type SquadGraphModel } from "./squad-graph-model";
import type { SquadRunGraph } from "./use-squad-run-graph";

/** Issues drawn in the page before the rest fold into one node. */
const INLINE_ISSUES = 6;
/** The dialog shows more, and still folds a backlog it cannot fit on a screen. */
const EXPANDED_ISSUES = 14;
/** Width of the dialog's selection column, and the padding and gap around it. */
const EXPANDED_DETAIL_WIDTH = 288;
const EXPANDED_CHROME = 32 + 16 + 17;

const WINDOW_KEYS = { 1: "hour", 24: "day", 168: "week" } as const satisfies Record<SquadGraphWindow, string>;

const LEGEND = [
  ["running", "border-brand border-dashed"],
  ["queued", "border-warning border-dotted"],
  ["done", "border-faint-foreground"],
  ["failed", "border-destructive"],
] as const;

/**
 * The squad's work as a graph: issues on the left, the leader, the members
 * the work was handed to, and where it ended up. A section of the squad page,
 * with a dialog for graphs wider or taller than the reading column.
 */
export function SquadRunGraphSection({ run }: { run: SquadRunGraph }) {
  const { t } = useT("squads");
  const [expanded, setExpanded] = useState(false);
  const running = run.full?.running ?? 0;
  const quiet = run.status === "ready" && run.graph!.issues.length === 0 && run.graph!.runs.length === 0;

  return (
    <ObjectSection
      title={t(($) => $.run_graph.title)}
      count={running > 0 ? t(($) => $.run_graph.running_count, { count: running }) : undefined}
      action={
        <>
          <SegmentedToggle
            value={String(run.windowHours) as `${SquadGraphWindow}`}
            options={SQUAD_GRAPH_WINDOWS.map(
              (hours) => [String(hours) as `${SquadGraphWindow}`, t(($) => $.run_graph.window[WINDOW_KEYS[hours]])] as const,
            )}
            onChange={(value) => run.setWindowHours(Number(value) as SquadGraphWindow)}
            buttonClassName="px-2 py-0.5 text-caption"
          />
          <Dialog open={expanded} onOpenChange={setExpanded}>
            <DialogTrigger
              render={
                <IconButton
                  label={t(($) => $.run_graph.expand)}
                  size="icon-sm"
                  className="text-muted-foreground"
                  disabled={run.status !== "ready" || quiet}
                />
              }
            >
              <Maximize2 />
            </DialogTrigger>
            <ExpandedGraph run={run} />
          </Dialog>
        </>
      }
    >
      {run.status === "loading" ? (
        <Skeleton aria-hidden="true" className="h-64 w-full rounded-lg" />
      ) : run.status === "error" ? (
        <ObjectSectionEmpty
          icon={TriangleAlert}
          description={t(($) => $.run_graph.error)}
          action={
            <Button variant="outline" size="sm" onClick={run.retry}>
              {t(($) => $.run_graph.retry)}
            </Button>
          }
        />
      ) : quiet ? (
        <ObjectSectionEmpty icon={Workflow} description={t(($) => $.run_graph.empty)} />
      ) : (
        <div
          className={cn(
            "space-y-3 rounded-lg border bg-card/30 p-3 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
            run.refreshing && "opacity-60",
          )}
        >
          <GraphBody
            run={run}
            size={SQUAD_GRAPH_INLINE_SIZE}
            maxIssues={INLINE_ISSUES}
            onShowAll={() => setExpanded(true)}
          />
        </div>
      )}
    </ObjectSection>
  );
}

/**
 * The picked node, or the picked requester's issues, for the squad page's
 * side panel. Takes no room until something is picked.
 */
export function SquadRunGraphPanel({ run }: { run: SquadRunGraph }) {
  const { t } = useT("squads");
  if (!run.full || (!run.selected && !run.requester)) return null;
  return (
    <ObjectPanelSection
      title={t(($) => $.run_graph.detail.title)}
      action={
        <IconButton
          label={t(($) => $.run_graph.detail.clear)}
          size="icon-xs"
          className="text-muted-foreground"
          onClick={() => run.setRequester(null)}
        >
          <X />
        </IconButton>
      }
    >
      <div className="px-2">
        <SquadGraphDetail model={run.full} selected={run.selected} requester={run.requester} />
      </div>
    </ObjectPanelSection>
  );
}

function useGraphView(run: SquadRunGraph, maxIssues: number) {
  const { graph, leaderId, roster, requester, selected } = run;
  const model = useMemo(
    () => (graph ? buildSquadGraphModel({ graph, leaderId, members: roster, maxIssues, requester }) : null),
    [graph, leaderId, roster, maxIssues, requester],
  );
  const lit = useMemo(() => (model ? squadGraphLit(model, { selected, requester }) : null), [model, selected, requester]);
  return { model, lit };
}

/** The filter, the canvas and the legend: the same in the page and the dialog. */
function GraphBody({
  run,
  size,
  maxIssues,
  onShowAll,
}: {
  run: SquadRunGraph;
  size: SquadGraphSize;
  maxIssues: number;
  onShowAll?: () => void;
}) {
  const { t } = useT("squads");
  const { model, lit } = useGraphView(run, maxIssues);
  if (!model || !lit) return null;
  return (
    <>
      <RequesterFilter model={model} requester={run.requester} onChange={run.setRequester} />
      <div className="overflow-x-auto">
        <SquadGraphCanvas
          model={model}
          size={size}
          lit={lit}
          selected={run.selected}
          onSelect={run.select}
          onShowAll={onShowAll}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-muted-foreground">
        {LEGEND.map(([state, line]) => (
          <span key={state} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn("w-5 border-t-2", line)} />
            {t(($) => $.run_graph.state[state])}
          </span>
        ))}
        {run.graph?.truncated ? <span className="ml-auto">{t(($) => $.run_graph.truncated)}</span> : null}
      </div>
    </>
  );
}

/** One chip per person with open issues here; picking one dims everyone else's work. */
function RequesterFilter({
  model,
  requester,
  onChange,
}: {
  model: SquadGraphModel;
  requester: string | null;
  onChange: (requester: string | null) => void;
}) {
  const { t } = useT("squads");
  const { getActorName } = useActorName();
  // With one requester there is nothing to tell apart.
  if (model.requesters.length < 2) return null;
  const total = model.requesters.reduce((sum, entry) => sum + entry.issues, 0);
  const chip = (active: boolean) =>
    cn(
      "flex h-6 max-w-40 items-center gap-1.5 rounded-md px-1.5 text-caption outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
      active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
    );
  return (
    <div role="group" aria-label={t(($) => $.run_graph.requester.label)} className="flex flex-wrap items-center gap-1">
      <span className="mr-1 text-caption text-muted-foreground">{t(($) => $.run_graph.requester.label)}</span>
      <button type="button" aria-pressed={requester === null} className={chip(requester === null)} onClick={() => onChange(null)}>
        {t(($) => $.run_graph.requester.all)}
        <span className="tabular-nums text-muted-foreground">{total}</span>
      </button>
      {model.requesters.map((entry) => (
        <button
          key={entry.id}
          type="button"
          aria-pressed={requester === entry.id}
          className={chip(requester === entry.id)}
          onClick={() => onChange(requester === entry.id ? null : entry.id)}
        >
          <RequesterMark requester={entry.id} />
          <span className="min-w-0 truncate">
            {entry.id === NO_REQUESTER ? t(($) => $.run_graph.requester.automation) : getActorName("member", entry.id)}
          </span>
          <span className="tabular-nums text-muted-foreground">{entry.issues}</span>
        </button>
      ))}
    </div>
  );
}

function ExpandedGraph({ run }: { run: SquadRunGraph }) {
  const { t } = useT("squads");
  const size = SQUAD_GRAPH_EXPANDED_SIZE;
  const canvasWidth = size.marginLeft + 4 * size.nodeWidth + 3 * size.gapX;
  return (
    // As wide as the graph and its selection column, up to the viewport. An
    // explicit width: the popup is centred from `left: 50%`, which leaves a
    // shrink-to-fit width only half the viewport to grow into.
    <DialogContent
      className="sm:max-w-none"
      style={{ width: `min(calc(100% - 2rem), ${canvasWidth + EXPANDED_DETAIL_WIDTH + EXPANDED_CHROME}px)` }}
    >
      <DialogHeader>
        <DialogTitle>{t(($) => $.run_graph.title)}</DialogTitle>
      </DialogHeader>
      <div className="flex max-h-[70vh] min-h-0 gap-4">
        <div className="min-w-0 flex-1 space-y-3 overflow-y-auto">
          <GraphBody run={run} size={size} maxIssues={EXPANDED_ISSUES} />
        </div>
        <aside className="shrink-0 overflow-y-auto border-l pl-4" style={{ width: EXPANDED_DETAIL_WIDTH }}>
          {run.full && (run.selected || run.requester) ? (
            <SquadGraphDetail model={run.full} selected={run.selected} requester={run.requester} />
          ) : (
            <p className="text-caption text-muted-foreground">{t(($) => $.run_graph.detail.hint)}</p>
          )}
        </aside>
      </div>
    </DialogContent>
  );
}
