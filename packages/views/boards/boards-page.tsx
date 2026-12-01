"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { LayoutDashboard, TriangleAlert, Workflow, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { cn } from "@multica/ui/lib/utils";
import {
  COLLABORATION_WINDOWS,
  collaborationOptions,
  useCollaborationLive,
  type Collaboration,
  type CollaborationWindow,
} from "@multica/core/collaboration";
import { useReducedMotion } from "@multica/core/appearance";
import { useWorkspaceId } from "@multica/core/hooks";
import { useActorName } from "@multica/core/workspace/hooks";
import { squadListOptions } from "@multica/core/workspace/queries";
import { formatMessageTime } from "../chat/lib/format";
import { SegmentedToggle } from "../common/segmented-toggle";
import { useLocale } from "../i18n";
import { CollectionPageState } from "../layout/collection-page";
import { PageHeader } from "../layout/page-header";
import { useNavigation } from "../navigation";
import { useRestoredScrollRef, useRestoredViewState, useViewStateWriter } from "../platform/scroll-restoration";
import {
  NO_SQUAD,
  buildFlowModel,
  buildTaskRows,
  flowLit,
  indexCollaboration,
  outcomeNodeId,
  squadNodeId,
  summarizeCollaboration,
  type BoardSummary,
  type CollaborationIndex,
  type FlowBoardKind,
} from "./boards-model";
import {
  BOARD_SQUAD_PARAM,
  BOARD_VIEWS,
  BOARD_VIEW_PARAM,
  DEFAULT_BOARD_VIEW,
  boardViewFromParam,
} from "./board-views";
import { FlowCanvas, FlowLegend } from "./flow-canvas";
import { FlowDetail } from "./flow-detail";
import { useBoardsT } from "./i18n";
import { SquadFlowCard } from "./squad-flow";
import { TaskTable, TaskTimelinePanel } from "./tasks-board";

const WINDOW_KEYS = { 1: "hour", 24: "day", 168: "week" } as const satisfies Record<CollaborationWindow, string>;
/** The view-state entry that says which squad's run graph the route was last left with. */
const OPEN_SQUAD_STATE = "boards.squad";

type Picks = Record<FlowBoardKind, string | null>;
/** The issue on the timeline and the run picked on it. */
interface TaskPick {
  task: string | null;
  run: string | null;
}

/**
 * The workspace's work as three boards over one snapshot: who works with
 * whom, squad by squad, and issue by issue. The board is in the URL, so each
 * has its own link and the sidebar can point at it. So is the squad whose run
 * graph is open on the squads board, so the squad's page can link to it.
 */
