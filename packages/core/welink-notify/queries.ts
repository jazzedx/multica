import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api";
import { parseWithFallback } from "../api/schema";

/**
 * WeLink notification settings (VTX-329 A-1): the per-workspace notification
 * policy, plus the instance-wide platform administrator identity the page and
 * the account menu read (VTX-345).
 */

// Events a notification policy or template can be configured for. Agent
// notifications are delivered directly to the initiating member and are not
// policy-driven, so they stay out of this list.
export const WELINK_NOTIFY_EVENTS = ["ops_alert", "blocked_task"] as const;
export type WelinkNotifyEvent = (typeof WELINK_NOTIFY_EVENTS)[number];

// Every event that can appear in the delivery log, including agent-authored
// notifications that bypass policies.
export const WELINK_NOTIFY_DELIVERY_EVENTS = ["ops_alert", "blocked_task", "agent_notification"] as const;
export type WelinkNotifyDeliveryEvent = (typeof WELINK_NOTIFY_DELIVERY_EVENTS)[number];

export const WELINK_ALERT_LEVELS = ["critical", "warning", "info"] as const;
export type WelinkAlertLevel = (typeof WELINK_ALERT_LEVELS)[number];

export const WELINK_FREQUENCY_WINDOWS = ["once", "15m", "30m", "2h", "24h"] as const;
export type WelinkFrequencyWindow = (typeof WELINK_FREQUENCY_WINDOWS)[number];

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

const PolicyConditionExprSchema = z
  .object({
    op: z.string().catch(">="),
    val: z.string().catch(""),
  })
  .loose();

const PolicyConditionSchema = z.record(z.string(), PolicyConditionExprSchema).catch({});

const PolicyFrequencySchema = z
  .object({
    dedupe_window: z.string().catch(""),
  })
  .loose();

const PolicySchema = z
  .object({
    id: z.string().catch(""),
    event: z.enum(WELINK_NOTIFY_EVENTS),
    condition: PolicyConditionSchema,
    frequency: PolicyFrequencySchema,
    recipient_group_ids: z.array(z.string()).catch([]),
    enabled: z.boolean().catch(true),
    sort_order: z.number().catch(0),
    min_level: z.enum(WELINK_ALERT_LEVELS).nullable().catch(null),
    recipient_ids: z.array(z.string()).catch([]),
  })
  .loose();

const RosterMemberSchema = z
  .object({
    account: z.string().catch(""),
    employee_no: z.string().catch(""),
    name: z.string().catch(""),
    english_name: z.string().catch(""),
    nickname: z.string().catch(""),
    department: z.string().catch(""),
  })
  .loose();

const RecipientGroupSchema = z
  .object({
    id: z.string().catch(""),
    name: z.string().catch(""),
    member_ids: z.array(z.string()).catch([]),
    // A group robot: notifications go to this WeLink group assistant webhook.
    webhook_url: z.string().optional().catch(""),
    // A group robot's uploaded member roster and the accounts to @.
    roster: z.array(RosterMemberSchema).optional().catch([]),
    at_accounts: z.array(z.string()).optional().catch([]),
  })
  .loose();

const EventTemplateSchema = z
  .object({
    title: z.string().catch(""),
    body: z.array(z.string()).catch([]),
    variables: z.array(z.string()).catch([]),
  })
  .loose();

const EventDefinitionSchema = z
  .object({
    event: z.enum(WELINK_NOTIFY_EVENTS),
    label: z.string().catch(""),
    source: z.string().catch(""),
    scene: z.string().catch(""),
    template: EventTemplateSchema.catch({ title: "", body: [], variables: [] }),
  })
  .loose();

