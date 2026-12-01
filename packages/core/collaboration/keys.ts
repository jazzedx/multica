import type { QueryClient } from "@tanstack/react-query";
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

/** Refetches every mounted snapshot of a workspace: its boards and its squads' run graphs. */
export function invalidateCollaborationQueries(qc: QueryClient, wsId: string): void {
  void qc.invalidateQueries({ queryKey: collaborationKeys.all(wsId) });
}
