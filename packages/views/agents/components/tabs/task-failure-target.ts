"use client";

import { useQuery } from "@tanstack/react-query";
import { useCurrentWorkspace } from "@multica/core/paths";
import { providerDisplayName, runtimeListOptions } from "@multica/core/runtimes";
import { agentListOptions } from "@multica/core/workspace/queries";
import type { AgentTask } from "@multica/core/types";
import { PROVIDER_FAILURE_REASONS, type FailureTarget } from "./task-failure";

type FailureTargetTask = Pick<AgentTask, "agent_id" | "runtime_id" | "usage"> & {
  status?: string;
  failure_reason?: string | null;
};

/**
 * Resolve a run's provider and model from whatever source is available:
 * usage rows first (they carry the model the run actually reported), then the
 * runtime's provider and the agent's configured model. Returns null when
 * neither is known.
 */
export function taskFailureTarget(input: {
  usage?: AgentTask["usage"];
  runtimeProvider?: string | null;
  agentModel?: string | null;
}): FailureTarget | null {
  const usageProviders = new Set<string>();
  const usageModels = new Set<string>();
  for (const entry of input.usage ?? []) {
    const provider = entry.provider?.trim();
    const model = entry.model?.trim();
    if (provider) usageProviders.add(provider);
    if (model) usageModels.add(model);
  }
  const providerSlugs = usageProviders.size > 0
    ? [...usageProviders]
    : input.runtimeProvider?.trim()
      ? [input.runtimeProvider.trim()]
      : [];
  const models = usageModels.size > 0
    ? [...usageModels]
    : input.agentModel?.trim()
      ? [input.agentModel.trim()]
      : [];
  if (providerSlugs.length === 0 && models.length === 0) return null;
  return {
    provider: providerSlugs.map(providerDisplayName).join(", "),
    model: models.join(", "),
  };
}

/**
 * Provider/model for a failed run's label. Only provider-side failures need
 * the target, so the workspace lookups stay idle for every other row.
 */
export function useTaskFailureTarget(task: FailureTargetTask): FailureTarget | null {
  // `useCurrentWorkspace` degrades to null outside a workspace route (some
  // preview/test surfaces), keeping the label usable without a workspace.
  const wsId = useCurrentWorkspace()?.id ?? "";
  const wantsTarget =
    task.status === "failed" && PROVIDER_FAILURE_REASONS.has(task.failure_reason ?? "");
  const usage = task.usage ?? [];
  const usageHasProvider = usage.some((entry) => !!entry.provider?.trim());
  const usageHasModel = usage.some((entry) => !!entry.model?.trim());

  const { data: runtimes } = useQuery({
    ...runtimeListOptions(wsId),
    enabled: wantsTarget && !usageHasProvider && !!task.runtime_id,
  });
  const { data: agents } = useQuery({
    ...agentListOptions(wsId),
    enabled: wantsTarget && !usageHasModel && !!task.agent_id,
  });
  if (!wantsTarget) return null;

  const runtime = task.runtime_id
    ? runtimes?.find((entry) => entry.id === task.runtime_id)
    : undefined;
  const agent = task.agent_id
    ? agents?.find((entry) => entry.id === task.agent_id)
    : undefined;
  return taskFailureTarget({
    usage: task.usage,
    runtimeProvider: runtime?.provider,
    agentModel: agent?.model,
  });
}
