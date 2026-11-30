import type { QueryClient } from "@tanstack/react-query";
import { workspaceKeys } from "../workspace/queries";

// Under the squads key, so a squad change (members, leader) refetches the
// graph with everything else about the squad.
export const squadGraphKeys = {
  squad: (wsId: string, squadId: string) => [...workspaceKeys.squads(wsId), squadId, "graph"] as const,
  window: (wsId: string, squadId: string, windowHours: number) =>
    [...workspaceKeys.squads(wsId), squadId, "graph", windowHours] as const,
};

/** Refetches every mounted squad graph of a workspace. */
export function invalidateSquadGraphQueries(qc: QueryClient, wsId: string): void {
  qc.invalidateQueries({
    predicate: (query) => {
      const key = query.queryKey;
      return key[0] === "workspaces" && key[1] === wsId && key[2] === "squads" && key[4] === "graph";
    },
  });
}
