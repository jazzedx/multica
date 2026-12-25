import { z } from "zod";
import { ApiError, errorCode } from "../api/errors";
import { parseWithFallback } from "../api/schema";

/**
 * Code of the 409 the server answers when an agent's definition cannot be
 * shared because the agent still runs for other people (as a squad leader or
 * ordinary member, an Autopilot assignee, or a workflow step handler).
 */
export const AGENT_DEFINITION_IN_USE_CODE = "agent_definition_in_use";

export interface AgentDefinitionUsage {
  kind: string;
  id: string;
  name: string;
}

const DefinitionInUseSchema = z.object({
  usages: z
    .array(
      z.object({
        kind: z.string().catch(""),
        id: z.string().catch(""),
        name: z.string().catch(""),
      }),
    )
    .catch([]),
});

/**
 * The places that block sharing, or null when the error is something else.
 */
export function definitionInUseUsages(err: unknown): AgentDefinitionUsage[] | null {
  if (!(err instanceof ApiError) || errorCode(err) !== AGENT_DEFINITION_IN_USE_CODE) return null;
  return parseWithFallback<{ usages: AgentDefinitionUsage[] }>(
    err.body,
    DefinitionInUseSchema,
    { usages: [] },
    { endpoint: "PATCH /api/agents/{id} (definition in use)" },
  ).usages;
}
