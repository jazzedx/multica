import type {
  CompanyUsageAgentUsages,
  CompanyUsageDay,
  CompanyUsageDays,
  CompanyUsageMemberModel,
  CompanyUsageModel,
  CompanyUsageProjectUsages,
  CompanyUsageWorkspace,
} from "@multica/core/company-usage";
import { estimateCost } from "../runtimes/utils";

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

/** Estimated cost of one model row, the same pricing the shared table uses. */
export function usageRowCost(model: CompanyUsageModel): number {
  return estimateCost({
    model: model.model,
    provider: model.provider,
    input_tokens: model.input_tokens,
    output_tokens: model.output_tokens,
    cache_read_tokens: model.cache_read_tokens,
    cache_write_tokens: model.cache_write_tokens,
    cost_usd_ticks: model.cost_usd_ticks,
    uncosted_input_tokens: model.uncosted_input_tokens,
    uncosted_output_tokens: model.uncosted_output_tokens,
    uncosted_cache_read_tokens: model.uncosted_cache_read_tokens,
    uncosted_cache_write_tokens: model.uncosted_cache_write_tokens,
  });
}

/** One owner's (agent, project, ...) folded usage for the consumption table. */
export interface UsageBreakdownRow {
  key: string;
  name: string;
  models: CompanyUsageModel[];
  tokens: number;
  cost: number;
}

/** Picks just the usage fields from a row that also carries an owner. */
function modelUsageOf(row: CompanyUsageModel): CompanyUsageModel {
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

/**
 * Folds per-owner provider/model rows into one row per owner, biggest Token
 * consumer first. `owner` maps a row to its key and display name; rows whose
 * owner maps to the same key are summed.
 */
export function foldUsageByOwner<T extends CompanyUsageModel>(
  rows: readonly T[] | null | undefined,
  owner: (row: T) => { key: string; name: string },
): UsageBreakdownRow[] {
  if (!rows) return [];
  const byKey = new Map<string, { key: string; name: string; models: CompanyUsageModel[] }>();
  for (const row of rows) {
    const { key, name } = owner(row);
    let entry = byKey.get(key);
    if (!entry) {
      entry = { key, name, models: [] };
      byKey.set(key, entry);
    } else if (!entry.name && name) {
      entry.name = name;
    }
    entry.models.push(modelUsageOf(row));
  }
  return [...byKey.values()]
    .map((entry) => ({
      key: entry.key,
      name: entry.name,
      models: [...entry.models].sort((a, b) => modelTotalTokens(b) - modelTotalTokens(a)),
      tokens: entry.models.reduce((sum, model) => sum + modelTotalTokens(model), 0),
      cost: entry.models.reduce((sum, model) => sum + usageRowCost(model), 0),
    }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
}

/** Per-agent consumption rows; `unnamed` labels an agent that no longer exists. */
export function foldAgentUsage(
  rows: CompanyUsageAgentUsages | null | undefined,
  unnamed: string,
): UsageBreakdownRow[] {
  return foldUsageByOwner(rows, (row) => ({
    key: row.agent_id || "",
    name: row.agent_name || unnamed,
  }));
}

/** Per-project consumption rows; usage outside any project folds under `""`. */
export function foldProjectUsage(
  rows: CompanyUsageProjectUsages | null | undefined,
  noProject: string,
): UsageBreakdownRow[] {
  return foldUsageByOwner(rows, (row) =>
    row.project_id
      ? { key: row.project_id, name: row.project_title || row.project_id }
      : { key: "", name: noProject },
  );
}

/** One day of the workspace usage trend; `dates` always covers the period. */
export interface UsageDaySummary {
  date: string;
  tokens: number;
  cost: number;
}

/**
 * Folds per-day provider/model rows onto the report's date axis so days
 * without usage show as zero instead of a gap. Null when the read failed.
 */
export function foldUsageDaily(
  rows: CompanyUsageDays | null | undefined,
  dates: readonly string[],
): UsageDaySummary[] | null {
  if (rows === null || rows === undefined) return null;
  const byDate = new Map<string, { tokens: number; cost: number }>();
  for (const row of rows as readonly CompanyUsageDay[]) {
    const entry = byDate.get(row.date) ?? { tokens: 0, cost: 0 };
    entry.tokens += modelTotalTokens(row);
    entry.cost += usageRowCost(row);
    byDate.set(row.date, entry);
  }
  return dates.map((date) => ({ date, tokens: byDate.get(date)?.tokens ?? 0, cost: byDate.get(date)?.cost ?? 0 }));
}

/** The four token kinds summed over a workspace's model rows. */
export interface TokenComposition {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

/** Sums input, output and both cache directions over provider/model rows. */
export function foldTokenComposition(models: readonly CompanyUsageModel[]): TokenComposition {
  const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  for (const model of models) {
    sum.input += model.input_tokens;
    sum.output += model.output_tokens;
    sum.cacheRead += model.cache_read_tokens;
    sum.cacheWrite += model.cache_write_tokens;
    sum.total += modelTotalTokens(model);
  }
  return sum;
}
