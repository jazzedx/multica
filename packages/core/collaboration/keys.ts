import type { QueryClient } from "@tanstack/react-query";
import { markForCoalescedRefresh } from "../realtime/coalesced-refresh";
import { workspaceKeys } from "../workspace/queries";

// Every snapshot sits under `all`, so one invalidation refetches the workspace
// boards and each squad's run graph alike.
export const collaborationKeys = {
  all: (wsId: string) => [...workspaceKeys.all(wsId), "collaboration"] as const,
  /** The whole workspace's snapshot. */
  window: (wsId: string, windowHours: number) => [...workspaceKeys.all(wsId), "collaboration", windowHours] as const,
  /** One squad's snapshot. */
  squad: (wsId: string, squadId: string, windowHours: number) =>
    [...workspaceKeys.all(wsId), "collaboration", "squad", squadId, windowHours] as const,
};

/**
 * Asks for a refetch of every mounted snapshot of a workspace: its boards and
 * its squads' run graphs. Agents send task and issue events in bursts and every
 * open tab hears all of them, so the request takes the coalesced window: one
 * round per second at most, none while the page is hidden.
 *
 * The snapshots have a batch of their own. A batch does not start another round
 * before its last one has landed, and a 30-day or all-time snapshot can be
 * slow; in the workspace's batch it would hold back the sidebar, table and
 * presence refreshes.
 */
export function invalidateCollaborationQueries(qc: QueryClient, wsId: string): void {
  markForCoalescedRefresh(qc, `${wsId}:collaboration`, [{ queryKey: collaborationKeys.all(wsId) }]);
}
