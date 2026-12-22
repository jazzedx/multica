"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { useBoardDay } from "@multica/views/boards/use-board-day";
import { useWorkspaceId } from "@multica/core/hooks";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { useT } from "@multica/views/i18n";
import { useOptionalNavigation } from "@multica/views/navigation";
import { SegmentedToggle } from "@multica/views/common/segmented-toggle";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { graphOptions } from "../queries";
import { shiftCalendarDay } from "@multica/core/calendar";
import { RefreshCw } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { SquadsPlot } from "./visual/squads-plot";
import { TasksPlot } from "./visual/tasks-plot";
import { AgentsPlot } from "./visual/agents-plot";
import { activityWindow, indexGraph } from "./visual/activity-series";
import { useActivityText } from "./visual/activity-content";
import { boardGraphEmpty, type BoardGraph } from "../graph-data";

const RANGE_DAYS = [0, 7, 30, 90] as const;

type BoardView = "agents" | "tasks" | "squads";

interface CollaborationBoardProps {
  view: BoardView;
  src: string;
}

export function CollaborationBoard({ view, src }: CollaborationBoardProps) {
  const viewer = useAuthStore((s) => s.user?.id ?? "");
  const navigation = useOptionalNavigation();
  // The picked squad lives in the URL (?squad=) so reload and the squad page's
  // "Run graph" link land on it. Writing it never refetches: every board reads
  // the same graph and the squad is chosen on the client.
  const [localSquad, setLocalSquad] = useState<string>();
  const urlSquad = navigation ? (navigation.searchParams.get("squad") ?? undefined) : localSquad;
  const focusedSquad = view === "squads" ? urlSquad : undefined;
  const writeSquad = (id: string | undefined) => {
    if (!navigation) {
      setLocalSquad(id);
      return;
    }
    const params = new URLSearchParams(navigation.searchParams);
    if (id) params.set("squad", id);
    else params.delete("squad");
    if (navigation.replaceSearch) navigation.replaceSearch(params);
    else navigation.replace(`${navigation.pathname}${params.size ? `?${params}` : ""}`);
  };
  return (
    <GraphBoard
      key={viewer + src}
      src={src}
      view={view}
      viewer={viewer}
      focusedSquad={focusedSquad}
      onSquadChange={writeSquad}
      onSquadClear={() => writeSquad(undefined)}
    />
  );
}

// Loading, error and empty states take the same place the frame will, so the
// page does not jump when the graph arrives. They are announced: an error as
// an alert, everything else as a status.
function StateCard({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return (
    <div
      role={alert ? "alert" : "status"}
      className="flex min-h-80 flex-1 flex-wrap content-center items-center justify-center gap-3 rounded-xl border bg-card p-6 text-center text-label text-muted-foreground"
    >
      {children}
    </div>
  );
}

function GraphBoard({
  viewer,
  onSquadChange,
  onSquadClear,
  src,
  view,
  focusedSquad,
}: CollaborationBoardProps & {
  viewer: string;
  focusedSquad?: string;
  onSquadChange: (id: string) => void;
  onSquadClear: () => void;
}) {
  const wsId = useWorkspaceId() ?? "";
  const { t } = useT("overview");
  const board = useQuery(graphOptions(wsId, viewer, src));
  const retry = (
    <Button size="sm" variant="outline" disabled={board.isFetching} onClick={() => void board.refetch()}>
      {t(($) => $.retry)}
    </Button>
  );
  const data = board.data?.graph;
  const graph = data && !boardGraphEmpty(view, data) ? data : null;
  // A squad link that names a squad this viewer cannot see never falls back
  // to another squad on its own; the viewer can leave it for the board with
  // the default squad.
  const missingSquad = !!graph && !!focusedSquad && !graph.teams.some((team) => team.id === focusedSquad);
  const unavailable = (
    <StateCard>
      <span>{t(($) => $.graph_squad_unavailable)}</span>
      <Button size="sm" variant="outline" onClick={onSquadClear}>
        {t(($) => $.graph_squad_all)}
      </Button>
    </StateCard>
  );
  return (
    <div className="viz-fill-host flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-1">
      {board.data?.partial && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-2 text-label text-warning"
        >
          {t(($) => $.graph_partial)} {retry}
        </div>
      )}
      {board.isError ? (
        <StateCard alert>
          {t(($) => $.graph_error)} {retry}
        </StateCard>
      ) : !graph ? (
        board.isPending ? (
          <div role="status" className="flex min-h-80 flex-1 flex-col">
            <Skeleton className="flex-1 rounded-xl" />
            <span className="sr-only">{t(($) => $.loading)}</span>
          </div>
        ) : focusedSquad ? (
          // An empty graph cannot hold the linked squad either.
          unavailable
        ) : (
          <StateCard>
            <span>{t(($) => $.graph_empty)}</span>
            {retry}
          </StateCard>
        )
      ) : missingSquad ? (
        unavailable
      ) : (
        <GraphStage
          graph={graph}
          view={view}
          onSquadChange={onSquadChange}
          focusedSquad={focusedSquad}
          refreshing={board.isFetching}
          refresh={() => void board.refetch()}
        />
      )}
    </div>
  );
}

