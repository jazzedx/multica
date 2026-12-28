import { z } from "zod";

export const repositoryWatchSchema = z.object({
  preference: z.enum(["auto", "on", "off"]),
  branches: z.array(z.string()),
  owners: z.array(z.string().uuid()),
  email: z.boolean(),
  lark: z.boolean(),
  is_owner: z.boolean().catch(false),
  can_manage: z.boolean().catch(false),
  available: z.boolean().catch(false),
});
export type RepositoryWatch = z.infer<typeof repositoryWatchSchema>;

const count = z.number().nonnegative();
const optionalText = z.string().nullish();
const metric = count.nullish().transform((value) => value ?? null);
export const protocols = ["ssh", "telnet", "sftp", "ftp"] as const;
export type Protocol = (typeof protocols)[number];
export type AuthType = "password" | "private_key";
export type ConnectionInput = {
  name: string;
  protocol: Protocol;
  host: string;
  port: number;
  username: string;
  auth_type: AuthType;
  relay_id?: string | null;
  connection_mode?: "relay" | "direct";
  secret?: string;
  host_fingerprint?: string;
  root_path?: string;
  agent_access?: ServerAgentAccess;
  allowed_agent_ids?: string[];
};
export type ServerAgentAccess = "all" | "selected";

export const serverSchema = z.object({
  id: z.string(),
  name: z.string(),
  protocol: z.enum([...protocols, "unknown"]).catch("unknown"),
  host: z.string(),
  port: count,
  username: z.string().default(""),
  auth_type: z.enum(["password", "private_key", "unknown"]).catch("unknown"),
  relay_id: z.string().min(1).nullable().default(null),
  connection_mode: z.enum(["relay", "direct"]).optional().catch(undefined),
  host_fingerprint: optionalText,
  root_path: optionalText,
  has_secret: z.boolean().default(false),
  updated_at: optionalText,
  // Servers from backends without per-server access admit every agent; an
  // unknown mode is shown as the restrictive one.
  agent_access: z.enum(["all", "selected"]).default("all").catch("selected"),
  allowed_agent_ids: z.array(z.string()).default([]).catch([]),
});
export const portSchema = z.object({
  port: count,
  protocol: z.string(),
  address: z.string().default(""),
});
const usage = z.object({ total_bytes: count, used_bytes: count });
const containerSchema = z.object({
  id: z.string().default(""),
  name: z.string(),
  image: z.string().default(""),
  state: z.string().default("unknown"),
  status: z.string().default(""),
});
const serviceSchema = z.object({
  name: z.string(),
  state: z.string().default("unknown"),
  sub_state: optionalText,
  result: optionalText,
  health: z.string().default("unknown"),
  sampled_at: optionalText,
  ports: z
    .array(portSchema)
    .nullish()
    .transform((value) => value ?? []),
});
export const sampleSchema = z.object({
  status: z
    .enum(["available", "partial", "unavailable", "stale", "unknown"])
    .catch("unknown"),
  sampled_at: optionalText,
  last_success_at: optionalText,
  cpu_percent: metric,
  load_average: z
    .object({ one: count, five: count, fifteen: count })
    .nullish()
    .transform((value) => value ?? null),
  memory: usage.nullish().transform((value) => value ?? null),
  storage: z
    .array(usage.extend({ mount: z.string() }))
    .nullish()
    .transform((value) => value ?? []),
  containers: z
    .array(containerSchema)
    .nullish()
    .transform((value) => value ?? []),
  services: z
    .array(serviceSchema)
    .nullish()
    .transform((value) => value ?? []),
  ports: z
    .array(portSchema)
    .nullish()
    .transform((value) => value ?? []),
  containers_available: z.boolean().optional(),
  services_available: z.boolean().optional(),
  ports_available: z.boolean().optional(),
  capabilities: z
    .object({ system: z.boolean(), files: z.boolean() })
    .optional(),
  reason: optionalText,
});
// A bad reading only invalidates that reading, never the server identity.
// Older backends return the same inventory without samples.
export const serverWithSampleSchema = serverSchema.extend({
  sample: sampleSchema
    .refine((row) => row.status !== "unknown" && Number.isFinite(Date.parse(row.sampled_at ?? "")))
    .optional()
    .catch(undefined),
});
export const repositoriesSchema = z.object({
  repositories: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      provider: z.string(),
      description: optionalText,
      status: z
        .enum(["ready", "unconfigured", "unsupported", "unknown"])
        .catch("unknown"),
    }),
  ),
});
const list = <S extends z.ZodType>(item: S) =>
  z
    .array(item)
    .nullish()
    .transform((rows) => rows ?? []);
