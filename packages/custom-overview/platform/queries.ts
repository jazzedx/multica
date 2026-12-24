import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@multica/core/api";
import { parseWithFallback } from "@multica/core/api/schema";

/**
 * Platform administrators (VTX-345): an instance-wide role, decoupled from
 * every workspace. The deployment config names the immutable roots; the roots
 * appoint and remove the rest.
 */

const PlatformAdminSchema = z
  .object({
    user_id: z.string(),
    name: z.string().catch(""),
    email: z.string().catch(""),
    avatar_url: z.string().nullable().catch(null),
    source: z.enum(["root", "appointed"]).catch("appointed"),
    appointed_by: z.string().nullable().catch(null),
    appointed_at: z.string().nullable().catch(null),
    removable: z.boolean().catch(false),
  })
  .loose();

const PlatformAdminsSchema = z
  .object({
    admins: z.array(PlatformAdminSchema).catch([]),
    can_manage: z.boolean().catch(false),
    is_platform_admin: z.boolean().catch(false),
  })
  .loose();

const UserCandidateSchema = z
  .object({
    id: z.string(),
    name: z.string().catch(""),
    email: z.string().catch(""),
    avatar_url: z.string().nullable().catch(null),
    is_platform_admin: z.boolean().catch(false),
    is_root: z.boolean().catch(false),
  })
  .loose();

const UserCandidatesSchema = z.object({ users: z.array(UserCandidateSchema).catch([]) }).loose();

export type PlatformAdmin = z.infer<typeof PlatformAdminSchema>;
export type PlatformAdmins = z.infer<typeof PlatformAdminsSchema>;
export type PlatformUserCandidate = z.infer<typeof UserCandidateSchema>;

const EMPTY: PlatformAdmins = { admins: [], can_manage: false, is_platform_admin: false };

export async function getPlatformAdmins(): Promise<PlatformAdmins> {
  return parseWithFallback<PlatformAdmins>(
    await api.request("/api/platform/admins"),
    PlatformAdminsSchema,
    EMPTY,
    { endpoint: "GET /api/platform/admins" },
  );
}

export async function searchPlatformUsers(q: string): Promise<PlatformUserCandidate[]> {
  const search = new URLSearchParams({ q });
  const data = await api.request(`/api/platform/users?${search}`);
  return parseWithFallback<{ users: PlatformUserCandidate[] }>(
    data,
    UserCandidatesSchema,
    { users: [] },
    { endpoint: "GET /api/platform/users" },
  ).users;
}

export async function appointPlatformAdmin(userId: string): Promise<void> {
  await api.request(`/api/global-admins/${encodeURIComponent(userId)}`, { method: "PUT" });
}

export async function removePlatformAdmin(userId: string): Promise<void> {
  await api.request(`/api/global-admins/${encodeURIComponent(userId)}`, { method: "DELETE" });
}

/** Not retried: a refusal is the ordinary answer for a non-platform-admin. */
export function platformAdminsOptions() {
  return queryOptions({
    queryKey: ["platform-admins"] as const,
    queryFn: getPlatformAdmins,
    staleTime: 30_000,
    retry: false,
  });
}

export function platformUsersOptions(q: string) {
  const term = q.trim();
  return queryOptions({
    queryKey: ["platform-users", term] as const,
    queryFn: () => searchPlatformUsers(term),
    enabled: term.length > 0,
    staleTime: 30_000,
    retry: false,
  });
}
