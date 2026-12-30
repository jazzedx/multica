import { useCallback } from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { api, parseWithFallback } from "../api";
import { useWSEvent, useWSReconnect } from "../realtime/hooks";
import type { IssueUpdatedPayload } from "../types";
import { collaborationKeys, invalidateCollaborationQueries } from "./keys";
import { CollaborationSchema, type Collaboration } from "./schema";

export { collaborationKeys, invalidateCollaborationQueries } from "./keys";
export type {
  Collaboration,
  CollaborationIssue,
  CollaborationIssueDuration,
  CollaborationIssueSpan,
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
export async function fetchCollaboration(
  windowHours: CollaborationWindow,
  squadId?: string,
  signal?: AbortSignal,
): Promise<Collaboration> {
  const scope = squadId ? `&squad_id=${encodeURIComponent(squadId)}` : "";
  const raw = await api.request(`/api/dashboard/collaboration?window_hours=${windowHours}${scope}`, { signal });
  const parsed = parseWithFallback<Collaboration | null>(raw, CollaborationSchema, null, {
    endpoint: "GET /api/dashboard/collaboration",
  });
  if (!parsed) throw new Error("GET /api/dashboard/collaboration returned a malformed body");
  return parsed;
}

// Task events refresh this through use-realtime-sync; issue events and a
// reconnect through useCollaborationLive. The staleTime is the tab-focus
// safety net.
export function collaborationOptions(wsId: string, windowHours: CollaborationWindow, squadId?: string) {
  return queryOptions({
    queryKey: squadId
      ? collaborationKeys.squad(wsId, squadId, windowHours)
      : collaborationKeys.window(wsId, windowHours),
    queryFn: ({ signal }) => fetchCollaboration(windowHours, squadId, signal),
    enabled: !!wsId,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: true,
    // A picture that was not on screen heard nothing: not the issue events,
    // and not a reconnect. Opening one always asks again.
    refetchOnMount: "always",
  });
}

/**
 * Keeps every mounted snapshot of a workspace current between the task-event
 * refetches: the boards' and each squad's. An issue change that moves something
 * on a picture (status, assignee, blockers, parent, title, a new or deleted
 * issue) refetches them; a burst of them, as when an agent files a batch of
 * sub-issues, is answered by one refetch. So is a reconnect, for what was
 * missed while it was down. A hidden page refetches nothing until it is shown.
 *
 * `task:message` frames are left alone. The server sends a run's frames only to
 * clients subscribed to that run, no board draws the per-run tool counters, and
 * writing a frame into the cache would restart the boards' one-minute refresh
 * and their "updated just now" for data that was not read again.
 */
export function useCollaborationLive(wsId: string): void {
  const qc = useQueryClient();
  const refetch = useCallback(() => invalidateCollaborationQueries(qc, wsId), [qc, wsId]);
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
