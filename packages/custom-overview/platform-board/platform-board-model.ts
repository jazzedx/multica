import type {
  CompanyFilter,
  CompanyMemberActivity,
  CompanyUsageAgentUsage,
  CompanyUsageAgents,
  CompanyUsageDay,
  CompanyUsageModel,
  CompanyUsageProjectRow,
  CompanyUsageProjectUsage,
  CompanyUsageTasks,
  CompanyUsageWorkspace,
  CompanyWorkspaceMemberCode,
  CompanyWorkspaceMemberStat,
} from "@multica/core/company-usage";
import { estimateCost } from "@multica/views/runtimes/utils";

// Pure rules of the platform management board (VTX-380). Everything the
// server computes stays as sent: the board only groups, sorts and formats.

/** The platform board refreshes itself every three minutes in the header. */
export const PLATFORM_BOARD_AUTO_REFRESH_MS = 3 * 60_000;

/** Periods offered by the board; the old overview also offered 90 days. */
export const PLATFORM_BOARD_PERIODS = [7, 30, 90] as const;
export type PlatformBoardPeriod = (typeof PLATFORM_BOARD_PERIODS)[number];

export interface PlatformBoardParams {
  days: PlatformBoardPeriod;
  company: CompanyFilter;
  scope: string;
}

export const DEFAULT_PLATFORM_BOARD_PARAMS: PlatformBoardParams = {
  days: 30,
  company: "all",
  scope: "all",
};

/** The company filter options, in the control's order. */
export const COMPANY_FILTER_OPTIONS: readonly CompanyFilter[] = ["all", "poisson", "hustcad", "other"];

/** Workspaces shown in the activity ranking before the "rest" row. */
export const RANK_LIMIT = 10;
/** Workspaces shown in each accordion table before the "other" row. */
export const SECTION_LIMIT = 5;
/** Models shown in the model composition list before "other models". */
export const MODEL_LIMIT = 3;

/** A concrete company a workspace belongs to (never the unfiltered "all"). */
export type WorkspaceCompany = Exclude<CompanyFilter, "all">;

const POISSON_DOMAIN = "poissonsoft.com";
const HUSTCAD_DOMAIN = "hustcad.com";

/**
 * The company a workspace belongs to, from its owner email domain: the two
 * named companies by domain, everything else (including a missing email) as
 * "other". Mirrors the server's company mapping.
 */
export function companyOfEmail(email: string | null | undefined): WorkspaceCompany {
  const value = (email ?? "").trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at < 0 || at === value.length - 1) return "other";
  const domain = value.slice(at + 1);
  if (domain === POISSON_DOMAIN) return "poisson";
  if (domain === HUSTCAD_DOMAIN) return "hustcad";
  return "other";
}

export function workspaceCompany(row: Pick<CompanyUsageWorkspace, "owner_email">): WorkspaceCompany {
  return companyOfEmail(row.owner_email);
}

/** 工作区显示名：name 优先，其次 slug；都为空返回 ""，由组件换成「未命名工作区」。 */
export function workspaceName(
  row: Pick<CompanyUsageWorkspace, "name" | "slug">,
): string {
  return row.name.trim() || row.slug.trim();
}

/** 所有者显示名：owner_name 优先，其次 owner_email 的 @ 前缀；都无返回 ""。 */
export function ownerDisplayName(
  row: Pick<CompanyUsageWorkspace, "owner_name" | "owner_email">,
): string {
  const name = row.owner_name.trim();
  if (name) return name;
  const email = row.owner_email.trim();
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : "";
}

/** hover 内容：名称 · [公司全名 · ]所有者名；空段过滤。 */
export function workspaceTitle(
  name: string,
  owner: string,
  companyFullName: string | null,
): string {
  return [name, companyFullName ?? "", owner]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" · ");
}

export function workspaceMatchesCompany(
  row: Pick<CompanyUsageWorkspace, "owner_email">,
  company: CompanyFilter,
): boolean {
  return company === "all" || workspaceCompany(row) === company;
}

/** The fixed ranking order: most members first, then by name. */
export function sortWorkspacesByMembers<T extends Pick<CompanyUsageWorkspace, "members" | "name">>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => b.members - a.members || a.name.localeCompare(b.name));
}

export function splitTop<T>(rows: readonly T[], limit: number): { top: T[]; rest: T[] } {
  return { top: rows.slice(0, limit), rest: rows.slice(limit) };
}

