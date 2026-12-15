import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type { MachineKind, RuntimeDevice, RuntimeMachineInfo } from "../types";
import { isRuntimeUsableForUser } from "./access";
import { DEFAULT_RUNTIME_MACHINE_INFO } from "./machine-schema";
import { runtimeKeys } from "./queries";

// Mirrors the server's limits so the editor can refuse early; the server
// still validates every write.
export const MAX_MACHINE_LABELS = 20;
export const MAX_MACHINE_LABEL_LENGTH = 64;

/** The runtime's machine info, or a personal computer with no labels. */
export function runtimeMachineInfo(runtime: RuntimeDevice): RuntimeMachineInfo {
  return runtime.machine ?? DEFAULT_RUNTIME_MACHINE_INFO;
}

/**
 * Whether the runtime runs on a self-hosted cloud machine. Vendor-hosted
 * cloud runtimes are never machines of the workspace.
 */
export function isSelfHostedRuntime(runtime: RuntimeDevice): boolean {
  return (
    runtime.runtime_mode !== "cloud" &&
    runtimeMachineInfo(runtime).kind === "self_hosted"
  );
}

/**
 * The "mine" scope of runtime pickers: runtimes the member owns, plus
 * self-hosted machines the member may use. Self-hosted machines are
 * workspace assets, so they belong next to the member's own computers.
 * With no viewer yet every runtime is in scope, as before.
 */
export function isRuntimeInMineScope(
  runtime: RuntimeDevice,
  currentUserId: string | null,
): boolean {
  if (!currentUserId) return true;
  if (runtime.owner_id === currentUserId) return true;
  return isSelfHostedRuntime(runtime) && isRuntimeUsableForUser(runtime, currentUserId);
}

/**
 * Trims labels, drops empty ones and removes duplicates case-insensitively,
 * keeping the first spelling — the same normalization the server applies.
 */
export function normalizeMachineLabels(labels: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of labels) {
    const label = raw.trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

export interface UpdateWorkspaceMachineInput {
  daemonId: string;
  patch: { kind?: MachineKind | null; labels?: string[] };
}

// Kind and labels are not patched optimistically: the effective kind is
// resolved on the server, so the list refetches once the write settles.
export function useUpdateWorkspaceMachine(wsId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ daemonId, patch }: UpdateWorkspaceMachineInput) =>
      api.updateWorkspaceMachine(wsId, daemonId, patch),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: runtimeKeys.all(wsId) });
    },
  });
}
