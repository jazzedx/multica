import type {
  CompanyUsageMemberModel,
  CompanyUsageModel,
  CompanyUsageWorkspace,
} from "@multica/core/company-usage";

/**
 * Whether a detail row links into its workspace's own usage page. Only
 * workspaces the viewer is a member of open; the rest show numbers only,
 * because entering them would land on a page the viewer cannot read.
 */
export function companyWorkspaceIsOpenable(row: Pick<CompanyUsageWorkspace, "slug" | "viewer_role">): boolean {
  return row.viewer_role !== null && row.slug !== "";
}

/** The role label key for a viewer role, or null when it is not one we name. */
export function companyRoleKey(role: string | null): "owner" | "admin" | "member" | "guest" | null {
  switch (role) {
    case "owner":
    case "admin":
    case "member":
    case "guest":
      return role;
    default:
      return null;
  }
}

/**
 * The companies the overview names outright, keyed by the owner email domain.
 * Any other domain is grouped under its own domain so a new company still reads
 * as a separate group before it is given a name here.
 */
export const KNOWN_COMPANY_DOMAINS = {
  "hustcad.com": "hustcad",
  "poissonsoft.com": "poissonsoft",
} as const;
export type KnownCompany = (typeof KNOWN_COMPANY_DOMAINS)[keyof typeof KNOWN_COMPANY_DOMAINS];

/** The lowercased domain part of the workspace owner's email, or "" when absent. */
export function ownerEmailDomain(email: string | null | undefined): string {
  const value = (email ?? "").trim().toLowerCase();
  const at = value.lastIndexOf("@");
  return at >= 0 && at < value.length - 1 ? value.slice(at + 1) : "";
}

export interface CompanyWorkspaceGroup<T> {
  /** Grouping key: the owner email domain, or "" when the workspace has none. */
  domain: string;
  /** The named company for a known domain, null for any other domain. */
  company: KnownCompany | null;
  workspaces: T[];
}

/**
 * Groups workspaces by the company behind their owner's email domain. The two
 * named companies come first in their fixed order, then other domains
 * alphabetically, and workspaces without an owner email last.
 */
export function groupWorkspacesByCompany<T extends Pick<CompanyUsageWorkspace, "owner_email">>(
  rows: readonly T[],
): CompanyWorkspaceGroup<T>[] {
  const byDomain = new Map<string, T[]>();
  for (const row of rows) {
    const domain = ownerEmailDomain(row.owner_email);
    const list = byDomain.get(domain);
    if (list) list.push(row);
    else byDomain.set(domain, [row]);
  }
  const knownOrder = Object.keys(KNOWN_COMPANY_DOMAINS);
  const rank = (domain: string) => {
    const known = knownOrder.indexOf(domain);
    if (known >= 0) return known;
    return domain === "" ? Number.MAX_SAFE_INTEGER : knownOrder.length;
  };
  return [...byDomain.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([domain, workspaces]) => ({
      domain,
      company: (KNOWN_COMPANY_DOMAINS as Record<string, KnownCompany | undefined>)[domain] ?? null,
      workspaces,
    }));
}

/** Every token a model row counts: input, output and both cache directions. */
export function modelTotalTokens(
  model: Pick<CompanyUsageModel, "input_tokens" | "output_tokens" | "cache_read_tokens" | "cache_write_tokens">,
): number {
  return model.input_tokens + model.output_tokens + model.cache_read_tokens + model.cache_write_tokens;
}

/** The display name of a provider/model row. */
export function modelName(model: Pick<CompanyUsageModel, "provider" | "model">): string {
  return model.model || model.provider || "—";
}

/** Copies a member-model row's usage fields into the plain model shape. */
export function memberModelUsage(row: CompanyUsageMemberModel): CompanyUsageModel {
  return {
    provider: row.provider,
    model: row.model,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    cache_read_tokens: row.cache_read_tokens,
    cache_write_tokens: row.cache_write_tokens,
    cost_usd_ticks: row.cost_usd_ticks,
    uncosted_input_tokens: row.uncosted_input_tokens,
    uncosted_output_tokens: row.uncosted_output_tokens,
    uncosted_cache_read_tokens: row.uncosted_cache_read_tokens,
    uncosted_cache_write_tokens: row.uncosted_cache_write_tokens,
  };
}

export interface MemberModelSummary {
  /** Accountable member id; "" when the runs had no accountable person. */
  userId: string;
  userName: string;
  models: CompanyUsageModel[];
  tokens: number;
  modelCount: number;
}

/**
 * Folds one workspace's per-member provider/model rows into one summary per
 * person, biggest Token consumer first. Rows without an accountable person
 * fold into a single unattributed summary (`userId` "").
 */
export function foldMemberModels(rows: readonly CompanyUsageMemberModel[] | null | undefined): MemberModelSummary[] {
  if (!rows) return [];
  const byUser = new Map<string, { userId: string; userName: string; models: CompanyUsageModel[] }>();
  for (const row of rows) {
    const key = row.user_id || "";
    let entry = byUser.get(key);
    if (!entry) {
      entry = { userId: key, userName: row.user_name || "", models: [] };
      byUser.set(key, entry);
    } else if (!entry.userName && row.user_name) {
      entry.userName = row.user_name;
    }
    entry.models.push(memberModelUsage(row));
  }
  return [...byUser.values()]
    .map((entry) => {
      const models = [...entry.models].sort((a, b) => modelTotalTokens(b) - modelTotalTokens(a));
      return {
        userId: entry.userId,
        userName: entry.userName,
        models,
        tokens: models.reduce((sum, model) => sum + modelTotalTokens(model), 0),
        modelCount: new Set(models.map((model) => `${model.provider}\u0000${model.model}`)).size,
      };
    })
    .sort((a, b) => b.tokens - a.tokens || a.userName.localeCompare(b.userName));
}