export function BoardsPage() {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const locale = useLocale();
  const navigation = useNavigation();
  const view = boardViewFromParam(navigation.searchParams.get(BOARD_VIEW_PARAM));
  const openSquad = (view === "squads" && navigation.searchParams.get(BOARD_SQUAD_PARAM)) || null;
  // The platform remembers one scroll offset for the route, whatever was open
  // on it. Coming back to the squad the route was left with gets that offset
  // back; arriving at any other squad is a jump to its run graph, and the
  // offset of an earlier visit would leave the graph off screen.
  const lastOpenSquad = useRestoredViewState(OPEN_SQUAD_STATE);
  const writeViewState = useViewStateWriter();
  const [arrived] = useState(() => openSquad !== null && lastOpenSquad !== openSquad);
  const restoreScrollRef = useRestoredScrollRef("boards", { disabled: arrived });
  useEffect(() => writeViewState(OPEN_SQUAD_STATE, openSquad ?? undefined), [openSquad, writeViewState]);
  const [windowHours, setWindowHours] = useState<CollaborationWindow>(24);
  // Each board keeps its own pick across a switch to another board. On the
  // squads board an opened squad is the pick, and the URL holds it.
  const [picks, setPicks] = useState<Picks>({ agents: null, squads: null });
  const [taskPick, setTaskPick] = useState<TaskPick>({ task: null, run: null });
  // What the squads board had open when it was last on screen, however it
  // was left: by a tab here, or by a link that only changes the URL.
  const parkedSquad = useRef<string | null>(null);
  useEffect(() => {
    if (view === "squads") parkedSquad.current = openSquad;
  }, [view, openSquad]);
  const board = useRef<HTMLDivElement>(null);
  const [revealSquad, setRevealSquad] = useState(arrived);

  const query = useQuery({
    ...collaborationOptions(wsId, windowHours),
    // Switching the window keeps the board in place until the new one arrives.
    placeholderData: (previous: Collaboration | undefined) => previous,
  });
  useCollaborationLive(wsId);
  const snapshot = query.data ?? null;
  const index = useMemo(() => (snapshot ? indexCollaboration(snapshot) : null), [snapshot]);
  const summary = useMemo(() => (index ? summarizeCollaboration(index) : null), [index]);

  const replaceParams = (edit: (params: URLSearchParams) => void) => {
    const params = new URLSearchParams(navigation.searchParams);
    edit(params);
    const search = params.toString();
    navigation.replace(search ? `${navigation.pathname}?${search}` : navigation.pathname);
  };
  const handleViewChange = (next: string) =>
    replaceParams((params) => {
      if (next === DEFAULT_BOARD_VIEW) params.delete(BOARD_VIEW_PARAM);
      else params.set(BOARD_VIEW_PARAM, next);
      // The opened squad is the squads board's pick: it leaves the URL with
      // the board and comes back with it.
      if (next === "squads" && parkedSquad.current) params.set(BOARD_SQUAD_PARAM, parkedSquad.current);
      else params.delete(BOARD_SQUAD_PARAM);
    });
  /** `squadId` is the squad a picked node stands for, when it has a run graph to open. */
  const pick = (kind: FlowBoardKind, id: string | null, squadId: string | null) => {
    setPicks((current) => ({ ...current, [kind]: squadId ? null : id }));
    if (kind !== "squads" || squadId === openSquad) return;
    if (squadId) setRevealSquad(true);
    replaceParams((params) => {
      if (squadId) params.set(BOARD_SQUAD_PARAM, squadId);
      else params.delete(BOARD_SQUAD_PARAM);
    });
  };
  const closeSquad = () => {
    // The button goes away with the card; focus returns to the squad's node,
    // when the board has one.
    const node = openSquad
      ? board.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(squadNodeId(openSquad))}"] button`)
      : null;
    replaceParams((params) => params.delete(BOARD_SQUAD_PARAM));
    node?.focus();
  };
  const { refetch } = query;
  const asOf = snapshot?.generated_at ? formatMessageTime(snapshot.generated_at, locale) : "";

  return (
    <Tabs value={view} onValueChange={handleViewChange} className="flex h-full min-h-0 flex-col gap-0">
      <PageHeader>
        <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
          <h1 className="flex min-w-0 items-center gap-2 px-2 text-body font-medium">
            <LayoutDashboard aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{t(($) => $.title)}</span>
          </h1>
          <TabsList variant="line" className="shrink-0 gap-0 p-0 group-data-horizontal/tabs:h-full">
            {BOARD_VIEWS.map((key) => (
              <TabsTrigger key={key} value={key} className="h-full rounded-none px-2.5">
                {t(($) => $.tabs[key])}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {/* The picture is a moment, not a stream: say which. */}
          {asOf ? (
            <span className="hidden text-caption tabular-nums text-muted-foreground lg:inline">
              {t(($) => $.as_of, { time: asOf })}
            </span>
          ) : null}
          <SegmentedToggle
            value={String(windowHours) as `${CollaborationWindow}`}
            options={COLLABORATION_WINDOWS.map(
              (hours) => [String(hours) as `${CollaborationWindow}`, t(($) => $.window[WINDOW_KEYS[hours]])] as const,
            )}
            onChange={(value) => setWindowHours(Number(value) as CollaborationWindow)}
            buttonClassName="px-2 py-0.5 text-caption"
          />
        </div>
      </PageHeader>

      <div ref={restoreScrollRef} data-tab-scroll-root="boards" className="flex-1 overflow-y-auto">
        <TabsContent value={view} className="mx-auto max-w-[1440px] space-y-5 p-6">
          {!index || !summary ? (
            query.isError ? (
              <CollectionPageState
                icon={TriangleAlert}
                title={t(($) => $.error)}
                actions={
                  <Button variant="outline" size="sm" onClick={() => void refetch()}>
                    {t(($) => $.retry)}
                  </Button>
                }
              />
            ) : (
              <div aria-hidden="true" className="space-y-5">
                <Skeleton className="h-20 rounded-lg" />
                <Skeleton className="h-80 rounded-lg" />
              </div>
            )
          ) : (
            <div
              ref={board}
              className={cn(
                "space-y-5 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
                query.isPlaceholderData && "opacity-60",
              )}
            >
              <div className="space-y-2">
                <SummaryStrip
                  summary={summary}
                  onShowAttention={
                    view === "tasks" || summary.attention === 0
                      ? undefined
                      : () => pick(view, outcomeNodeId("attention"), null)
                  }
                />
                {index.snapshot.truncated ? (
                  <p className="text-caption text-muted-foreground">{t(($) => $.truncated)}</p>
                ) : null}
              </div>
              {view === "tasks" ? (
                <TasksBoard index={index} pick={taskPick} onPick={setTaskPick} />
              ) : (
                // Keyed by board, so a hover on one is not carried to the other.
                <FlowBoard
                  key={view}
                  kind={view}
                  index={index}
                  summary={summary}
                  picked={openSquad ? squadNodeId(openSquad) : picks[view]}
                  onPick={(id, squadId) => pick(view, id, squadId)}
                />
              )}
            </div>
          )}
          {/* Not part of the board above: a squad with no node on it, or on an
              empty board, still has a run graph, and its own snapshot. Keyed by
              squad, so a pick on one squad's graph is not carried to the next. */}
          {openSquad ? (
            <SquadFlowCard
              key={openSquad}
              squadId={openSquad}
              windowHours={windowHours}
              reveal={revealSquad && !!index}
              onClose={closeSquad}
            />
          ) : null}
        </TabsContent>
      </div>
    </Tabs>
  );
}

/** The same six numbers above every board, read from the same snapshot. */
function SummaryStrip({ summary, onShowAttention }: { summary: BoardSummary; onShowAttention?: () => void }) {
  const { t } = useBoardsT();
  const cell = "relative flex min-w-0 flex-col gap-1.5 px-4 py-3";
  const figure = "text-title font-semibold leading-none";
  const label = "truncate text-caption text-muted-foreground";
  const note = "text-micro text-muted-foreground";
  return (
    <dl className="grid grid-cols-2 divide-x divide-y overflow-hidden rounded-lg border bg-card sm:grid-cols-3 lg:grid-cols-6 lg:divide-y-0">
      <div data-summary="running" className={cell}>
        <dt className={label}>{t(($) => $.summary.running)}</dt>
        <dd data-value={summary.running} className={cn(figure, summary.running > 0 && "text-brand")}>
          <NumberFlow value={summary.running} />
        </dd>
        {summary.unattachedInFlight > 0 ? (
          <dd className={note}>{t(($) => $.summary.outside_running, { count: summary.unattachedInFlight })}</dd>
        ) : null}
      </div>
      <div data-summary="queued" className={cell}>
        <dt className={label}>{t(($) => $.summary.queued)}</dt>
        <dd data-value={summary.queued} className={figure}>
          <NumberFlow value={summary.queued} />
        </dd>
      </div>
      <div data-summary="attention" className={cell}>
        <dt className={label}>{t(($) => $.summary.attention)}</dt>
        <dd data-value={summary.attention} className={cn(figure, summary.attention > 0 && "text-destructive")}>
          {onShowAttention ? (
            // The number is a way in: it picks the node that lists the
            // issues. The button stays inside the definition and stretches
            // over the whole cell.
            <button
              type="button"
              aria-label={`${t(($) => $.summary.show_attention)}: ${summary.attention}`}
              onClick={onShowAttention}
              className="outline-none after:absolute after:inset-0 after:transition-colors after:content-[''] hover:after:bg-accent/50 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
            >
              <NumberFlow value={summary.attention} />
            </button>
          ) : (
            <NumberFlow value={summary.attention} />
          )}
        </dd>
      </div>
      <div data-summary="handoffs" className={cell}>
        <dt className={label}>{t(($) => $.summary.handoffs)}</dt>
        <dd data-value={summary.handoffs} className={figure}>
          <NumberFlow value={summary.handoffs} />
        </dd>
      </div>
      <div data-summary="agents" className={cell}>
        <dt className={label}>{t(($) => $.summary.agents)}</dt>
        <dd data-value={summary.agents} className={figure}>
          <NumberFlow value={summary.agents} />
        </dd>
      </div>
      <div data-summary="unattached" className={cell}>
        <dt className={label}>{t(($) => $.summary.unattached)}</dt>
        <dd data-value={summary.unattached} className={cn(figure, "flex items-baseline gap-2 text-muted-foreground")}>
          <NumberFlow value={summary.unattached} />
          {summary.unattachedFailed > 0 ? (
            <span className="text-caption font-normal text-destructive">
              {t(($) => $.summary.outside_failed, { count: summary.unattachedFailed })}
            </span>
          ) : null}
        </dd>
        <dd className={note}>{t(($) => $.summary.unattached_hint)}</dd>
      </div>
    </dl>
  );
}

function BoardEmpty({ children }: { children: ReactNode }) {
  return <CollectionPageState icon={Workflow} title={children} size="compact" />;
}

/** The agents board or the squads board: the flow canvas and what is picked on it. */
function FlowBoard({
  kind,
  index,
  summary,
  picked,
  onPick,
}: {
  kind: FlowBoardKind;
  index: CollaborationIndex;
  summary: BoardSummary;
  picked: string | null;
  /** `squadId` is set when the node stands for a squad, which has a run graph to open. */
  onPick: (id: string | null, squadId: string | null) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const { getActorName } = useActorName();
  const { data: squads } = useQuery(squadListOptions(wsId));
  const squadById = useMemo(() => new Map((squads ?? []).map((squad) => [squad.id, squad])), [squads]);
  const squadName = useCallback((squadId: string) => squadById.get(squadId)?.name ?? null, [squadById]);
  // getActorName changes identity when the lists it reads load; the model is
  // rebuilt then, and only then.
  const model = useMemo(
    () =>
      buildFlowModel(index, kind, {
        nameOf: (type, id) => (type === "agent" ? getActorName("agent", id) : (squadById.get(id)?.name ?? id)),
        leaderOf: (squadId) => squadById.get(squadId)?.leader_id ?? null,
      }),
    [index, kind, getActorName, squadById],
  );

  const canvas = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  const [hovered, setHovered] = useState<string | null>(null);
  // A pick outlives the data it was made on: a node that left the window
  // reads as no pick.
  const selected = picked && model.nodes.some((node) => node.id === picked) ? picked : null;
  const focus = hovered && model.nodes.some((node) => node.id === hovered) ? hovered : selected;
  const lit = useMemo(() => flowLit(model, index, focus), [model, index, focus]);
  const select = useCallback(
    (id: string) => {
      if (selected === id) return onPick(null, null);
      const node = model.nodes.find((candidate) => candidate.id === id);
      // Whether the squad can be read is the run graph's to find out: the
      // list here leaves archived squads out, and their runs are still drawn.
      const opens = node?.kind === "squad" && node.squadId !== NO_SQUAD;
      onPick(id, opens ? node.squadId : null);
    },
    [onPick, selected, model],
  );
  const clear = () => {
    // The button goes away with the pick; focus returns to the node it was on.
    const node = selected ? canvas.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(selected)}"] button`) : null;
    onPick(null, null);
    node?.focus();
  };

  // Stacked under a tall canvas, the detail is off screen when a pick is
  // made; beside it, it is already in view and this does nothing. Only for a
  // pick made while the board is up: one it arrived with (the squad in the
  // URL) must not move a scroll the platform has just put back.
  const shown = useRef(picked);
  useEffect(() => {
    if (shown.current === picked) return;
    shown.current = picked;
    if (selected) aside.current?.scrollIntoView?.({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [picked, selected, reduced]);

  if (index.snapshot.runs.length === 0 && summary.attention === 0) {
    return (
      <BoardEmpty>
        {summary.unattached > 0
          ? t(($) => $.empty_unattached, { count: summary.unattached })
          : t(($) => $.empty)}
      </BoardEmpty>
    );
  }
  return (
    // Side by side when this column, not the window, has room for both.
    <div className="@container">
      <div className="grid gap-4 @5xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-3 rounded-lg border bg-card/30 p-3">
          {/* Clipped in the block direction too: nodes are placed ahead of a
              canvas whose height is still moving. */}
          <div className="overflow-x-auto overflow-y-hidden">
            {/* The padding keeps a node's focus ring inside the scroller. */}
            <div ref={canvas} className="mx-auto w-fit p-1">
              <FlowCanvas
                model={model}
                index={index}
                lit={lit}
                focused={focus !== null}
                selected={selected}
                onSelect={select}
                onHover={setHovered}
                squadName={squadName}
              />
            </div>
          </div>
          <FlowLegend />
        </div>
        <aside ref={aside} className="min-w-0 rounded-lg border bg-card/30 p-3 @5xl:sticky @5xl:top-0 @5xl:max-h-[calc(100dvh-8rem)] @5xl:self-start @5xl:overflow-y-auto">
          <div className="flex h-6 items-center gap-2">
            <h2 className="text-caption font-medium text-muted-foreground">{t(($) => $.detail.title)}</h2>
            {selected ? (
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
            {selected ? (
              <FlowDetail model={model} index={index} selected={selected} squadName={squadName} />
            ) : (
              <p className="text-caption text-muted-foreground">{t(($) => $.detail.hint)}</p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

function TasksBoard({
  index,
  pick,
  onPick,
}: {
  index: CollaborationIndex;
  pick: TaskPick;
  onPick: (pick: TaskPick) => void;
}) {
  const { t } = useBoardsT();
  const rows = useMemo(() => buildTaskRows(index), [index]);
  // The first row is on the timeline when the board first opens, and stays
  // there: a refresh that reorders the rows must not swap the timeline
  // someone is reading. Only when the picked row leaves the snapshot does
  // the first row take its place.
  const [latched, setLatched] = useState(pick.task);
  const first = rows[0]?.id ?? null;
  if (first !== null && !rows.some((row) => row.id === latched)) setLatched(first);
  const selected = rows.find((row) => row.id === latched) ?? null;
  // The page keeps the pick, so it is still there after a look at another board.
  useEffect(() => {
    if (latched !== pick.task) onPick({ task: latched, run: null });
  }, [latched, pick.task, onPick]);

  if (rows.length === 0) return <BoardEmpty>{t(($) => $.tasks.empty)}</BoardEmpty>;
  return (
    <div className="space-y-4">
      <TaskTable rows={rows} selected={selected?.id ?? null} onSelect={setLatched} />
      {selected ? (
        <TaskTimelinePanel
          key={selected.id}
          row={selected}
          index={index}
          pickedRun={pick.task === selected.id ? pick.run : null}
          onPickRun={(run) => onPick({ task: selected.id, run })}
        />
      ) : null}
    </div>
  );
}
