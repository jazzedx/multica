import type { Agent, RuntimeDevice, RuntimeMachineInfo } from "../types";
import { isRuntimeUsableForUser } from "./access";
import { DEFAULT_RUNTIME_MACHINE_INFO } from "./machine-schema";

// Pure helpers for who manages a runtime. Kept on their own subpath so views
// can import them without touching the many tests that partially mock
// `@multica/core/runtimes`.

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
 * Mirrors the server's canManageRuntimeAsOwner: operations reserved to the
 * runtime owner (visibility and sharing, companion CLI tools, local skill
 * import) are also open to workspace owners/admins when the runtime runs on
 * a self-hosted machine. Personal computers stay with their owner.
 */
export function canManageRuntimeAsOwner({
  runtime,
  userId,
  isAdmin,
}: {
  runtime: RuntimeDevice;
  userId: string | null | undefined;
  isAdmin: boolean;
}): boolean {
  if (userId && runtime.owner_id === userId) return true;
  return isAdmin && isSelfHostedRuntime(runtime);
}

/**
 * Machine commands (daemon update, companion CLI tools, local skill import)
 * pass the server's usage gate before canManageRuntimeAsOwner, so an admin
 * left out of a private self-hosted runtime's member list can send none of
 * them. Use still follows sharing.
 */
export function canCommandRuntimeAsOwner({
  runtime,
  userId,
  isAdmin,
}: {
  runtime: RuntimeDevice;
  userId: string | null | undefined;
  isAdmin: boolean;
}): boolean {
  return (
    isRuntimeUsableForUser(runtime, userId ?? null) &&
    canManageRuntimeAsOwner({ runtime, userId, isAdmin })
  );
}

/**
 * Whether the agent mounts its owner's Composio apps for whoever may invoke
 * it. Non-owners only see the redaction flag, which the server sets exactly
 * when a non-empty allowlist is hidden from them.
 */
export function agentHasComposioOverlay(
  agent: Pick<Agent, "composio_toolkit_allowlist" | "composio_toolkit_allowlist_redacted">,
): boolean {
  return (
    !!agent.composio_toolkit_allowlist_redacted ||
    (agent.composio_toolkit_allowlist ?? []).length > 0
  );
}

/**
 * Code of the 403 the server answers when a workspace owner/admin tries to
 * change access of an agent that mounts its owner's Composio apps.
 */
export const AGENT_ACCESS_COMPOSIO_OWNER_ONLY_CODE = "agent_access_composio_owner_only";

/**
 * Outcome of the access rule: "composio_owner_only" means the viewer could
 * change access but for the agent mounting its owner's Composio apps.
 */
export type AgentAccessDecision = "allowed" | "denied" | "composio_owner_only";

/**
 * Mirrors the server's canSetAgentInvocationAccess: who may invoke an agent
 * is decided by its owner, and also by workspace owners/admins when the agent
 * is bound to a runtime on a self-hosted machine and does not mount its
 * owner's Composio apps. Owning the runtime alone never grants it.
 */
export function agentAccessDecision({
  agentOwnerId,
  hasComposioOverlay,
  runtime,
  userId,
  isAdmin,
}: {
  agentOwnerId: string | null;
  hasComposioOverlay: boolean;
  runtime: RuntimeDevice | null | undefined;
  userId: string | null | undefined;
  isAdmin: boolean;
}): AgentAccessDecision {
  if (userId && agentOwnerId === userId) return "allowed";
  if (!isAdmin || !runtime || !isSelfHostedRuntime(runtime)) return "denied";
  return hasComposioOverlay ? "composio_owner_only" : "allowed";
}

/** Whether agentAccessDecision lets the viewer change access. */
export function canManageAgentAccess(
  input: Parameters<typeof agentAccessDecision>[0],
): boolean {
  return agentAccessDecision(input) === "allowed";
}
