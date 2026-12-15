"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { useReducedMotion } from "@multica/core/appearance";
import { useBoardDay } from "@multica/views/boards/use-board-day";
import { useWorkspaceId } from "@multica/core/hooks";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { useT } from "@multica/views/i18n";
import { artifactOptions, graphOptions } from "../queries";
import { shiftCalendarDay } from "@multica/core/calendar";
import { RefreshCw } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { SquadsPlot } from "./visual/squads-plot";
import { TasksPlot } from "./visual/tasks-plot";
import { AgentsPlot } from "./visual/agents-plot";
import { activityWindow, indexGraph } from "./visual/activity-series";
import { useActivityText } from "./visual/activity-content";
import type { BoardGraph } from "../graph-data";

interface ArtifactBoardProps {
  view: "agents" | "tasks" | "squads";
  focusedSquad?: string;
  src: string;
  title: string;
  emptyMessage?: string;
}

export function ArtifactBoard(props: ArtifactBoardProps) {
  const { t } = useT("overview");
  const [detailed, setDetailed] = useState(false);
  const [squad, setSquad] = useState<{ source: string; id: string }>();
  const selectedTeam = squad?.source === props.src ? squad.id : props.focusedSquad;
  const src = selectedTeam
    ? props.src.replace(/&squad=[^&]*/, "") + "&squad=" + encodeURIComponent(selectedTeam)
    : props.src;
  const viewer = useAuthStore((s) => s.user?.id ?? "");
  const mode = (
    <div className="flex shrink-0 gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label={props.title}>
      {[t(($) => $.viz_interactive), t(($) => $.viz_detailed)].map((label, i) => (
        <button
          key={i}
          type="button"
          aria-pressed={detailed === (i === 1)}
          className={cn(
            "rounded-sm px-2.5 py-1 text-body font-medium transition-colors motion-reduce:transition-none",
            detailed === (i === 1)
              ? "bg-background text-foreground shadow-surface"
              : "text-muted-foreground hover:text-foreground",
          )}
          onClick={() => setDetailed(i === 1)}
        >
          {label}
        </button>
      ))}
    </div>
  );
  return detailed ? (
    <>
      <div className="mb-3 flex">{mode}</div>
      <ReplayBoard {...props} src={src} />
    </>
  ) : (
    <GraphBoard
      key={viewer + props.src}
      {...props}
      viewer={viewer}
      mode={mode}
      focusedSquad={selectedTeam}
      onSquadChange={(id) => setSquad({ source: props.src, id })}
    />
  );
}