function GraphStage({
  graph,
  view,
  onSquadChange,
  focusedSquad,
  refreshing,
  refresh,
}: {
  graph: BoardGraph;
  view: BoardView;
  focusedSquad?: string;
  onSquadChange: (id: string) => void;
  refreshing: boolean;
  refresh: () => void;
}) {
  const { t } = useT("overview");
  const { calendar, today } = useBoardDay();
  const { stamp, clock } = useActivityText(calendar.timeZone);
  const [days, setDays] = useState(0);
  const [project, setProject] = useState("");
  const index = useMemo(() => indexGraph(graph), [graph]);
  const start = days ? calendar.start(shiftCalendarDay(today, 1 - days)) : null;
  const selected = index.projects.has(project) ? project : "";
  const data = useMemo(() => activityWindow(index, start, selected), [index, start, selected]);
  const scene = {
    index,
    ...data,
    timeZone: calendar.timeZone,
    today,
    startDate: days ? shiftCalendarDay(today, 1 - days) : undefined,
    focusedSquad,
  };
  // The plots stay mounted when a filter or the snapshot changes (their
  // toolbar lives inside them, and fullscreen must survive); each folds this
  // key into the key of its inner, data-bound part instead.
  const filterKey = [selected, start].join("/");
  const resetKey = [filterKey, graph.asOf].join("/");
  const fresh = calendar.date(graph.asOf) === today;
  const shown = clock(graph.asOf, fresh);
  // The name carries the full stamp and, when it is not already part of it
  // (a snapshot from another day shows month/day), the visible text too.
  const asOf = t(($) => $.viz_refresh_as_of, { time: stamp(graph.asOf) });
  const refreshName = fresh ? asOf : `${asOf} · ${shown}`;
  const toolbar = (
    <>
      {!!graph.projects.length && (
        <Select
          items={[
            { value: "", label: t(($) => $.wl_all_projects) },
            ...graph.projects.map((p) => ({ value: p.id, label: p.name })),
          ]}
          value={selected}
          onValueChange={(next) => {
            if (next !== null) setProject(next);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto max-w-50"
            aria-label={t(($) => $.usage_by_project)}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start" className="w-auto min-w-(--anchor-width)">
            <SelectGroup>
              <SelectItem value="">{t(($) => $.wl_all_projects)}</SelectItem>
              {graph.projects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
      <SegmentedToggle
        value={String(days)}
        aria-label={t(($) => $.usage_range)}
        options={RANGE_DAYS.map((n) => [
          String(n),
          n ? t(($) => $.wl_days, { days: n }) : t(($) => $.viz_all),
        ] as const)}
        onChange={(next) => setDays(Number(next))}
      />
      {/* Not `disabled` while fetching: that would drop keyboard focus to the
          page body (and out of fullscreen). Clicks are ignored instead. */}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted-foreground hover:text-foreground aria-disabled:opacity-50"
        aria-label={refreshName}
        title={refreshName}
        aria-disabled={refreshing || undefined}
        aria-busy={refreshing || undefined}
        onClick={() => {
          if (!refreshing) refresh();
        }}
      >
        <RefreshCw className={cn(refreshing && "animate-spin motion-reduce:animate-none")} />
        <span className="tabular-nums">{shown}</span>
      </Button>
    </>
  );
  const plot = { ...scene, toolbar, resetKey, filterKey };
  return (
    <div className="viz-fill-slot">
      {view === "squads" ? (
        <SquadsPlot {...plot} onSquadChange={onSquadChange} />
      ) : view === "tasks" ? (
        <TasksPlot {...plot} />
      ) : (
        <AgentsPlot {...plot} />
      )}
    </div>
  );
}
