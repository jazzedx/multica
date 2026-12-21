import { useCallback, useEffect, useRef } from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { api, parseWithFallback } from "../api";
import { useWSEvent, useWSReconnect } from "../realtime/hooks";
import type { IssueUpdatedPayload, TaskMessagePayload } from "../types";
import { collaborationKeys, invalidateCollaborationQueries } from "./keys";
import { CollaborationSchema, type Collaboration } from "./schema";

export { collaborationKeys, invalidateCollaborationQueries } from "./keys";
export type {
  Collaboration,
  CollaborationIssue,
  CollaborationIssueDuration,
  CollaborationIssueStage,
  CollaborationRun,
  CollaborationRunSource,
  CollaborationUnattachedRuns,
} from "./schema";

/** The windows a snapshot can be asked for, in hours. The server caps a bounded one at 30 days. */
export const COLLABORATION_WINDOWS = [1, 24, 168] as const;
/** The delivery-efficiency board's periods: 7 days, 30 days, and 0 for all time. */
export const TASK_PERIOD_WINDOWS = [168, 720, 0] as const;
export type CollaborationWindow =
  | (typeof COLLABORATION_WINDOWS)[number]
  | (typeof TASK_PERIOD_WINDOWS)[number];

/**
 * The runs and issues the boards draw: the whole workspace's, or with
 * `squadId` only the runs attributed to that squad and the issues assigned to
 * it. A body that does not parse fails the request: an empty fallback would
 * read as a quiet workspace.
 */
export async function fetchCollaboration(windowHours: CollaborationWindow, squadId?: string): Promise<Collaboration> {
  const scope = squadId ? `&squad_id=${encodeURIComponent(squadId)}` : "";
  const raw = await api.request(`/api/dashboard/collaboration?window_hours=${windowHours}${scope}`);
  const parsed = parseWithFallback<Collaboration | null>(raw, CollaborationSchema, null, {
    endpoint: "GET /api/dashboard/collaboration",
  });
  if (!parsed) throw new Error("GET /api/dashboard/collaboration returned a malformed body");
  return parsed;
}

// Task events invalidate this through use-realtime-sync; issue events and a
// reconnect through useCollaborationLive. The staleTime is the tab-focus
// safety net.
export function collaborationOptions(wsId: string, windowHours: CollaborationWindow, squadId?: string) {
  return queryOptions({
    queryKey: squadId
      ? collaborationKeys.squad(wsId, squadId, windowHours)
      : collaborationKeys.window(wsId, windowHours),
    queryFn: () => fetchCollaboration(windowHours, squadId),
    enabled: !!wsId,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: true,
    // A picture that was not on screen heard nothing: not the issue events,
    // and not a reconnect. Opening one always asks again.
    refetchOnMount: "always",
  });
}

/**
 * Folds one streamed tool call into a snapshot: the run's counter goes up and
 * its newest tool changes. Frames the snapshot already counted, frames of
 * other kinds and frames for runs that are not in it leave it untouched,
 * returning the same object so nothing re-renders.
 */
export function applyToolCallToCollaboration(snapshot: Collaboration, frame: TaskMessagePayload): Collaboration {
  if (frame.type !== "tool_use") return snapshot;
  const index = snapshot.runs.findIndex((run) => run.id === frame.task_id);
  if (index === -1) return snapshot;
  const run = snapshot.runs[index]!;
  if (frame.seq <= run.last_tool_seq) return snapshot;
  const runs = snapshot.runs.slice();
  runs[index] = {
    ...run,
    tool_calls: run.tool_calls + 1,
    last_tool: frame.tool ?? run.last_tool,
    last_tool_seq: frame.seq,
  };
  return { ...snapshot, runs };
}

/** How long issue events are gathered before one refetch answers them all. */
const REFETCH_DELAY_MS = 150;

/**
 * Keeps every mounted snapshot of a workspace current between the task-event
 * refetches: the boards' and each squad's. Tool calls are too frequent to
 * refetch for, so each one patches the cached snapshots in place. An issue
 * change that moves something on a picture (status, assignee, blockers,
 * parent, title, a new or deleted issue) refetches them; a burst of them, as
 * when an agent files a batch of sub-issues, is answered by one refetch. So
 * is a reconnect, for what was missed while it was down.
 */
export function useCollaborationLive(wsId: string): void {
  const qc = useQueryClient();

  const onMessage = useCallback(
    (payload: unknown) => {
      const frame = payload as TaskMessagePayload;
      if (frame?.type !== "tool_use") return;
      qc.setQueriesData<Collaboration>({ queryKey: collaborationKeys.all(wsId) }, (snapshot) =>
        snapshot ? applyToolCallToCollaboration(snapshot, frame) : snapshot,
      );
    },
    [qc, wsId],
  );
  useWSEvent("task:message", onMessage);

  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (pending.current) clearTimeout(pending.current);
    },
    [],
  );
  const refetch = useCallback(() => {
    if (pending.current) return;
    pending.current = setTimeout(() => {
      pending.current = null;
      invalidateCollaborationQueries(qc, wsId);
    }, REFETCH_DELAY_MS);
  }, [qc, wsId]);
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
  // Whatever happened while the socket was down moved the pictures too.
  useWSReconnect(refetch);
}
