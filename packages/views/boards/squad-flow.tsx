"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { TriangleAlert, Users, Workflow, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useReducedMotion } from "@multica/core/appearance";
import type { CollaborationWindow } from "@multica/core/collaboration";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { useActorName } from "@multica/core/workspace/hooks";
import { CollectionPageState } from "../layout/collection-page";
import { AppLink } from "../navigation";
import {
  NO_REQUESTER,
  OVERFLOW_NODE_ID,
  buildSquadFlowModel,
  flowLit,
  type CollaborationIndex,
  type SquadFlowModel,
} from "./boards-model";
import { FlowCanvas, FlowLegend, SQUAD_FLOW_SIZE } from "./flow-canvas";
import { FlowDetail } from "./flow-detail";
import { fitFlowSize } from "./flow-layout";
import { useBoardsT } from "./i18n";
import { RequesterMark } from "./requester-mark";
import { useSquadFlow, type SquadFlow } from "./use-squad-flow";

/** Issues drawn before the rest fold into one node. */
const FOLDED_ISSUES = 14;
/** The padding that keeps a node's focus ring inside the scroller, both sides of it. */
const CANVAS_INSET = 8;

/** Nothing of the squad's is on the picture: no run, no open issue, no outcome. */
const isQuiet = (index: CollaborationIndex, full: SquadFlowModel) =>
  index.snapshot.runs.length === 0 &&
  !full.nodes.some((node) => node.kind === "issue" || (node.kind === "outcome" && node.issues.length > 0));

/**
 * One squad's work as a graph: its issues on the left, the leader, the
 * members the work was handed to, and where it ended up, with what is picked
 * on it beside. The squads board opens it under its canvas for the squad the
 * URL names, over the time range the page is on.
 */
