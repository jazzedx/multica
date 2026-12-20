import { z } from "zod";

const count = z.number().int().nonnegative().catch(0);

export const ServiceAccountImpactSchema = z
  .object({
    runtimes: count,
    agents: count,
    daemon_credentials: count,
    // Runtimes that run on a member's own login: turning the setting off
    // hands them back to that member. Older servers omit it.
    returned_runtimes: count,
  })
  .loose();

export const ServiceAccountSchema = z
  .object({
    user_id: z.string(),
    name: z.string().catch(""),
    email: z.string().catch(""),
    created_by: z.string().nullable().catch(null),
    created_at: z.string().catch(""),
  })
  .loose();

/**
 * The workspace service account setting. A malformed account degrades to
 * "off" so the UI never offers actions for an account it cannot name.
 */
export const WorkspaceServiceAccountSchema = z
  .object({
    enabled: z.boolean().catch(false),
    account: ServiceAccountSchema.nullable().catch(null),
    impact: ServiceAccountImpactSchema.nullable().catch(null),
  })
  .loose();

export const ServiceAccountBootstrapTokenSchema = z
  .object({
    token: z.string().min(1),
    expires_at: z.string().catch(""),
  })
  .loose();

export const ServiceAccountDaemonCredentialSchema = z
  .object({
    id: z.string().min(1),
    daemon_id: z.string().catch(""),
    profile: z.string().catch(""),
    device_name: z.string().catch(""),
    created_at: z.string().catch(""),
    last_used_at: z.string().nullable().catch(null),
  })
  .loose();

export const ServiceAccountDaemonCredentialsSchema = z.array(
  ServiceAccountDaemonCredentialSchema,
);

export type ServiceAccountImpact = z.infer<typeof ServiceAccountImpactSchema>;
export type ServiceAccount = z.infer<typeof ServiceAccountSchema>;
export type WorkspaceServiceAccount = z.infer<typeof WorkspaceServiceAccountSchema>;
export type ServiceAccountBootstrapToken = z.infer<typeof ServiceAccountBootstrapTokenSchema>;
export type ServiceAccountDaemonCredential = z.infer<typeof ServiceAccountDaemonCredentialSchema>;

export const DISABLED_SERVICE_ACCOUNT: WorkspaceServiceAccount = {
  enabled: false,
  account: null,
  impact: null,
};
