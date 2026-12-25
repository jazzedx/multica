import type { QueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { errorCode } from "../api/errors";
import type { Agent } from "../types";
import { cacheAgentResponse, workspaceKeys } from "../workspace/queries";

/** Code of the 409 the server answers when an active agent has the name. */
export const AGENT_NAME_TAKEN_CODE = "agent_name_taken";

/**
 * Names to try, in order, for a person's private copy of a shared definition.
 * Agent names are unique per workspace and display names are not, so later
 * candidates add part of the user id and then a counter.
 */
export function personalCopyNames(sourceName: string, user: { id: string; name?: string | null }): string[] {
  const base = `${sourceName} · ${user.name || user.id.slice(0, 8)}`;
  return [base, `${base} · ${user.id.slice(0, 4)}`, `${base} · 2`];
}

/**
 * Creates the viewer's private copy of a shared definition on one of their
 * own runtimes, retrying with another name when the name is taken, and makes
 * the new agent visible to list and detail caches.
 */
export async function createPersonalCopy(
  qc: QueryClient,
  wsId: string,
  input: {
    source: { id: string; name: string };
    user: { id: string; name?: string | null };
    runtimeId: string;
    squadId?: string;
  },
): Promise<Agent> {
  const names = personalCopyNames(input.source.name, input.user);
  for (let i = 0; ; i++) {
    try {
      const created = await api.createAgent({
        name: names[i]!,
        permission_mode: "private",
        definition_source_id: input.source.id,
        runtime_id: input.runtimeId,
        ...(input.squadId ? { definition_squad_id: input.squadId } : {}),
      });
      cacheAgentResponse(qc, wsId, created);
      void qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
      return created;
    } catch (error) {
      if (i < names.length - 1 && errorCode(error) === AGENT_NAME_TAKEN_CODE) continue;
      throw error;
    }
  }
}
