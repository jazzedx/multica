import { z } from "zod";
import type { RuntimeMachineInfo } from "../types";

export const DEFAULT_RUNTIME_MACHINE_INFO: RuntimeMachineInfo = {
  kind: "personal",
  kind_source: "default",
  labels: [],
};

// Lenient: an unknown kind from a newer server degrades to a personal
// computer, which keeps today's owner-managed behaviour.
export const RuntimeMachineInfoSchema = z
  .object({
    kind: z.enum(["personal", "self_hosted"]).catch("personal"),
    kind_source: z
      .enum(["override", "service_account", "default"])
      .catch("default"),
    labels: z.array(z.string()).catch([]),
    // The member whose own credential runs a self-hosted machine; absent
    // when the machine signs in as the service account, or from an older
    // server.
    connected_by: z.string().min(1).optional().catch(undefined),
  })
  .loose();

export const WorkspaceMachineSchema = RuntimeMachineInfoSchema.extend({
  daemon_id: z.string().catch(""),
  // Set when a machine was marked self-hosted while the workspace has no
  // service account: its runtimes stay with their member until it is on.
  service_account_required: z.boolean().catch(false).optional(),
  // Active agents running a shared squad definition on a machine that just
  // became a workspace asset; they no longer claim tasks there.
  shared_definition_agents: z.number().int().nonnegative().catch(0).optional(),
});
