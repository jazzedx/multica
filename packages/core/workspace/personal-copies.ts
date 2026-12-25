import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { ApiError } from "../api/errors";
import type { PersonalCopyIdentity } from "./personal-copy-schema";

export type { PersonalCopyIdentity } from "./personal-copy-schema";

const EMPTY_COPIES: readonly PersonalCopyIdentity[] = [];

/**
 * The workspace's personal copies of shared agents, to name one the viewer
 * cannot open. Consult it only after the agent list has no answer, and never
 * for pickers, presence or permission checks: absence from the agent list is
 * what those rely on.
 *
 * The key sits under `workspaceKeys.agents(wsId)`, so every refresh of the
 * agent list refreshes the copies too.
 */
export function personalCopyListOptions(wsId: string) {
  return queryOptions({
    queryKey: ["workspaces", wsId, "agents", "personal-copies"] as const,
    queryFn: async (): Promise<readonly PersonalCopyIdentity[]> => {
      try {
        return await api.listPersonalCopies(wsId);
      } catch (err) {
        // A viewer who may not read it, or a server that predates it: there is
        // nothing to name, and asking again will not change that.
        if (err instanceof ApiError && [400, 403, 404].includes(err.status)) return EMPTY_COPIES;
        throw err;
      }
    },
    enabled: !!wsId,
  });
}

/** The copies, or a referentially stable empty list while there are none. */
export function usePersonalCopies(wsId: string): readonly PersonalCopyIdentity[] {
  return useQuery(personalCopyListOptions(wsId)).data ?? EMPTY_COPIES;
}
