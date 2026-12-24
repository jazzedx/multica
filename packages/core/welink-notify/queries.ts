import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api";
import { parseWithFallback } from "../api/schema";

/**
 * WeLink notification settings (VTX-329 A-1): the global administrator
 * appointment and the per-workspace notification policy.
 */

export const WELINK_NOTIFY_EVENTS = ["ops_alert", "blocked_task"] as const;
export type WelinkNotifyEvent = (typeof WELINK_NOTIFY_EVENTS)[number];

export const WELINK_ALERT_LEVELS = ["critical", "warning", "info"] as const;
export type WelinkAlertLevel = (typeof WELINK_ALERT_LEVELS)[number];

export const WELINK_BINDING_STATUSES = ["bound", "unbound", "needs_follow"] as const;
export type WelinkBindingStatus = (typeof WELINK_BINDING_STATUSES)[number];

export type WelinkNotifyAccessLevel = "write" | "read";

const WorkspaceRefSchema = z
  .object({
    id: z.string(),
    name: z.string().catch(""),
    slug: z.string().catch(""),
  })
  .loose();

const PolicySchema = z
  .object({
    event: z.enum(WELINK_NOTIFY_EVENTS),
    min_level: z.enum(WELINK_ALERT_LEVELS).nullable().catch(null),
    recipient_ids: z.array(z.string()).catch([]),
  })
  .loose();

const MemberSchema = z
  .object({
    user_id: z.string(),
    name: z.string().catch(""),
    email: z.string().catch(""),
    role: z.string().catch("member"),
    binding_status: z.enum(WELINK_BINDING_STATUSES).catch("unbound"),
  })
  .loose();

const DeliverySchema = z
  .object({
    id: z.string(),
    event: z.string().catch(""),
    recipient_id: z.string().catch(""),
    status: z.string().catch(""),
    message: z.string().nullable().catch(null),
    delivered_at: z.string().nullable().catch(null),
  })
  .loose();

const WelinkNotifyConfigSchema = z
  .object({
    access: z.enum(["write", "read"]).catch("read"),
    is_global_admin: z.boolean().catch(false),
    can_manage_global_admins: z.boolean().catch(false),
    installation: z
      .object({ status: z.enum(["not_connected", "active"]).catch("not_connected") })
      .loose()
      .catch({ status: "not_connected" as const }),
    workspaces: z.array(WorkspaceRefSchema).catch([]),
    policies: z.array(PolicySchema).catch([]),
    members: z.array(MemberSchema).catch([]),
    deliveries: z.array(DeliverySchema).catch([]),
  })
  .loose();

export type WelinkNotifyConfig = z.infer<typeof WelinkNotifyConfigSchema>;
export type WelinkNotifyPolicy = z.infer<typeof PolicySchema>;
export type WelinkNotifyMember = z.infer<typeof MemberSchema>;
export type WelinkNotifyWorkspaceRef = z.infer<typeof WorkspaceRefSchema>;

export interface WelinkNotifyPolicyInput {
  event: WelinkNotifyEvent;
  min_level: WelinkAlertLevel | null;
  recipient_ids: string[];
}

const GlobalAdminsSchema = z
  .object({
    global_admin_user_ids: z.array(z.string()).catch([]),
    can_manage: z.boolean().catch(false),
  })
  .loose();

export type GlobalAdmins = z.infer<typeof GlobalAdminsSchema>;

/**
 * The configuration page payload for one workspace. Throws when the caller
 * has no access (the endpoint answers 403): the page then shows the
 * "no entry" state.
 */
export async function getWelinkNotifyConfig(workspaceId: string): Promise<WelinkNotifyConfig | null> {
  const search = new URLSearchParams({ workspace_id: workspaceId });
  return parseWithFallback<WelinkNotifyConfig | null>(
    await api.request(`/api/welink/notify/config?${search}`),
    WelinkNotifyConfigSchema,
    null,
    { endpoint: "GET /api/welink/notify/config" },
  );
}

export async function saveWelinkNotifyPolicies(input: {
  workspaceId: string;
  policies: WelinkNotifyPolicyInput[];
}): Promise<WelinkNotifyPolicy[]> {
  const data = await api.request("/api/welink/notify/policies", {
    method: "PUT",
    body: JSON.stringify({
      workspace_id: input.workspaceId,
      policies: input.policies,
    }),
  });
  const parsed = parseWithFallback<{ policies: WelinkNotifyPolicy[] }>(
    data,
    z.object({ policies: z.array(PolicySchema).catch([]) }).loose(),
    { policies: [] },
    { endpoint: "PUT /api/welink/notify/policies" },
  );
  return parsed.policies;
}

/** Not retried: a refusal simply keeps the settings entry hidden. */
export function welinkNotifyConfigOptions(wsId: string) {
  return queryOptions({
    queryKey: ["welink-notify", "config", wsId] as const,
    queryFn: () => getWelinkNotifyConfig(wsId),
    enabled: !!wsId,
    staleTime: 30_000,
    retry: false,
  });
}

export async function getGlobalAdmins(): Promise<GlobalAdmins> {
  return parseWithFallback<GlobalAdmins>(
    await api.request("/api/global-admins"),
    GlobalAdminsSchema,
    { global_admin_user_ids: [], can_manage: false },
    { endpoint: "GET /api/global-admins" },
  );
}

export async function appointGlobalAdmin(userId: string): Promise<GlobalAdmins> {
  return parseWithFallback<GlobalAdmins>(
    await api.request(`/api/global-admins/${encodeURIComponent(userId)}`, { method: "PUT" }),
    GlobalAdminsSchema,
    { global_admin_user_ids: [], can_manage: false },
    { endpoint: "PUT /api/global-admins/{userId}" },
  );
}

export async function removeGlobalAdmin(userId: string): Promise<GlobalAdmins> {
  return parseWithFallback<GlobalAdmins>(
    await api.request(`/api/global-admins/${encodeURIComponent(userId)}`, { method: "DELETE" }),
    GlobalAdminsSchema,
    { global_admin_user_ids: [], can_manage: false },
    { endpoint: "DELETE /api/global-admins/{userId}" },
  );
}

export function globalAdminsOptions(wsId: string) {
  return queryOptions({
    queryKey: ["global-admins", wsId] as const,
    queryFn: getGlobalAdmins,
    enabled: !!wsId,
    staleTime: 30_000,
    retry: false,
  });
}