/** Active members ÷ members as a whole percent, or null when unreadable. */
export function activePercent(active: number | null, members: number): number | null {
  if (active === null || members <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((active / members) * 100)));
}

/** A nice axis step of 1, 2 or 5 × 10ⁿ for a raw maximum. */
export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const factor = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return factor * power;
}

/**
 * A y axis whose top tick is at least the data maximum: step from the data
 * divided by four rounded to a nice number, top rounded up to a whole step.
 */
export function niceAxis(rawMax: number): { step: number; max: number; ticks: number[] } {
  const safe = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 1;
  const step = niceStep(safe / 4);
  const max = Math.max(Math.ceil(safe / step) * step, step);
  const ticks: number[] = [];
  const count = Math.round(max / step);
  for (let i = 0; i <= count; i += 1) {
    ticks.push(Number((i * step).toFixed(10)));
  }
  return { step, max, ticks };
}

/** The x axis date ticks: every 2 days over 7 days, every 5 over 30. */
export function dateTickIndexes(days: number): number[] {
  if (days <= 0) return [];
  const stride = days <= 7 ? 2 : 5;
  const out: number[] = [];
  for (let i = 0; i < days; i += stride) out.push(i);
  if (out[out.length - 1] !== days - 1) out.push(days - 1);
  return out;
}

/**
 * Date ticks for a plot drawn at `plotWidth` pixels: the default stride holds
 * at the design width, wider canvases show more dates and narrower ones fewer,
 * so the axis keeps the same label spacing instead of stretching apart.
 */
export function dateTickIndexesForWidth(
  days: number,
  plotWidth: number,
  designPlotWidth: number,
): number[] {
  if (days <= 0) return [];
  const baseStride = days <= 7 ? 2 : 5;
  const ratio = designPlotWidth > 0 && plotWidth > 0 ? designPlotWidth / plotWidth : 1;
  const stride = Math.max(1, Math.round(baseStride * ratio));
  const step = days > 1 ? plotWidth / (days - 1) : plotWidth;
  const out: number[] = [];
  for (let i = 0; i < days; i += stride) out.push(i);
  if (out[out.length - 1] !== days - 1) {
    // Drop a label that would crowd the final one.
    if (out.length > 1 && (days - 1 - out[out.length - 1]!) * step < 48) out.pop();
    out.push(days - 1);
  }
  return out;
}

export type TrendKey = "members" | "created" | "completed" | "commits";
export const TREND_KEYS: readonly TrendKey[] = ["members", "created", "completed", "commits"];

export interface TrendPoint {
  date: string;
  members: number | null;
  created: number | null;
  completed: number | null;
  commits: number | null;
}

/** The current period's four trend lines, aligned by date. */
export function buildTrend(data: CompanyMemberActivity): TrendPoint[] {
  const taskByDate = new Map(data.tasks.daily.map((day) => [day.date, day]));
  return data.daily.map((day) => {
    const task = taskByDate.get(day.date);
    return {
      date: day.date,
      members: day.active_members,
      created: day.issues_created ?? task?.created ?? null,
      completed: task?.completed ?? null,
      commits: day.commits,
    };
  });
}

/** The previous period's four trend lines, aligned with the current ones. */
export function buildPreviousTrend(data: CompanyMemberActivity): TrendPoint[] {
  return (data.comparison?.daily ?? []).map((day) => ({
    date: day.date,
    members: day.active_members,
    created: day.issues_created,
    completed: day.issues_completed,
    commits: day.commits,
  }));
}

export function trendValues(points: readonly TrendPoint[], key: TrendKey): (number | null)[] {
  return points.map((point) => point[key]);
}

/** Tasks created in the period that are done now ÷ tasks created. */
export function completionRate(tasks: Pick<CompanyUsageTasks, "created" | "done">): number | null {
  if (tasks.created === null || tasks.done === null || tasks.created <= 0) return null;
  return tasks.done / tasks.created;
}

/** Completed ÷ (completed + failed); cancelled runs are excluded. */
export function runSuccessRate(agents: Pick<CompanyUsageAgents, "runs_succeeded" | "runs_failed">): number | null {
  if (agents.runs_succeeded === null || agents.runs_failed === null) return null;
  const denominator = agents.runs_succeeded + agents.runs_failed;
  if (denominator <= 0) return null;
  return agents.runs_succeeded / denominator;
}