const attribution = z
  .enum(["agent", "unknown_agent", "unattributed", "unknown"])
  .catch("unknown");
/**
 * How a commit was produced (VTX-160). `""` and an unknown value both mean
 * the backend could not classify it, so the value stays `undefined` rather
 * than falling back to a guess. Upstream commits carry `upstream: true` and
 * no origin.
 */
export const commitOrigins = ["multica", "multica_inferred", "ai_outside", "other", ""] as const;
export type CommitOrigin = (typeof commitOrigins)[number];
const commitOrigin = z.enum(commitOrigins).optional().catch(undefined);
/**
 * Origin totals over a window (top level), a day (`buckets[]`) or a git
 * author (`authors[]`): non-merge, non-upstream commits only. Every counter
 * defaults to 0 and a malformed object reads as "not reported", so an older
 * backend never breaks the board.
 */
export const originTotalsSchema = z.object({
  scope: count.default(0),
  multica: count.default(0),
  multica_inferred: count.default(0),
  ai_outside: count.default(0),
  other: count.default(0),
});
export type OriginTotals = z.infer<typeof originTotalsSchema>;
// A missing or malformed object reads as "not reported" (null), never as a
// zero total an older backend never sent.
const originTotals = originTotalsSchema
  .nullish()
  .transform((value) => value ?? null)
  .catch(null);
