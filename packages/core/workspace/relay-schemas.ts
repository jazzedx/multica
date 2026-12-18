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
  upgrade: RelayUpgradeSchema.optional().catch(undefined),
});
export const WorkspaceRelaysSchema = z.object({
  relays: z.array(WorkspaceRelaySchema),
  can_manage: z.boolean().catch(false),
});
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
export type RelayRegistration = z.infer<typeof RelayRegistrationSchema>;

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
