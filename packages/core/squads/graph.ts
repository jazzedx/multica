import { useCallback } from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { api, parseWithFallback } from "../api";
import { useWSEvent } from "../realtime/hooks";
import type { IssueUpdatedPayload, TaskMessagePayload } from "../types";
import { squadGraphKeys } from "./graph-keys";
import { SquadGraphSchema, type SquadGraph } from "./graph-schema";

export { squadGraphKeys, invalidateSquadGraphQueries } from "./graph-keys";

/** The windows the graph offers, in hours. The server caps it at seven days. */
export const SQUAD_GRAPH_WINDOWS = [1, 24, 168] as const;
export type SquadGraphWindow = (typeof SQUAD_GRAPH_WINDOWS)[number];

/**
 * The issues and runs a squad's run graph draws. A body that does not parse
 * fails the request: an empty fallback would read as a quiet squad.
 */
export async function fetchSquadGraph(squadId: string, windowHours: SquadGraphWindow): Promise<SquadGraph> {
  const raw = await api.request(`/api/squads/${squadId}/graph?window_hours=${windowHours}`);
  const parsed = parseWithFallback<SquadGraph | null>(raw, SquadGraphSchema, null, {
    endpoint: "GET /api/squads/:id/graph",
  });
  if (!parsed) throw new Error("GET /api/squads/:id/graph returned a malformed body");
  return parsed;
}

// Task events invalidate this through use-realtime-sync and issue events
// through useSquadGraphLive; the staleTime is the tab-focus safety net the
// members status uses too.
export function squadGraphOptions(wsId: string, squadId: string, windowHours: SquadGraphWindow) {
  return queryOptions({
    queryKey: squadGraphKeys.window(wsId, squadId, windowHours),
    queryFn: () => fetchSquadGraph(squadId, windowHours),
    enabled: !!wsId && !!squadId,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: true,
  });
}

/**
 * Folds one streamed tool call into a graph snapshot: the run's counter goes
 * up and its newest tool changes. Frames the snapshot already counted, frames
 * of other kinds and frames for runs that are not on the graph leave it
 * untouched, returning the same object so nothing re-renders.
 */
export function applyToolCallToSquadGraph(graph: SquadGraph, frame: TaskMessagePayload): SquadGraph {
  if (frame.type !== "tool_use") return graph;
  const index = graph.runs.findIndex((run) => run.id === frame.task_id);
  if (index === -1) return graph;
  const run = graph.runs[index]!;
  if (frame.seq <= run.last_tool_seq) return graph;
  const runs = graph.runs.slice();
  runs[index] = {
    ...run,
    tool_calls: run.tool_calls + 1,
    last_tool: frame.tool ?? run.last_tool,
    last_tool_seq: frame.seq,
  };
  return { ...graph, runs };
}

/**
 * Keeps a mounted squad graph current between the task-event refetches. Tool
 * calls are too frequent to refetch for, so each one patches the cached
 * snapshot in place. Issue changes that move a node or an edge (status,
 * assignee, blockers, parent, title, a new or deleted issue) refetch it.
 */
export function useSquadGraphLive(wsId: string, squadId: string): void {
  const qc = useQueryClient();

  const onMessage = useCallback(
    (payload: unknown) => {
      const frame = payload as TaskMessagePayload;
      if (frame?.type !== "tool_use") return;
      qc.setQueriesData<SquadGraph>({ queryKey: squadGraphKeys.squad(wsId, squadId) }, (graph) =>
        graph ? applyToolCallToSquadGraph(graph, frame) : graph,
      );
    },
    [qc, wsId, squadId],
  );
  useWSEvent("task:message", onMessage);

  const refetch = useCallback(() => {
    void qc.invalidateQueries({ queryKey: squadGraphKeys.squad(wsId, squadId) });
  }, [qc, wsId, squadId]);
  const onIssueUpdated = useCallback(
    (payload: unknown) => {
      const change = payload as IssueUpdatedPayload;
      if (
        change?.status_changed ||
        change?.assignee_changed ||
        change?.blockers_changed ||
        change?.parent_changed ||
        change?.title_changed
      ) {
        refetch();
      }
    },
    [refetch],
  );
  useWSEvent("issue:updated", onIssueUpdated);
  useWSEvent("issue:created", refetch);
  useWSEvent("issue:deleted", refetch);
}