export function modelTotalTokens(
  model: Pick<CompanyUsageModel, "input_tokens" | "output_tokens" | "cache_read_tokens" | "cache_write_tokens">,
): number {
  return model.input_tokens + model.output_tokens + model.cache_read_tokens + model.cache_write_tokens;
}

/** The provider-reported cost plus the rate-table estimate for the rest. */
export function modelCost(model: CompanyUsageModel): number {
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

export function totalModelTokens(models: readonly CompanyUsageModel[] | null): number | null {
  if (models === null) return null;
  return models.reduce((sum, model) => sum + modelTotalTokens(model), 0);
}

export function totalModelCost(models: readonly CompanyUsageModel[] | null): number | null {
  if (models === null) return null;
  return models.reduce((sum, model) => sum + modelCost(model), 0);
}

/** Ticks (1e-7 USD) to dollars; null when the count was not read. */
export function usdFromTicks(ticks: number | null | undefined): number | null {
  if (ticks === null || ticks === undefined) return null;
  return ticks / 10_000_000_000;
}

/** A simple change between two readings; null when either is unreadable. */
export function changeOf(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  return current - previous;
}

export type AttentionSource = "blocked" | "failedRuns" | "atRisk";

export interface AttentionSummary {
  value: number;
  source: AttentionSource;
  previous: number | null;
}

/** Non-negative finite metric, or 0 for missing / unreadable input. */
function attentionValue(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

function attentionPrevious(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

/**
 * The "needs attention" KPI: the largest of blocked tasks, failed runs and
 * at-risk projects. Ties keep the first in fixed order
 * blocked → failedRuns → atRisk; previous follows the winning source.
 */
export function attentionSummary(input: {
  blocked: number | null | undefined;
  runsFailed: number | null | undefined;
  atRisk: number | null | undefined;
  previousBlocked?: number | null;
  previousRunsFailed?: number | null;
  previousAtRisk?: number | null;
}): AttentionSummary {
  let value = attentionValue(input.blocked);
  let source: AttentionSource = "blocked";
  let previous = attentionPrevious(input.previousBlocked);
  const failedRuns = attentionValue(input.runsFailed);
  if (failedRuns > value) {
    value = failedRuns;
    source = "failedRuns";
    previous = attentionPrevious(input.previousRunsFailed);
  }
  const atRisk = attentionValue(input.atRisk);
  if (atRisk > value) {
    value = atRisk;
    source = "atRisk";
    previous = attentionPrevious(input.previousAtRisk);
  }
  return { value, source, previous };
}

/** Difference of two rates in percentage points. */
export function rateChangeOf(
  current: number | null | undefined,
  previous: number | null | undefined,
): number | null {
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  return (current - previous) * 100;
}

export interface ModelFamily {
  family: string;
  /** The routing prefix including its trailing slash, or "" when unrouted. */
  route: string;
}

/** Splits "wei-s/claude-opus-5-5" into route "wei-s/" and family "claude-opus-5-5". */
export function parseModelFamily(model: string): ModelFamily {
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return { family: model, route: "" };
  return { family: model.slice(slash + 1), route: model.slice(0, slash + 1) };
}

export interface ModelShareRow {
  key: string;
  provider: string;
  model: string;
  routes: string[];
  tokens: number;
  share: number;
}

interface AggregatedModelRow {
  key: string;
  provider: string;
  model: string;
  routes: string[];
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  share: number;
  cost: number;
}

/** Folds routed and direct rows of the same provider + model family into one row. */
function aggregateModelFamilies(models: readonly CompanyUsageModel[]): AggregatedModelRow[] {
  const total = models.reduce((sum, model) => sum + modelTotalTokens(model), 0);
  const rows = new Map<string, AggregatedModelRow>();
  for (const model of models) {
    const { family, route } = parseModelFamily(model.model);
    const key = `${model.provider}\u0000${family}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        key,
        provider: model.provider,
        model: family,
        routes: [],
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        tokens: 0,
        share: 0,
        cost: 0,
      };
      rows.set(key, row);
    }
    row.input += model.input_tokens;
    row.output += model.output_tokens;
    row.cacheRead += model.cache_read_tokens;
    row.cacheWrite += model.cache_write_tokens;
    row.tokens += modelTotalTokens(model);
    row.cost += modelCost(model);
    if (route && !row.routes.includes(route)) row.routes.push(route);
  }
  return [...rows.values()]
    .map((row) => ({
      ...row,
      routes: [...row.routes].sort(),
      share: total > 0 ? row.tokens / total : 0,
    }))
    .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
}

/** Provider/model-family rows sorted by token share, largest first. */
export function modelShares(models: readonly CompanyUsageModel[]): ModelShareRow[] {
  return aggregateModelFamilies(models).map((row) => ({
    key: row.key,
    provider: row.provider,
    model: row.model,
    routes: row.routes,
    tokens: row.tokens,
    share: row.share,
  }));
}

/** Distinct model families and providers in a usage list. */
export function modelCounts(models: readonly CompanyUsageModel[]): { models: number; providers: number } {
  const modelKeys = new Set<string>();
  const providers = new Set<string>();
  for (const model of models) {
    modelKeys.add(`${model.provider}\u0000${parseModelFamily(model.model).family}`);
    if (model.provider) providers.add(model.provider);
  }
  return { models: modelKeys.size, providers: providers.size };
}

/** A workspace's task outcome mix from the tasks created in the period. */
export interface TaskOutcomeMix {
  done: number;
  active: number;
  blocked: number;
  closed: number;
  total: number;
}

export function workspaceTaskOutcome(tasks: Pick<CompanyUsageTasks, "created" | "done" | "closed" | "blocked">): TaskOutcomeMix | null {
  if (tasks.created === null || tasks.done === null || tasks.closed === null) return null;
  const total = Math.max(0, tasks.created);
  const done = Math.max(0, tasks.done);
  const closed = Math.max(0, tasks.closed);
  const blocked = Math.max(0, tasks.blocked ?? 0);
  const active = Math.max(0, total - done - closed - blocked);
  return { done, active, blocked, closed, total };
}

/** Distinct accountable members in a workspace's member-model rows. */
export function workspaceUsageMembers(workspace: Pick<CompanyUsageWorkspace, "member_models">): number | null {
  if (workspace.member_models === null) return null;
  const people = new Set<string>();
  for (const row of workspace.member_models) {
    if (row.user_id) people.add(row.user_id);
  }
  return people.size;
}

/** One person's share of one provider/model row. */
export interface PersonModelUsage {
  key: string;
  provider: string;
  model: string;
  tokens: number;
  /** Share of this person's total tokens (0..1). */
  share: number;
}

export interface PersonUsageRow {
  key: string;
  userId: string;
  name: string;
  models: string[];
  /** The person's provider/model rows, largest token share first. */
  modelUsage: PersonModelUsage[];
  runs: number | null;
  tokens: number;
  cost: number;
  unattributed: boolean;
}

/**
 * One workspace's usage folded per accountable member: tokens and cost from
 * member_models, runs from member_stats. Runs with no accountable person are
 * one separate "Unattributed" row. Each row also carries the person's own
 * provider/model split so the per-person view can show which models they used
 * and how much of their usage each model took.
 */
export function personUsageRows(workspace: Pick<CompanyUsageWorkspace, "member_models" | "member_stats">): PersonUsageRow[] {
  const models = workspace.member_models;
  if (models === null) return [];
  const runsByUser = new Map<string, number>();
  for (const stat of workspace.member_stats ?? []) {
    runsByUser.set(stat.user_id, (runsByUser.get(stat.user_id) ?? 0) + stat.runs);
  }
  const rows = new Map<string, PersonUsageRow & { modelTokens: Map<string, PersonModelUsage> }>();
  for (const model of models) {
    const key = model.user_id || "__unattributed__";
    let row = rows.get(key);
    if (!row) {
      row = {
        key,
        userId: model.user_id,
        name: model.user_name || model.user_id,
        models: [],
        modelUsage: [],
        modelTokens: new Map(),
        runs: model.user_id ? runsByUser.get(model.user_id) ?? null : null,
        tokens: 0,
        cost: 0,
        unattributed: model.user_id === "",
      };
      rows.set(key, row);
    }
    const name = model.model || model.provider || "—";
    if (!row.models.includes(name)) row.models.push(name);
    const tokens = modelTotalTokens(model);
    row.tokens += tokens;
    row.cost += modelCost(model);
    const modelKey = `${model.provider}\u0000${model.model}`;
    const entry = row.modelTokens.get(modelKey);
    if (entry) entry.tokens += tokens;
    else {
      row.modelTokens.set(modelKey, {
        key: modelKey,
        provider: model.provider,
        model: model.model,
        tokens,
        share: 0,
      });
    }
  }
  return [...rows.values()]
    .map(({ modelTokens, ...row }) => {
      const usage = [...modelTokens.values()]
        .map((entry) => ({ ...entry, share: row.tokens > 0 ? entry.tokens / row.tokens : 0 }))
        .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
      return { ...row, modelUsage: usage };
    })
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
}

export interface ProjectSummary {
  total: number;
  active: number;
  completed: number;
  atRisk: number;
  overdue: number;
  blocked: number;
}

/** The project progress summary strip. */
export function projectSummary(rows: readonly CompanyUsageProjectRow[]): ProjectSummary {
  let active = 0;
  let completed = 0;
  let atRisk = 0;
  let overdue = 0;
  let blocked = 0;
  for (const row of rows) {
    if (row.status === "completed") completed += 1;
    else if (row.status !== "cancelled") active += 1;
    if (row.risk !== "none") atRisk += 1;
    if (row.risk === "overdue") overdue += 1;
    if (row.risk === "blocked_or_failed") blocked += 1;
  }
  return { total: rows.length, active, completed, atRisk, overdue, blocked };
}

/** Project progress as a whole percent, or null when there are no tasks. */
export function projectProgress(row: Pick<CompanyUsageProjectRow, "issues_total" | "issues_done">): number | null {
  if (row.issues_total <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((row.issues_done / row.issues_total) * 100)));
}

function parseDateOnly(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(time) ? time : null;
}

/** Whole days from `today` to `dueDate` (negative when overdue), or null. */
export function daysUntil(dueDate: string | null, today: string): number | null {
  if (!dueDate) return null;
  const due = parseDateOnly(dueDate);
  const base = parseDateOnly(today);
  if (due === null || base === null) return null;
  return Math.round((due - base) / 86_400_000);
}

/** A short M-D date for a YYYY-MM-DD string. */
export function shortDate(value: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[1]}-${match[2]}` : value;
}

/** The four token kinds summed over a model list. */
export interface TokenComposition {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

/** Sums input, output and both cache directions over provider/model rows. */
export function tokenComposition(models: readonly CompanyUsageModel[]): TokenComposition {
  const sum: TokenComposition = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  for (const model of models) {
    sum.input += model.input_tokens;
    sum.output += model.output_tokens;
    sum.cacheRead += model.cache_read_tokens;
    sum.cacheWrite += model.cache_write_tokens;
    sum.total += modelTotalTokens(model);
  }
  return sum;
}

/** Non-cached tokens: input + output (excludes both cache directions). */
export function nonCacheTokens(composition: TokenComposition): number {
  return composition.input + composition.output;
}

/** cache_read ÷ all four token kinds (0..1); null when the total is zero. */
export function cacheHitRatePercent(composition: TokenComposition): number | null {
  if (composition.total <= 0) return null;
  return composition.cacheRead / composition.total;
}

/**
 * Estimated cost per million non-cached tokens (USD). The denominator is
 * input + output so the figure is not diluted by cache reads (94.7% of the
 * instance's tokens). Null when either side is missing or the token count is
 * zero.
 */
export function costPerMillionNonCache(cost: number | null, composition: TokenComposition | null): number | null {
  if (cost === null || composition === null) return null;
  const tokens = nonCacheTokens(composition);
  if (tokens <= 0) return null;
  return (cost / tokens) * 1_000_000;
}

/** One-decimal percent: 0.947 → "94.7%". */
export function formatPercent1(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

/** USD with thousands separators: ≥$100 whole dollars, below that two decimals. */
export function formatUsdGrouped(n: number): string {
  if (n >= 100) return `$${Math.round(n).toLocaleString("en-US")}`;
  return `$${n.toFixed(2)}`;
}

/** One provider/model-family line of the model detail table. */
export interface ModelDetailRow {
  key: string;
  provider: string;
  model: string;
  routes: string[];
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  share: number;
  cost: number;
}

/** Per-model-family rows with the four token kinds, share and cost, largest first. */
export function modelDetailRows(models: readonly CompanyUsageModel[]): ModelDetailRow[] {
  return aggregateModelFamilies(models).map((row) => ({
    key: row.key,
    provider: row.provider,
    model: row.model,
    routes: row.routes,
    input: row.input,
    output: row.output,
    cacheRead: row.cacheRead,
    cacheWrite: row.cacheWrite,
    tokens: row.tokens,
    share: row.share,
    cost: row.cost,
  }));
}

/** One member's row in the member detail table. */
export interface MemberDetailRow {
  /** Accountable member id; "" when the usage had no accountable person. */
  userId: string;
  name: string;
  stat: CompanyWorkspaceMemberStat | null;
  code: CompanyWorkspaceMemberCode | null;
  models: string[];
  tokens: number;
  cost: number;
}

/**
 * One workspace's member detail: every person who shows up in the member
 * stats, code or model usage, with their task, code and usage figures folded
 * into one row. Rows without a person go last.
 */
export function memberDetailRows(
  workspace: Pick<CompanyUsageWorkspace, "member_stats" | "member_code" | "member_models">,
): MemberDetailRow[] {
  const stats = workspace.member_stats ?? [];
  const code = workspace.member_code ?? [];
  const models = workspace.member_models ?? [];
  const rows = new Map<string, MemberDetailRow & { userName: string }>();
  const ensure = (userId: string): MemberDetailRow & { userName: string } => {
    let row = rows.get(userId);
    if (!row) {
      row = {
        userId,
        name: "",
        userName: "",
        stat: null,
        code: null,
        models: [],
        tokens: 0,
        cost: 0,
      };
      rows.set(userId, row);
    }
    return row;
  };
  for (const stat of stats) {
    const row = ensure(stat.user_id);
    row.stat = stat;
    row.userName = row.userName || stat.user_name;
  }
  for (const entry of code) {
    const row = ensure(entry.user_id);
    row.code = entry;
  }
  for (const model of models) {
    const row = ensure(model.user_id);
    row.userName = row.userName || model.user_name;
    row.tokens += modelTotalTokens(model);
    row.cost += modelCost(model);
    const name = model.model || model.provider || "—";
    if (!row.models.includes(name)) row.models.push(name);
  }
  const list = [...rows.values()].map((row) => ({ ...row, name: row.userName }));
  list.sort((a, b) => {
    if (a.userId === "" && b.userId !== "") return 1;
    if (b.userId === "" && a.userId !== "") return -1;
    return (
      (b.stat?.issues_created ?? -1) - (a.stat?.issues_created ?? -1) ||
      b.tokens - a.tokens ||
      a.name.localeCompare(b.name)
    );
  });
  return list;
}

/** 万制紧凑行数：9,999 / 1万 / 29.6万 / 1.2亿。负值保留负号。 */
export function formatLineCount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs < 10_000) return value.toLocaleString("en-US");
  if (abs < 100_000_000) return `${trimLineDecimal(value / 10_000)}万`;
  return `${trimLineDecimal(value / 100_000_000)}亿`;
}

function trimLineDecimal(value: number): string {
  const fixed = value.toFixed(1).replace(/\.0$/, "");
  const [whole, fraction] = fixed.split(".");
  const grouped = Number(whole).toLocaleString("en-US");
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

export type CodeRowState = "unreadable" | "zero" | "unclassified" | "classified";

/** 代码量明细排序：按工作区提交数降序，空值视为 -1，同值按名称。 */
export function sortCodeWorkspaceRows<
  T extends Pick<CompanyUsageWorkspace, "name" | "code">,
>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      (b.code.commits ?? -1) - (a.code.commits ?? -1) || a.name.localeCompare(b.name),
  );
}

/** 行状态：提交数为空 = 读取失败；0 = 零提交已缓存；>0 时按归属是否为空区分。 */
export function codeRowState(
  row: Pick<CompanyUsageWorkspace, "code" | "origin">,
): CodeRowState {
  const commits = row.code.commits;
  if (commits === null) return "unreadable";
  if (commits <= 0) return "zero";
  if (row.origin === null || row.origin.total <= 0) return "unclassified";
  return "classified";
}

/** 行数文本：空值返回「—」，有值带符号并用万/亿紧凑制。 */
export function codeLinesText(
  additions: number | null,
  deletions: number | null,
): { additions: string; deletions: string } {
  return {
    additions: additions === null ? "—" : `+${formatLineCount(additions)}`,
    deletions: deletions === null ? "—" : `−${formatLineCount(deletions)}`,
  };
}

/** 行数贡献最大的工作区及占比（按新增行数），用于第四格副行。 */
export function topLineWorkspace(
  rows: readonly Pick<CompanyUsageWorkspace, "name" | "slug" | "code">[],
): { name: string; share: number } | null {
  let total = 0;
  let best: { name: string; value: number } | null = null;
  for (const row of rows) {
    const value = row.code.additions;
    if (value === null || value <= 0) continue;
    total += value;
    if (best === null || value > best.value) {
      best = { name: row.name.trim() || row.slug.trim(), value };
    }
  }
  if (best === null || total <= 0 || best.name === "") return null;
  return { name: best.name, share: Math.round((best.value / total) * 100) };
}

/** 成员是否在周期内有活动（任务 / 运行 / 评论 / Token / 提交任一 > 0）。 */
export function isActiveMemberRow(row: MemberDetailRow): boolean {
  const stat = row.stat;
  const taskActive =
    stat !== null && (stat.issues_created > 0 || stat.issues_done > 0 || stat.issues_completed > 0);
  const interactActive = stat !== null && (stat.runs > 0 || stat.comments > 0);
  return taskActive || interactActive || row.tokens > 0 || (row.code?.commits ?? 0) > 0;
}

/** 成员是否非人工账号：账号类型为 service/test，或成员名册可读但该用户不在名册内。 */
export function isNonHumanMemberRow(row: MemberDetailRow, statsAvailable: boolean): boolean {
  const kind = row.stat ? (row.stat as { kind?: unknown }).kind : undefined;
  if (typeof kind === "string" && (kind === "service" || kind === "test")) return true;
  return statsAvailable && row.userId !== "" && row.stat === null;
}

/** 按默认展示规则把成员明细行分为默认展示与底部聚合两组，保持原排序。 */
export function splitMemberDetailRows(
  rows: readonly MemberDetailRow[],
  statsAvailable: boolean,
): { active: MemberDetailRow[]; folded: MemberDetailRow[] } {
  const active: MemberDetailRow[] = [];
  const folded: MemberDetailRow[] = [];
  for (const row of rows) {
    if (isNonHumanMemberRow(row, statsAvailable) || !isActiveMemberRow(row)) folded.push(row);
    else active.push(row);
  }
  return { active, folded };
}

/** One day of a workspace's token usage on the report's date axis. */
export interface UsageDayPoint {
  date: string;
  tokens: number;
}

/** Folds per-day provider/model rows onto the report dates; null when unread. */
export function usageDailyRows(
  rows: readonly CompanyUsageDay[] | null | undefined,
  dates: readonly string[],
): UsageDayPoint[] | null {
  if (rows === null || rows === undefined) return null;
  const byDate = new Map<string, number>();
  for (const row of rows) {
    byDate.set(row.date, (byDate.get(row.date) ?? 0) + modelTotalTokens(row));
  }
  return dates.map((date) => ({ date, tokens: byDate.get(date) ?? 0 }));
}

/** One agent's or project's folded usage for the consumption table. */
export interface UsageOwnerRow {
  key: string;
  name: string;
  models: string[];
  tokens: number;
  cost: number;
}

function foldUsageByOwner<T extends CompanyUsageModel>(
  rows: readonly T[] | null | undefined,
  owner: (row: T) => { key: string; name: string },
): UsageOwnerRow[] {
  if (!rows) return [];
  const byKey = new Map<string, UsageOwnerRow>();
  for (const row of rows) {
    const { key, name } = owner(row);
    let entry = byKey.get(key);
    if (!entry) {
      entry = { key, name, models: [], tokens: 0, cost: 0 };
      byKey.set(key, entry);
    } else if (!entry.name && name) {
      entry.name = name;
    }
    entry.tokens += modelTotalTokens(row);
    entry.cost += modelCost(row);
    const label = row.model || row.provider || "—";
    if (!entry.models.includes(label)) entry.models.push(label);
  }
  return [...byKey.values()].sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
}

/** Consumption rows per agent; `unnamed` labels an agent that no longer exists. */
export function agentUsageRows(
  rows: readonly CompanyUsageAgentUsage[] | null | undefined,
  unnamed: string,
): UsageOwnerRow[] {
  return foldUsageByOwner(rows, (row) => ({
    key: row.agent_id || "",
    name: row.agent_name || unnamed,
  }));
}

/** Consumption rows per project; usage outside any project folds under "". */
export function projectUsageRows(
  rows: readonly CompanyUsageProjectUsage[] | null | undefined,
  noProject: string,
): UsageOwnerRow[] {
  return foldUsageByOwner(rows, (row) =>
    row.project_id
      ? { key: row.project_id, name: row.project_title || row.project_id }
      : { key: "", name: noProject },
  );
}
