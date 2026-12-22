import type { Agent } from "@multica/core/types";
import type { definitionBindings } from "../definition-bindings";

type Workers = ReturnType<typeof definitionBindings>["workers"];

/**
 * The agent that runs when the viewer starts work on `agent` through a squad:
 * the agent itself, or for a shared agent the viewer's own copy. Null when the
 * viewer has no single usable copy; the author's computer never stands in.
 */
export function sharedRunner(agent: Agent, workers: Workers, userId: string | null | undefined): Agent | null {
  if (!agent.share_definition || agent.owner_id === userId) return agent;
  return workers.get(agent.id) ?? null;
}