const summary = z.object({
  commits: count,
  merges: count,
  commit_additions: metric,
  commit_deletions: metric,
  merge_additions: metric,
  merge_deletions: metric,
});
const commit = z.object({
  upstream: z.boolean().optional(),
  sha: z.string(),
  subject: z.string(),
  author: z.string(),
  committed_at: z.string(),
  additions: metric,
  deletions: metric,
  attribution,
  agent_name: optionalText,
  parents: z
    .array(z.string())
    .nullish()
    .transform((rows) => rows ?? []),
  origin: commitOrigin,
});
const merge = z.object({
  number: count,
  title: z.string(),
  pr_created_at: optionalText,
  merged_at: optionalText,
  branch: optionalText,
  sha: optionalText,
  author: z.string(),
  attribution,
  agent_name: optionalText,
  additions: metric,
  deletions: metric,
  origin: commitOrigin,
});
const contributor = z.object({
  name: z.string(),
  kind: attribution,
  agent_id: optionalText,
  commits: count,
  upstream_commits: count.optional(),
  merges: count.default(0),
  additions: metric,
  deletions: metric,
  merge_additions: metric,
  merge_deletions: metric,
  platform_user_id: optionalText,
  platform_user_name: optionalText,
  platform_match: optionalText,
});
export const activitySchema = z.object({
  summary,
  origin: originTotals,
  contributors: z.array(contributor).default([]),
  authors: z
    .array(contributor.extend({ kind: z.literal("author"), origin: originTotals }))
    .optional(),
  commits: list(commit),
  merges: list(merge),
  buckets: z.array(summary.extend({ date: z.string(), origin: originTotals })).default([]),
  page: count,
  per_page: count,
  has_more: z.boolean(),
  has_more_merges: z.boolean().default(false),
  open_merges: list(merge).default([]),
  partial: z.boolean().default(false),
  refreshed_at: optionalText,
  observed_at: optionalText,
});
const file = z.object({
  id: z.string(),
  path: z.string(),
  old_path: optionalText,
  status: z.string(),
  additions: metric,
  deletions: metric,
  binary: z.boolean().default(false),
  truncated: z.boolean().default(false),
});
export const buildDeploymentSchema = z.object({
  id: z.string(),
  workspace_id: z.string().default(""),
  repository_id: optionalText,
  version: z.string(),
  year_offset: count.default(0),
  month: count.default(0),
  seq: count.default(0),
  commit_sha: optionalText,
  commit_subject: optionalText,
  commit_author: optionalText,
  branch: optionalText,
  // queued waits for the release lock; superseded never built because a later
  // bus carried its commit live.
  status: z.enum(["building", "succeeded", "failed", "queued", "superseded"]).catch("failed"),
  started_at: z.string(),
  finished_at: optionalText,
  deployed_at: optionalText,
  image: optionalText,
  environment: optionalText,
  triggered_by: optionalText,
  superseded_by: optionalText,
  is_express: z.boolean().default(false),
  express_downgraded: z.boolean().default(false),
  queued_at: optionalText,
  batch_head_sha: optionalText,
  batch_commit_count: count.default(0),
  // What the bus carried past the previous build, for the +N hover. Older
  // backends omit it entirely, which reads as "no list".
  batch_commits: z
    .array(
      z.object({
        sha: z.string().default(""),
        author: z.string().default(""),
        subject: z.string().default(""),
      }),
    )
    .nullish()
    .transform((value) => value ?? undefined)
    .catch(undefined),
  failure_reason: optionalText,
  created_at: optionalText,
});
// Build duration figures over a workspace's successful builds. Every figure is
// optional: a workspace without a usable build reports no samples, and an older
// backend omits the object entirely, which reads the same on the board.
export const buildDurationStatsSchema = z.object({
  samples: count.default(0),
  median_seconds: count.nullish().transform((value) => value ?? null).catch(null),
  fastest_seconds: count.nullish().transform((value) => value ?? null).catch(null),
  slowest_seconds: count.nullish().transform((value) => value ?? null).catch(null),
  express_count: count.default(0),
  fastest_version: optionalText,
  slowest_version: optionalText,
});
export type BuildDurationStats = z.infer<typeof buildDurationStatsSchema>;
export const buildDeploymentsSchema = z.object({
  build_deployments: z.array(buildDeploymentSchema).default([]),
  duration_stats: buildDurationStatsSchema.nullish().transform((value) => value ?? null).catch(null),
  // The live build, wherever it is in the history. An older backend omits it.
  current_build: buildDeploymentSchema.nullish().transform((value) => value ?? null).catch(null),
});
// One malformed row drops out instead of failing the whole lookup.
const issueOwner = z.object({
  identifier: z.string(),
  issue_id: z.string().default(""),
  owner_id: z.string().nullish().transform((value) => value ?? null),
});
export const issueOwnersSchema = z.object({
  owners: z
    .array(z.unknown())
    .default([])
    .transform((rows) =>
      rows.flatMap((row) => {
        const parsed = issueOwner.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
});
export type IssueOwner = z.infer<typeof issueOwner>;
export const changesSchema = z.object({
  commit,
  files: list(file),
  page: count,
  per_page: count,
  has_more: z.boolean(),
  partial: z.boolean().default(false),
});
export const diffSchema = z.object({ file, patch: z.string() });
export type ServerConnection = z.infer<typeof serverSchema>;
export type ServerSample = z.infer<typeof sampleSchema>;
export type ResourcePort = z.infer<typeof portSchema>;
export type ResourceService = z.infer<typeof serviceSchema>;
export type Repository = z.infer<
  typeof repositoriesSchema
>["repositories"][number];
export type RepositoryActivity = z.infer<typeof activitySchema>;
export type BuildDeployment = z.infer<typeof buildDeploymentSchema>;