function GraphBoard({
  viewer,
  mode,
  onSquadChange,
  src,
  view,
  focusedSquad,
  emptyMessage,
}: ArtifactBoardProps & { viewer: string; mode: React.ReactNode; onSquadChange: (id: string) => void }) {
  const wsId = useWorkspaceId() ?? "";
  const { t } = useT("overview");
  const board = useQuery(graphOptions(wsId, viewer, src));
  const retry = (
    <Button size="sm" variant="outline" disabled={board.isFetching} onClick={() => void board.refetch()}>
      {t(($) => $.retry)}
    </Button>
  );
  const graph = board.data?.graph;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-1">
      {board.data?.partial && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-2 text-label text-warning"
        >
          {t(($) => $.graph_partial)} {retry}
        </div>
      )}
      {board.isError || !graph ? (
        <>
          <div className="flex">{mode}</div>
          {board.isError ? (
            <div
              role="alert"
              className="flex flex-1 items-center justify-center gap-3 text-body text-muted-foreground"
            >
              {t(($) => $.graph_error)} {retry}
            </div>
          ) : board.isPending ? (
            <Skeleton className="min-h-48 flex-1" aria-label={t(($) => $.loading)} />
          ) : (
            <div className="m-auto flex flex-wrap items-center justify-center gap-3 text-label text-muted-foreground">
              <span>{emptyMessage ?? t(($) => $.graph_empty)}</span>
              {retry}
            </div>
          )}
        </>
      ) : (
        <GraphStage
          graph={graph}
          view={view}
          mode={mode}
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
  mode,
  onSquadChange,
  focusedSquad,
  refreshing,
  refresh,
}: Pick<ArtifactBoardProps, "view" | "focusedSquad"> & {
  graph: BoardGraph;
  mode: React.ReactNode;
  onSquadChange: (id: string) => void;
  refreshing: boolean;
  refresh: () => void;
}) {
  const { t } = useT("overview");
  const { calendar, today } = useBoardDay();
  const { stamp } = useActivityText(calendar.timeZone);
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
  const key = [view, selected, start, graph.asOf].join("/");
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        {mode}
        <span className="hidden text-caption text-muted-foreground xl:inline">
          {t(($) => $.viz_latest)} {stamp(graph.asOf)}
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {!!graph.projects.length && (
            <select
              aria-label={t(($) => $.usage_by_project)}
              className="h-8 max-w-full rounded-md border border-input bg-surface px-2 text-body sm:max-w-52"
              value={selected}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="">{t(($) => $.wl_all_projects)}</option>
              {graph.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <div
            className="flex flex-wrap items-center gap-0.5 rounded-md bg-muted p-0.5"
            role="group"
            aria-label={t(($) => $.usage_range)}
          >
            {[0, 7, 30, 90].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setDays(n)}
                aria-pressed={n === days}
                className={cn(
                  "rounded-sm px-2.5 py-1 text-body font-medium tabular-nums transition-colors motion-reduce:transition-none",
                  n === days
                    ? "bg-background text-foreground shadow-surface"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {n ? t(($) => $.wl_days, { days: n }) : t(($) => $.viz_all)}
              </button>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={t(($) => $.viz_refresh)}
            title={t(($) => $.viz_refresh)}
            disabled={refreshing}
            onClick={refresh}
          >
            <RefreshCw className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")} />
          </Button>
        </div>
      </div>
      <div className="flex min-w-0 shrink-0 flex-col">
        {view === "squads" ? (
          <SquadsPlot key={key} {...scene} onSquadChange={onSquadChange} />
        ) : view === "tasks" ? (
          <TasksPlot key={key} {...scene} />
        ) : (
          <AgentsPlot key={key} {...scene} />
        )}
      </div>
    </>
  );
}

function ReplayBoard({ src, title, emptyMessage }: ArtifactBoardProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const wsId = useWorkspaceId() ?? "";
  const viewer = useAuthStore((s) => s.user?.id ?? "");
  const { calendar, today } = useBoardDay();
  const still = useReducedMotion();
  const query = new URLSearchParams({ tz: calendar.timeZone, today, still: still ? "1" : "0" });
  const board = useQuery(artifactOptions(wsId, viewer, src + "&" + query));
  const { t } = useT("overview");

  const syncTheme = useCallback(() => {
    // A sandboxed srcDoc has an opaque origin. Send only a colour preference.
    const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
    frameRef.current?.contentWindow?.postMessage({ type: "board-theme", theme }, "*");
  }, []);

  useEffect(() => {
    const themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => themeObserver.disconnect();
  }, [syncTheme]);

  const retry = (
    <Button size="sm" variant="outline" disabled={board.isFetching} onClick={() => void board.refetch()}>
      {t(($) => $.retry)}
    </Button>
  );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card">
      {board.isError ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-body text-muted-foreground"
        >
          {t(($) => $.graph_error)}
          {retry}
        </div>
      ) : board.isPending ? (
        <Skeleton className="absolute inset-0 rounded-none" aria-label={t(($) => $.loading)} />
      ) : (
        <>
          {board.data.partial && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-center gap-2 border-b p-2 text-label text-warning"
            >
              {t(($) => $.graph_partial)}
              {retry}
            </div>
          )}
          {!board.data.html ? (
            <p className="m-auto text-label text-muted-foreground">
              {emptyMessage ?? t(($) => $.graph_empty)}
            </p>
          ) : (
            <iframe
              key={src}
              ref={frameRef}
              sandbox="allow-scripts"
              srcDoc={board.data.html}
              title={title}
              onLoad={syncTheme}
              className="block min-h-0 w-full flex-1 border-0 bg-card"
            />
          )}
        </>
      )}
    </div>
  );
}
