import { z } from "zod";

const reportedValue = z.string().trim().min(1).optional().catch(undefined);
const RelayUpgradeSchema = z.object({
  status: z.enum(["current", "outdated", "unknown"]).catch("unknown"),
  running_version: reportedValue,
  goos: reportedValue,
  goarch: reportedValue,
  target_release: reportedValue,
});

export const WorkspaceRelaySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z
    .enum(["pending", "online", "offline", "revoked", "unknown"])
    .catch("unknown"),
  platform: z.string().nullable().catch(null),
  last_seen_at: z.string().nullable().catch(null),
  paused: z.boolean().optional().catch(undefined),
  upgrade: RelayUpgradeSchema.optional().catch(undefined),
});
export const WorkspaceRelaysSchema = z.object({
  relays: z.array(WorkspaceRelaySchema),
  can_manage: z.boolean().catch(false),
});
export const WorkspaceRelayChoiceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z
    .enum(["pending", "online", "offline", "revoked", "unknown"])
    .catch("unknown"),
  paused: z.boolean().catch(false),
});
export const WorkspaceRelayChoicesSchema = z.object({
  relays: z.array(WorkspaceRelayChoiceSchema),
});
export const ConnectionModeSchema = z.enum(["adaptive", "relay", "direct"]).catch("direct");
export type ConnectionMode = z.infer<typeof ConnectionModeSchema>;
const RelayPoolStationSchema = z.object({
  id: z.string(),
  name: z.string().default("").catch(""),
  role: z.enum(["primary", "backup"]).catch("backup"),
  status: z.enum(["pending", "online", "offline", "revoked", "unknown"]).catch("unknown"),
  paused: z.boolean().catch(false),
  last_seen_at: z.iso.datetime({ offset: true }).optional().catch(undefined),
  latency_ms: z.number().nonnegative().catch(0),
  checked_at: z.iso.datetime({ offset: true }).optional().catch(undefined),
}).transform((row) => ({
  id: row.id,
  name: row.name,
  role: row.role,
  status: row.status,
  paused: row.paused,
  lastSeenAt: row.last_seen_at,
  latencyMs: row.latency_ms,
  checkedAt: row.checked_at,
}));
export const RelayPoolSchema = z.object({
  primary_relay_id: z.string().default("").catch(""),
  backup_relay_ids: z.array(z.string()).catch([]).optional().transform((ids) => ids ?? []),
  configured: z.boolean().catch(false),
  resources: z.array(z.object({
    kind: z.string(),
    resource_id: z.string(),
    name: z.string(),
    connection_mode: ConnectionModeSchema,
  })).optional().catch(undefined).transform((rows) => rows ?? []),
  stations: z.array(RelayPoolStationSchema.nullable().catch(null))
    .optional().catch(undefined)
    .transform((rows) => (rows ?? []).filter((row) => row !== null)),
});
export type RelayPoolStation = z.infer<typeof RelayPoolSchema>["stations"][number];
export const RelayPoolSavedSchema = z.object({ ok: z.literal(true) });
export type RelayPool = z.infer<typeof RelayPoolSchema>;
export const RelayRegistrationSchema = z.object({
  id: z.string().min(1),
  enrollment_token: z.string().min(1),
  expires_at: z.iso.datetime({ offset: true }),
});
export const RelayInUseSchema = z.object({
  code: z.literal("relay_in_use"),
  references: z.object({
    git: z.number().int().nonnegative(),
    mcp: z.number().int().nonnegative(),
    servers: z.number().int().nonnegative(),
  }),
});
export type WorkspaceRelay = z.infer<typeof WorkspaceRelaySchema>;
export type WorkspaceRelays = z.infer<typeof WorkspaceRelaysSchema>;
export type WorkspaceRelayChoice = z.infer<typeof WorkspaceRelayChoiceSchema>;
export type WorkspaceRelayChoices = z.infer<typeof WorkspaceRelayChoicesSchema>;
export type RelayRegistration = z.infer<typeof RelayRegistrationSchema>;