export function SquadFlowCard({
  squadId,
  windowHours,
  reveal = false,
  onClose,
}: {
  squadId: string;
  windowHours: CollaborationWindow;
  /** Scroll the card into view once it has something to show. */
  reveal?: boolean;
  onClose: () => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const reduced = useReducedMotion();
  const flow = useSquadFlow({ wsId, squadId, windowHours });
  const titleId = useId();
  const nameId = useId();
  const card = useRef<HTMLElement>(null);
  const { index, full } = flow;
  const running = full?.running ?? 0;

  // Not while it loads: the skeleton is shorter than what replaces it, and
  // the scroll would stop short of the graph.
  const settled = flow.status !== "loading";
  useEffect(() => {
    if (reveal && settled) card.current?.scrollIntoView?.({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [reveal, settled, reduced]);

  return (
    <section
      ref={card}
      aria-labelledby={`${titleId} ${nameId}`}
      data-squad-flow={squadId}
      className="@container space-y-3 rounded-lg border bg-card/30 p-3"
    >
      <div className="flex h-6 items-center gap-2">
        <h2 id={titleId} className="shrink-0 text-caption font-medium text-muted-foreground">
          {t(($) => $.squad.title)}
        </h2>
        <span id={nameId} className="flex min-w-0 items-center gap-1.5 text-body font-medium">
          <Users aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          {flow.name !== null ? (
            <AppLink
              href={paths.squadDetail(squadId)}
              title={t(($) => $.detail.open_squad)}
              newTabTitle={flow.name}
              className="min-w-0 truncate transition-colors hover:text-brand"
            >
              {flow.name}
            </AppLink>
          ) : settled ? (
            <span className="min-w-0 truncate">{t(($) => $.unknown_squad)}</span>
          ) : (
            <Skeleton aria-hidden="true" className="h-4 w-24" />
          )}
        </span>
        {running > 0 ? (
          <span className="shrink-0 text-caption tabular-nums text-brand">
            {t(($) => $.counts.running, { count: running })}
          </span>
        ) : null}
        <IconButton
          label={t(($) => $.squad.close)}
          size="icon-xs"
          className="ml-auto text-muted-foreground"
          onClick={onClose}
        >
          <X />
        </IconButton>
      </div>
      {index && full ? (
        isQuiet(index, full) ? (
          <CollectionPageState icon={Workflow} title={t(($) => $.squad.empty)} size="compact" />
        ) : (
          <SquadFlowBody flow={flow} index={index} full={full} />
        )
      ) : flow.status === "error" ? (
        <CollectionPageState
          icon={TriangleAlert}
          title={t(($) => $.squad.error)}
          size="compact"
          actions={
            <Button variant="outline" size="sm" onClick={flow.retry}>
              {t(($) => $.retry)}
            </Button>
          }
        />
      ) : (
        <Skeleton aria-hidden="true" className="h-64 w-full rounded-lg" />
      )}
    </section>
  );
}

/** The filter, the canvas and the legend, and beside them what is picked. */
function SquadFlowBody({ flow, index, full }: { flow: SquadFlow; index: CollaborationIndex; full: SquadFlowModel }) {
  const { t } = useBoardsT();
  const reduced = useReducedMotion();
  const { squadId, leaderId, roster, requester, selected, select, setRequester } = flow;
  const [hovered, setHovered] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  const graph = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const foldButton = useRef<HTMLButtonElement>(null);
  const detailTitleId = useId();

  // The columns narrow to the room there is before the canvas scrolls sideways.
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setRoom(Math.floor(entry?.contentRect.width ?? 0)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const columns = full.columns.length;
  const size = useMemo(() => fitFlowSize(SQUAD_FLOW_SIZE, columns, room - CANVAS_INSET), [columns, room]);

  const folded = useMemo(
    () => buildSquadFlowModel(index, { squadId, leaderId, members: roster, maxIssues: FOLDED_ISSUES, requester }),
    [index, squadId, leaderId, roster, requester],
  );
  const foldable = folded.nodes.some((node) => node.kind === "overflow");
  const model = unfolded ? full : folded;

  // The control that folds or unfolds is gone once pressed; focus goes to the
  // one that undoes it.
  const toggled = useRef(false);
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    const next = unfolded
      ? foldButton.current
      : scroller.current?.querySelector<HTMLElement>(`[data-node="${OVERFLOW_NODE_ID}"] button`);
    next?.focus();
  }, [unfolded]);
  const unfold = () => {
    toggled.current = true;
    setUnfolded(true);
  };
  const fold = () => {
    toggled.current = true;
    setUnfolded(false);
    // A pick the fold hides would leave its detail up with nothing lit for it.
    if (selected && !folded.nodes.some((node) => node.id === selected)) select(null);
  };

  // Pointing at a node previews what picking it would light.
  const focus = hovered && model.nodes.some((node) => node.id === hovered) ? hovered : selected;
  const lit = useMemo(() => flowLit(model, index, focus, requester), [model, index, focus, requester]);

  const picked = selected !== null || requester !== null;
  const clear = () => {
    // The button goes away with the pick; focus returns to the node it was
    // on, or to the filter it reset.
    const from = selected
      ? graph.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(selected)}"] button`)
      : graph.current?.querySelector<HTMLElement>('[role="group"] button');
    setRequester(null);
    from?.focus();
  };
  // Stacked under a tall canvas, the detail is off screen when a pick is
  // made. Beside it, the column is as tall as the canvas and seldom wholly in
  // view, so what is brought in is the detail itself, which sticks to the top
  // of the column and is already there.
  useEffect(() => {
    if (selected) detail.current?.scrollIntoView?.({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [selected, reduced]);

  return (
    // Side by side from the width at which the narrowest canvas still fits
    // beside the selection.
    <div
      aria-busy={flow.refreshing || undefined}
      className={cn(
        "grid gap-4 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none @4xl:grid-cols-[minmax(0,1fr)_18rem]",
        flow.refreshing && "opacity-60",
      )}
    >
      <div ref={graph} className="min-w-0 space-y-3">
        <RequesterFilter model={full} requester={requester} onChange={setRequester} />
        {/* Clipped in the block direction too: unfolded issues are placed
            ahead of a canvas whose height is still moving. */}
        <div ref={scroller} className="overflow-x-auto overflow-y-hidden">
          <div className="w-fit p-1">
            <FlowCanvas
              model={model}
              index={index}
              size={size}
              lit={lit}
              focused={focus !== null || requester !== null}
              selected={selected}
              onSelect={select}
              onHover={setHovered}
              onShowAll={unfold}
            />
          </div>
        </div>
        <FlowLegend>
          {unfolded && foldable ? (
            <button
              ref={foldButton}
              type="button"
              className="rounded-sm outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={fold}
            >
              {t(($) => $.squad.fold)}
            </button>
          ) : null}
          {index.snapshot.truncated ? <span className="ml-auto">{t(($) => $.truncated)}</span> : null}
        </FlowLegend>
      </div>
      <aside
        aria-labelledby={detailTitleId}
        className="min-w-0 border-t pt-3 @4xl:border-t-0 @4xl:border-l @4xl:pt-0 @4xl:pl-4"
      >
        <div ref={detail} className="@4xl:sticky @4xl:top-3 @4xl:max-h-[calc(100dvh-8rem)] @4xl:overflow-y-auto">
          <div className="flex h-6 items-center gap-2">
            <h3 id={detailTitleId} className="text-caption font-medium text-muted-foreground">
              {t(($) => $.detail.title)}
            </h3>
            {picked ? (
              <IconButton
                label={t(($) => $.detail.clear)}
                size="icon-xs"
                className="ml-auto text-muted-foreground"
                onClick={clear}
              >
                <X />
              </IconButton>
            ) : null}
          </div>
          <div className="pt-2">
            {picked ? (
              <FlowDetail model={full} index={index} selected={selected} requester={requester} />
            ) : (
              <p className="text-caption text-muted-foreground">{t(($) => $.detail.hint)}</p>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}

/** One chip per person with open issues here; picking one dims everyone else's work. */
function RequesterFilter({
  model,
  requester,
  onChange,
}: {
  model: SquadFlowModel;
  requester: string | null;
  onChange: (requester: string | null) => void;
}) {
  const { t } = useBoardsT();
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
    <div role="group" aria-label={t(($) => $.columns.requesters)} className="flex flex-wrap items-center gap-1">
      <span className="mr-1 text-caption text-muted-foreground">{t(($) => $.columns.requesters)}</span>
      <button type="button" aria-pressed={requester === null} className={chip(requester === null)} onClick={() => onChange(null)}>
        {t(($) => $.all_requesters)}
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
            {entry.id === NO_REQUESTER ? t(($) => $.automation) : getActorName("member", entry.id)}
          </span>
          <span className="tabular-nums text-muted-foreground">{entry.issues}</span>
        </button>
      ))}
    </div>
  );
}