const WelinkTemplateSchema = z
  .object({
    event: z.enum(WELINK_NOTIFY_EVENTS),
    title: z.string().catch(""),
    body: z.array(z.string()).catch([]),
    variables: z.array(z.string()).catch([]),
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

export const DeliverySchema = z
  .object({
    id: z.string(),
    queue_id: z.string().catch(""),
    event: z.string().catch(""),
    recipient_id: z.string().catch(""),
    recipient_name: z.string().catch(""),
    status: z.string().catch(""),
    code: z.string().catch(""),
    message: z.string().nullable().catch(null),
    last_error: z.string().nullable().catch(null),
    title: z.string().catch(""),
    content: z.string().catch(""),
    attempts: z.number().catch(0),
    source: z.string().catch("policy"),
    agent_id: z.string().optional().catch(""),
    agent_name: z.string().optional().catch(""),
    task_id: z.string().optional().catch(""),
    upstream_mode: z.string().optional().catch(""),
    next_attempt_at: z.string().nullable().catch(null),
    delivered_at: z.string().nullable().catch(null),
    created_at: z.string().catch(""),
    updated_at: z.string().catch(""),
  })
  .loose();

const WelinkNotifyConfigSchema = z
  .object({
    access: z.enum(["write", "read"]).catch("read"),
    is_global_admin: z.boolean().catch(false),
    can_manage_global_admins: z.boolean().catch(false),
    installation: z
      .object({
        status: z.enum(["not_connected", "active"]).catch("not_connected"),
        // A-2 explicit sender gate: mock (inert, default), real, disabled.
        sender: z.enum(["mock", "real", "disabled"]).catch("disabled"),
        // VTX-410 B: the instance-wide app id (not a secret) and whether a
        // sealed secret is stored. The secret itself is never returned.
        app_id: z.string().catch(""),
        has_secret: z.boolean().catch(false),
      })
      .loose()
      .catch({ status: "not_connected" as const, sender: "disabled" as const, app_id: "", has_secret: false }),
    workspaces: z.array(WorkspaceRefSchema).catch([]),
    policies: z.array(PolicySchema).catch([]),
    members: z.array(MemberSchema).catch([]),
    deliveries: z.array(DeliverySchema).catch([]),
    groups: z.array(RecipientGroupSchema).catch([]),
    events: z.array(EventDefinitionSchema).catch([]),
    templates: z.array(WelinkTemplateSchema).catch([]),
  })
  .loose();

export type WelinkNotifyConfig = z.infer<typeof WelinkNotifyConfigSchema>;
export type WelinkNotifyPolicy = z.infer<typeof PolicySchema>;
export type WelinkPolicyCondition = z.infer<typeof PolicyConditionSchema>;
export type WelinkRecipientGroup = z.infer<typeof RecipientGroupSchema>;
export type WelinkGroupRosterMember = z.infer<typeof RosterMemberSchema>;
export type WelinkEventDefinition = z.infer<typeof EventDefinitionSchema>;
export type WelinkNotifyTemplate = z.infer<typeof WelinkTemplateSchema>;
export type WelinkNotifyMember = z.infer<typeof MemberSchema>;
export type WelinkNotifyDelivery = z.infer<typeof DeliverySchema>;
export type WelinkNotifyWorkspaceRef = z.infer<typeof WorkspaceRefSchema>;

export interface WelinkNotifyPolicyInput {
  id?: string;
  event: WelinkNotifyEvent;
  condition: Record<string, { op: string; val: string }>;
  frequency: { dedupe_window: string };
  recipient_group_ids: string[];
  enabled: boolean;
  sort_order?: number;
}

export interface WelinkRecipientGroupInput {
  id?: string;
  name: string;
  member_ids: string[];
  webhook_url?: string;
  roster?: WelinkGroupRosterMember[];
  at_accounts?: string[];
}

export interface WelinkNotifyTemplateInput {
  event: WelinkNotifyEvent;
  title: string;
  body: string[];
}

const GlobalAdminsSchema = z
  .object({
    global_admin_user_ids: z.array(z.string()).catch([]),
    can_manage: z.boolean().catch(false),
    // Instance-wide platform administrators (VTX-345). The field keeps its
    // VTX-329 name on the wire; the UI calls the role a platform admin.
    is_platform_admin: z.boolean().catch(false),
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

export async function saveWelinkNotifyGroups(input: {
  workspaceId: string;
  groups: WelinkRecipientGroupInput[];
}): Promise<WelinkRecipientGroup[]> {
  const data = await api.request("/api/welink/notify/groups", {
    method: "PUT",
    body: JSON.stringify({ workspace_id: input.workspaceId, groups: input.groups }),
  });
  return parseWithFallback<{ groups: WelinkRecipientGroup[] }>(
    data,
    z.object({ groups: z.array(RecipientGroupSchema).catch([]) }).loose(),
    { groups: [] },
    { endpoint: "PUT /api/welink/notify/groups" },
  ).groups;
}

export async function saveWelinkNotifyTemplates(input: {
  workspaceId: string;
  templates: WelinkNotifyTemplateInput[];
}): Promise<WelinkNotifyTemplate[]> {
  const data = await api.request("/api/welink/notify/templates", {
    method: "PUT",
    body: JSON.stringify({ workspace_id: input.workspaceId, templates: input.templates }),
  });
  return parseWithFallback<{ templates: WelinkNotifyTemplate[] }>(
    data,
    z.object({ templates: z.array(WelinkTemplateSchema).catch([]) }).loose(),
    { templates: [] },
    { endpoint: "PUT /api/welink/notify/templates" },
  ).templates;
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

/** The instance-wide WeLink app state after a credential save or test. */
export interface WelinkInstallationResult {
  status: "not_connected" | "active";
  app_id: string;
  has_secret: boolean;
  sender: "mock" | "real" | "disabled";
  rotated?: boolean;
}

const InstallationResultSchema = z
  .object({
    status: z.enum(["not_connected", "active"]).catch("not_connected"),
    app_id: z.string().catch(""),
    has_secret: z.boolean().catch(false),
    sender: z.enum(["mock", "real", "disabled"]).catch("disabled"),
    rotated: z.boolean().catch(false),
  })
  .loose();

export async function saveWelinkInstallation(input: { appId: string; appSecret: string }): Promise<WelinkInstallationResult> {
  return parseWithFallback<WelinkInstallationResult>(
    await api.request("/api/welink/notify/installation", {
      method: "PUT",
      body: JSON.stringify({ app_id: input.appId, app_secret: input.appSecret }),
    }),
    InstallationResultSchema,
    { status: "not_connected", app_id: "", has_secret: false, sender: "disabled" },
    { endpoint: "PUT /api/welink/notify/installation" },
  );
}

export async function testWelinkInstallation(): Promise<WelinkInstallationResult> {
  return parseWithFallback<WelinkInstallationResult>(
    await api.request("/api/welink/notify/installation/test", { method: "POST" }),
    InstallationResultSchema,
    { status: "not_connected", app_id: "", has_secret: false, sender: "disabled" },
    { endpoint: "POST /api/welink/notify/installation/test" },
  );
}

export interface WelinkBinding {
  status: WelinkBindingStatus;
  welink_user_id: string;
  source: string;
  bound_at: string | null;
  /** Binding row version; a rebind or re-authorization moves it. */
  updated_at?: string | null;
  available: boolean;
}

const WelinkBindingSchema = z
  .object({
    status: z.enum(WELINK_BINDING_STATUSES).catch("unbound"),
    welink_user_id: z.string().catch(""),
    source: z.string().catch(""),
    bound_at: z.string().nullable().catch(null),
    updated_at: z.string().nullable().optional().catch(null),
    available: z.boolean().catch(false),
  })
  .loose();

const EMPTY_BINDING: WelinkBinding = {
  status: "unbound",
  welink_user_id: "",
  source: "",
  bound_at: null,
  updated_at: null,
  available: false,
};

export async function getWelinkBinding(): Promise<WelinkBinding> {
  return parseWithFallback<WelinkBinding>(
    await api.request("/api/welink/bind/status"),
    WelinkBindingSchema,
    EMPTY_BINDING,
    { endpoint: "GET /api/welink/bind/status" },
  );
}

export async function beginWelinkBinding(
  workspaceId: string,
): Promise<{ authorize_url: string; lightapp_entry_url: string }> {
  return parseWithFallback<{ authorize_url: string; lightapp_entry_url: string }>(
    await api.request("/api/welink/bind/begin", {
      method: "POST",
      body: JSON.stringify({ workspace_id: workspaceId }),
    }),
    z.object({
      authorize_url: z.string().catch(""),
      lightapp_entry_url: z.string().catch(""),
    }).loose(),
    { authorize_url: "", lightapp_entry_url: "" },
    { endpoint: "POST /api/welink/bind/begin" },
  );
}

export async function bindWelinkEmployeeNo(employeeNo: string): Promise<WelinkBinding> {
  return parseWithFallback<WelinkBinding>(
    await api.request("/api/welink/bind/employee-no", {
      method: "POST",
      body: JSON.stringify({ employee_no: employeeNo }),
    }),
    WelinkBindingSchema,
    EMPTY_BINDING,
    { endpoint: "POST /api/welink/bind/employee-no" },
  );
}

export async function unbindWelink(): Promise<WelinkBinding> {
  return parseWithFallback<WelinkBinding>(
    await api.request("/api/welink/bind", { method: "DELETE" }),
    WelinkBindingSchema,
    EMPTY_BINDING,
    { endpoint: "DELETE /api/welink/bind" },
  );
}

/** Account-scoped: the Apps page card shows the signed-in member's binding. */
export function welinkBindingOptions() {
  return queryOptions({
    queryKey: ["welink-notify", "binding"] as const,
    queryFn: getWelinkBinding,
    staleTime: 15_000,
    retry: false,
  });
}

export async function getGlobalAdmins(): Promise<GlobalAdmins> {
  return parseWithFallback<GlobalAdmins>(
    await api.request("/api/global-admins"),
    GlobalAdminsSchema,
    { global_admin_user_ids: [], can_manage: false, is_platform_admin: false },
    { endpoint: "GET /api/global-admins" },
  );
}

/**
 * The platform administrator ids for the member badges and the account menu
 * entry. Account-scoped: it needs no workspace, so a platform administrator
 * with no workspace still learns who they are. Not retried: the endpoint
 * answers 200 for every signed-in user and a failure simply hides the entry.
 */
export function globalAdminsOptions() {
  return queryOptions({
    queryKey: ["global-admins"] as const,
    queryFn: getGlobalAdmins,
    staleTime: 30_000,
    retry: false,
  });
}