const relayId = z.string().min(1);
const RelayHealthSchema = z.object({
  relay_id: relayId,
  status: z.enum(["healthy", "unavailable", "offline", "paused", "unknown"]).catch("unknown"),
  latency_ms: z.number().nonnegative().catch(0),
  in_flight: z.number().int().nonnegative().catch(0),
  checked_at: z.iso.datetime({ offset: true }).optional().catch(undefined),
}).transform((row) => ({
  relayId: row.relay_id,
  status: row.status,
  latencyMs: row.latency_ms,
  inFlight: row.in_flight,
  checkedAt: row.checked_at,
}));
const RelayRouteSchema = z.object({
  kind: z.enum(["vcs", "mcp", "server"]),
  revision: z.string().min(1),
  resource_id: z.string().min(1),
  name: z.string().min(1),
  relay_id: relayId,
  auth_type: z.enum(["password", "private_key"]).optional().catch(undefined),
  fallback_ids: z.array(relayId).nullish(),
  bound_relay_id: relayId.optional().catch(undefined),
  last_used: z.object({
    relay_id: relayId,
    at: z.iso.datetime({ offset: true }),
  }).optional().catch(undefined),
  health: z.array(RelayHealthSchema).catch([]),
  last_switch: z.object({
    from: relayId,
    to: relayId,
    at: z.iso.datetime({ offset: true }),
  }).optional().catch(undefined),
}).transform((row) => ({
  kind: row.kind,
  revision: row.revision,
  resourceId: row.resource_id,
  name: row.name,
  authType: row.auth_type,
  relayId: row.relay_id,
  fallbackIds: row.fallback_ids ?? [],
  boundRelayId: row.bound_relay_id,
  lastUsed: row.last_used && { relayId: row.last_used.relay_id, at: row.last_used.at },
  health: row.health,
  lastSwitch: row.last_switch,
}));
export const RelayRoutingSchema = z.object({
  resources: z.array(RelayRouteSchema.nullable().catch(null))
    .transform((rows) => rows.filter((row) => row !== null)),
});
export const RelayRoutingSavedSchema = z.object({ ok: z.literal(true) });
export type RelayRouting = z.infer<typeof RelayRoutingSchema>;
export type RelayRoute = RelayRouting["resources"][number];
export type RelayRoutingUpdate = Pick<RelayRoute, "kind" | "revision" | "resourceId" | "relayId" | "fallbackIds"> & {
  promoteId?: string;
};

export const VcsConnectionSchema = z.object({
  id: z.string().min(1),
  workspace_id: z.string().default(""),
  provider: z.string(),
  instance_url: z.string(),
  account_login: z.string().default(""),
  webhook_url: z.string().default(""),
  webhook_path: z.string().default(""),
  created_at: z.string().default(""),
  relay_id: z.string().nullable().optional(),
  connection_mode: ConnectionModeSchema.optional(),
  auth_mode: z.string().optional(),
  board_token_set: z.boolean().catch(false).optional(),
  board_account_login: z.string().optional(),
});
export const VcsConnectionListSchema = z.object({
  connections: z.array(VcsConnectionSchema),
  configured: z.boolean().catch(false),
  can_manage: z.boolean().catch(false),
  available: z.boolean().optional(),
});
export const VcsRepositoriesSchema = z.object({
  repositories: z.array(z.object({
    id: z.string().optional().catch(undefined),
    path_with_namespace: z.string().min(1),
    web_url: z.string().optional().catch(undefined),
  })),
});
export const VcsWebhookSchema = VcsConnectionSchema.extend({
  webhook_secret: z.string().min(1),
});

export const GitLabProjectsSchema = z.array(z.object({
  id: z.number().int(),
  path_with_namespace: z.string().min(1),
}));
export type GitLabProjects = z.infer<typeof GitLabProjectsSchema>;

export const GitLabGroupPageSchema = z.object({
  status: z.number().int(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.array(z.object({
    path_with_namespace: z.string(),
    name: z.string().optional().catch(undefined),
    default_branch: z.string().nullish(),
  })).optional().catch(undefined),
});
export type GitLabGroupPage = z.infer<typeof GitLabGroupPageSchema>;
