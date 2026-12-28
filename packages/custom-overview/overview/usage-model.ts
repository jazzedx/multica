import type {
  AgentTask,
  DashboardAgentRunTime,
  DashboardUsageByAgent,
  DashboardUsageDaily,
  IssueUsageSummary,
  TaskUsage,
} from "@multica/core/types";
import type { Project } from "@multica/core/types";
import { estimateCost, isModelPriced } from "@multica/views/runtimes/utils";

/**
 * Token statistics for the overview usage board.
 *
 * All numbers come from two authoritative sources and are never invented:
 *
 * - `task_usage_hourly` rows surfaced by the workspace dashboard endpoints
 *   (workspace/project trend and per-agent split);
 * - `task_usage` rows surfaced by `GET /api/issues/:id/usage` and by the
 *   execution-history `usage` field on each run (task and role drill-down).
 *
 * A run with `usage === undefined` means "no number was reported" — it must
 * not be turned into a zero. `sumRunUsage` therefore leaves such runs out of
 * the totals and counts them separately as unreported.
 */

export interface TokenBreakdown {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** input + output + cache read + cache write, matching the dashboard. */
  tokens: number;
}

export function emptyBreakdown(): TokenBreakdown {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
}

function addTokens(
  acc: TokenBreakdown,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
): TokenBreakdown {
  acc.input += input;
  acc.output += output;
  acc.cacheRead += cacheRead;
  acc.cacheWrite += cacheWrite;
  acc.tokens += input + output + cacheRead + cacheWrite;
  return acc;
}

export function sumDailyUsage(rows: readonly DashboardUsageDaily[]): TokenBreakdown {
  return rows.reduce(
    (acc, row) => addTokens(acc, row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_write_tokens),
    emptyBreakdown(),
  );
}

export interface DailyPoint extends TokenBreakdown {
  date: string;
  /** Sum of the server's per-row task_count. A task spanning multiple hourly
   * buckets is counted once per bucket, so this is a volume hint, not a
   * distinct-run count. Exact counts live on the issue/task drill-down. */
  bucketTaskCount: number;
}

/** Folds per-(date, provider, model) rows into one point per calendar day. */
export function dailyTrend(rows: readonly DashboardUsageDaily[]): DailyPoint[] {
  const byDate = new Map<string, DailyPoint>();
  for (const row of rows) {
    const point = byDate.get(row.date) ?? { date: row.date, ...emptyBreakdown(), bucketTaskCount: 0 };
    addTokens(point, row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_write_tokens);
    point.bucketTaskCount += row.task_count;
    byDate.set(row.date, point);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export type CostCoverage = "reported" | "estimated" | "partial" | "unknown";

export interface UsageFacts extends TokenBreakdown {
  models: string[];
  providers: string[];
  bucketTaskCount: number;
  /** Provider-reported cost plus a rate-table estimate for unpriced tokens. */
  costUsd: number;
  costCoverage: CostCoverage;
}

export function emptyFacts(): UsageFacts {
  return { ...emptyBreakdown(), models: [], providers: [], bucketTaskCount: 0, costUsd: 0, costCoverage: "unknown" };
}

type PricedUsageRow = {
  provider?: string;
  model?: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd_ticks?: number;
  uncosted_input_tokens?: number;
  uncosted_output_tokens?: number;
  uncosted_cache_read_tokens?: number;
  uncosted_cache_write_tokens?: number;
  task_count?: number;
};

/** Folds per-(provider, model) rows into one set of totals, models, and cost. */
export function summarizeUsageRows(rows: readonly PricedUsageRow[]): UsageFacts {
  const facts = emptyFacts();
  const models = new Set<string>();
  const providers = new Set<string>();
  let reported = false;
  let estimated = false;
  let missing = false;
  for (const row of rows) {
    addTokens(facts, row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_write_tokens);
    facts.bucketTaskCount += row.task_count ?? 0;
    const tokens = row.input_tokens + row.output_tokens + row.cache_read_tokens + row.cache_write_tokens;
    // Individual runs carry an optional price, including an explicit zero.
    // Rollups split out the unpriced tokens and may contain both kinds.
    const unpriced = row.uncosted_input_tokens === undefined
      ? (row.cost_usd_ticks === undefined ? tokens : 0)
      : row.uncosted_input_tokens + (row.uncosted_output_tokens ?? 0) +
        (row.uncosted_cache_read_tokens ?? 0) + (row.uncosted_cache_write_tokens ?? 0);
    if ((row.cost_usd_ticks ?? 0) > 0 || (row.cost_usd_ticks !== undefined && tokens > unpriced)) {
      reported = true;
    }
    const model = row.model ?? "";
    if (unpriced > 0) {
      if (isModelPriced(model, row.provider)) estimated = true;
      else missing = true;
    }
    // For a zero-priced individual run estimateCost's legacy fallback would
    // otherwise re-price the full token count at today's catalog rates.
    if (unpriced > 0 || row.cost_usd_ticks) facts.costUsd += estimateCost({ ...row, model });
    if (row.model) models.add(row.model);
    if (row.provider) providers.add(row.provider);
  }
  if (reported || estimated) {
    facts.costCoverage = missing ? "partial" : estimated ? "estimated" : "reported";
  }
  facts.models = [...models].sort();
  facts.providers = [...providers].sort();
  return facts;
}

/**
 * Agent id the server uses for the bucket of agents it will not name to this
 * viewer (private agents, hidden system carriers). Mirrors
 * `restrictedAgentsRowID` in server/internal/handler/dashboard.go; the two
 * strings must stay in sync.
 */
export const RESTRICTED_AGENTS_ROW_ID = "__restricted_agents__";

export interface AgentLabels {
  /** The server's bucket of agents it will not name. */
  other: string;
  /** An id that matches no listed agent: deleted, or not visible to the viewer. */
  unavailable: string;
}

/** Display name for an agent id; never the raw id. */
export function agentLabel(
  id: string,
  names: ReadonlyMap<string, string>,
  labels: AgentLabels,
): string {
  const name = names.get(id);
  if (name) return name;
  return id === RESTRICTED_AGENTS_ROW_ID ? labels.other : labels.unavailable;
}

export interface AgentUsageRow extends UsageFacts {
  agentId: string;
}

/** Folds per-(agent, provider, model) rows into one row per agent. */
export function foldUsageByAgent(rows: readonly DashboardUsageByAgent[]): AgentUsageRow[] {
  const byAgent = new Map<string, DashboardUsageByAgent[]>();
  for (const row of rows) {
    const list = byAgent.get(row.agent_id) ?? [];
    list.push(row);
    byAgent.set(row.agent_id, list);
  }
  return [...byAgent.entries()]
    .map(([agentId, agentRows]) => ({ agentId, ...summarizeUsageRows(agentRows) }))
    .sort((a, b) => b.tokens - a.tokens);
}

/** Totals from GET /api/issues/:id/usage — the un-rolled-up task_usage table. */
export function sumIssueUsage(summary: IssueUsageSummary | null | undefined): TokenBreakdown {
  if (!summary) return emptyBreakdown();
  return addTokens(
    emptyBreakdown(),
    summary.total_input_tokens,
    summary.total_output_tokens,
    summary.total_cache_read_tokens,
    summary.total_cache_write_tokens,
  );
}

export interface RunUsageRow extends TokenBreakdown {
  taskId: string;
  agentId: string;
  squadId: string | null;
  models: number;
  /** undefined means the backend did not hydrate usage for this run. */
  reported: boolean;
}

/**
 * One execution-history run. A run with no usage rows is kept so the UI can
 * say "未上报" instead of silently displaying a zero.
 */
export function runUsage(task: AgentTask): RunUsageRow {
  const row: RunUsageRow = {
    taskId: task.id,
    agentId: task.agent_id,
    squadId: task.squad_id || null,
    models: 0,
    reported: Array.isArray(task.usage),
    ...emptyBreakdown(),
  };
  for (const usage of task.usage ?? []) addRunUsage(row, usage);
  return row;
}

function addRunUsage(row: RunUsageRow, usage: TaskUsage): void {
  addTokens(
    row,
    usage.input_tokens ?? 0,
    usage.output_tokens ?? 0,
    usage.cache_read_tokens ?? 0,
    usage.cache_write_tokens ?? 0,
  );
  row.models += 1;
}

export interface RoleUsageRow extends TokenBreakdown {
  /** The agent that actually executed the runs — the system's real "role". */
  agentId: string;
  runCount: number;
  reportedRunCount: number;
  squadIds: string[];
  models: string[];
}

/**
 * Groups a task's runs by the agent that executed them. This is the "role in
 * task" dimension: the product has no separate role entity — an agent (or a
 * squad member acting as an agent) is the unit that consumes tokens.
 */
export function foldRunsByRole(runs: readonly RunUsageRow[]): RoleUsageRow[] {
  const byAgent = new Map<string, RoleUsageRow>();
  const squads = new Map<string, Set<string>>();
  for (const run of runs) {
    const entry = byAgent.get(run.agentId) ?? {
      agentId: run.agentId,
      ...emptyBreakdown(),
      runCount: 0,
      reportedRunCount: 0,
      squadIds: [],
      models: [],
    };
    addTokens(entry, run.input, run.output, run.cacheRead, run.cacheWrite);
    entry.runCount += 1;
    if (run.reported) entry.reportedRunCount += 1;
    byAgent.set(run.agentId, entry);
    if (run.squadId) {
      const set = squads.get(run.agentId) ?? new Set<string>();
      set.add(run.squadId);
      squads.set(run.agentId, set);
    }
  }
  for (const [agentId, set] of squads) {
    const entry = byAgent.get(agentId);
    if (entry) entry.squadIds = [...set].sort();
  }
  // Model names live on the raw usage rows; the caller fills them through
  // withRoleModels so this function stays a pure fold over run totals.
  return [...byAgent.values()].sort((a, b) => b.tokens - a.tokens);
}

/** Attaches the distinct model names for each agent from the raw task rows. */
export function withRoleModels(
  roles: RoleUsageRow[],
  tasks: readonly AgentTask[],
): RoleUsageRow[] {
  const models = new Map<string, Set<string>>();
  for (const task of tasks) {
    const set = models.get(task.agent_id) ?? new Set<string>();
    for (const usage of task.usage ?? []) if (usage.model) set.add(usage.model);
    models.set(task.agent_id, set);
  }
  return roles.map((role) => ({
    ...role,
    models: [...(models.get(role.agentId) ?? [])].sort(),
  }));
}

export { formatTokenCount } from "@multica/views/common/format-token-count";

/** One project's slice of GET /api/dashboard/usage/by-project. */
export interface ProjectUsageInput {
  project_id: string;
  models: readonly PricedUsageRow[];
  total_seconds: number;
  task_count: number;
  failed_count: number;
  cancelled_count: number;
}

/** Key of the row holding usage outside any listed project. */
export const OTHER_PROJECTS_KEY = "";

/**
 * Detail-table rows for the by-project breakdown: one row per listed project
 * (empty ones included) plus one row for everything else — usage outside any
 * project, in projects the viewer may not see, or in projects the list does
 * not return. The rows cover the whole workspace, so their shares are shares
 * of the workspace total.
 */
export function buildProjectDetailRows(
  projects: readonly Pick<Project, "id" | "title">[],
  rows: readonly ProjectUsageInput[],
  otherLabel: string,
): UsageTableRow[] {
  const listed = new Set(projects.map((project) => project.id));
  const byId = new Map<string, ProjectUsageInput[]>();
  for (const row of rows) {
    const key = listed.has(row.project_id) ? row.project_id : OTHER_PROJECTS_KEY;
    byId.set(key, [...(byId.get(key) ?? []), row]);
  }
  const build = (key: string, label: string): UsageTableRow => {
    const parts = byId.get(key) ?? [];
    const facts = summarizeUsageRows(parts.flatMap((part) => part.models));
    const runs = parts.reduce((sum, part) => sum + part.task_count, 0);
    const seconds = parts.reduce((sum, part) => sum + part.total_seconds, 0);
    return {
      key,
      label,
      models: facts.models,
      providers: facts.providers,
      runs,
      failed: parts.reduce((sum, part) => sum + part.failed_count, 0),
      cancelled: parts.reduce((sum, part) => sum + part.cancelled_count, 0),
      input: facts.input,
      output: facts.output,
      cacheRead: facts.cacheRead,
      cacheWrite: facts.cacheWrite,
      tokens: facts.tokens,
      totalSeconds: runs > 0 ? seconds : null,
      avgSeconds: runs > 0 ? seconds / runs : null,
      costUsd: facts.costUsd,
      costCoverage: facts.costCoverage,
    };
  };
  const out = projects.map((project) => build(project.id, project.title));
  const other = build(OTHER_PROJECTS_KEY, otherLabel);
  if (other.tokens > 0 || (other.runs ?? 0) > 0 || other.costUsd > 0) out.push(other);
  return out.sort((a, b) => b.tokens - a.tokens);
}

/** One model's slice of a person's usage, with its share of that person's total. */
export interface ModelUsageShare {
  key: string;
  provider: string;
  model: string;
  tokens: number;
  /** Share of the person's total tokens (0..1). */
  share: number;
}

/** Key of the row holding runs with no accountable person. */
export const UNATTRIBUTED_PERSON_KEY = "__unattributed__";

/** One person's slice of GET /api/dashboard/usage/by-person. */
export interface PersonUsageInput {
  user_id: string;
  user_name: string;
  models: readonly PricedUsageRow[];
  total_seconds: number;
  task_count: number;
  failed_count: number;
  cancelled_count: number;
}

export interface UsageTableRow {
  key: string;
  label: string;
  models: string[];
  providers: string[];
  /** Per-model token distribution; set on the by-person rows only. */
  modelUsage?: ModelUsageShare[];
  /** Distinct finished runs from the run-time rollup; null when it has none. */
  runs: number | null;
  failed: number;
  cancelled: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  /** Sum of the durations of the counted runs; null when none are counted. */
  totalSeconds: number | null;
  /** Per-run average: totalSeconds / runs; null when there are no runs. */
  avgSeconds: number | null;
  costUsd: number;
  costCoverage: CostCoverage;
}

/**
 * Detail-table rows for the by-person breakdown: one row per accountable
 * member, plus the server's unattributed bucket when it has usage. Each row
 * carries the person's own provider/model split with its share of that
 * person's tokens, so the model distribution shows proportions.
 */
export function buildPersonDetailRows(
  people: readonly PersonUsageInput[],
  unattributedLabel: string,
): UsageTableRow[] {
  return people.map((person) => {
    const facts = summarizeUsageRows(person.models);
    const byModel = new Map<string, ModelUsageShare>();
    for (const model of person.models) {
      const provider = model.provider ?? "";
      const name = model.model ?? "";
      const key = `${provider}\u0000${name}`;
      const tokens = model.input_tokens + model.output_tokens + model.cache_read_tokens + model.cache_write_tokens;
      const entry = byModel.get(key);
      if (entry) entry.tokens += tokens;
      else byModel.set(key, { key, provider, model: name, tokens, share: 0 });
    }
    const modelUsage = [...byModel.values()]
      .map((entry) => ({ ...entry, share: facts.tokens > 0 ? entry.tokens / facts.tokens : 0 }))
      .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
    const runs = person.task_count;
    return {
      key: person.user_id || UNATTRIBUTED_PERSON_KEY,
      label: person.user_id ? person.user_name || person.user_id : unattributedLabel,
      models: facts.models,
      providers: facts.providers,
      modelUsage,
      runs,
      failed: person.failed_count,
      cancelled: person.cancelled_count,
      input: facts.input,
      output: facts.output,
      cacheRead: facts.cacheRead,
      cacheWrite: facts.cacheWrite,
      tokens: facts.tokens,
      totalSeconds: runs > 0 ? person.total_seconds : null,
      avgSeconds: runs > 0 ? person.total_seconds / runs : null,
      costUsd: facts.costUsd,
      costCoverage: facts.costCoverage,
    };
  }).sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
}

/**
 * One detail-table row per agent that consumed tokens or finished a run in
 * the window. Run counts come only from the run-time rollup: the hourly
 * usage buckets count a long run once per hour and model, so they are never
 * shown as runs. Agents whose runs all ended before reporting usage still get
 * a row, so their failed and cancelled runs stay visible.
 */
export function buildAgentDetailRows(
  usage: readonly AgentUsageRow[],
  runtime: readonly DashboardAgentRunTime[],
  label: (agentId: string) => string,
): UsageTableRow[] {
  const times = new Map(runtime.map((row) => [row.agent_id, row]));
  const ids = [...usage.map((row) => row.agentId)];
  const facts = new Map(usage.map((row) => [row.agentId, row as UsageFacts]));
  for (const row of runtime) if (!facts.has(row.agent_id)) ids.push(row.agent_id);
  return ids.map((agentId) => {
    const row = facts.get(agentId) ?? emptyFacts();
    const time = times.get(agentId);
    return {
      key: agentId,
      label: label(agentId),
      models: row.models,
      providers: row.providers,
      runs: time ? time.task_count : null,
      failed: time?.failed_count ?? 0,
      cancelled: time?.cancelled_count ?? 0,
      input: row.input,
      output: row.output,
      cacheRead: row.cacheRead,
      cacheWrite: row.cacheWrite,
      tokens: row.tokens,
      totalSeconds: time && time.task_count > 0 ? time.total_seconds : null,
      avgSeconds: time && time.task_count > 0 ? time.total_seconds / time.task_count : null,
      costUsd: row.costUsd,
      costCoverage: row.costCoverage,
    };
  });
}

/** Distinct finished runs per agent from the run-time rollup. */
export function runCountsByAgent(runtime: readonly DashboardAgentRunTime[]): Map<string, number> {
  return new Map(runtime.map((row) => [row.agent_id, row.task_count]));
}

export type UsageTableSortKey =
  | "label"
  | "runs"
  | "failed"
  | "cancelled"
  | "input"
  | "output"
  | "cacheRead"
  | "cacheWrite"
  | "avgSeconds"
  | "costUsd"
  | "tokens";

export type UsagePresence = "all" | "with" | "without";

export function usageTableModels(rows: readonly UsageTableRow[]): string[] {
  return [...new Set(rows.flatMap((row) => row.models))].sort((a, b) => a.localeCompare(b));
}

export function filterUsageTable(
  rows: readonly UsageTableRow[],
  query: { search: string; model: string; usage: UsagePresence },
): UsageTableRow[] {
  const needle = query.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (query.model && !row.models.includes(query.model)) return false;
    // "With usage" means token consumption. Runs that reported no tokens
    // (for example ones that failed before reporting) land in "without".
    const active = row.tokens > 0 || row.costUsd > 0;
    if (query.usage === "with" && !active) return false;
    if (query.usage === "without" && active) return false;
    if (!needle) return true;
    const haystack = [row.label, ...row.models, ...row.providers].join("\n").toLowerCase();
    return haystack.includes(needle);
  });
}

export function sortUsageTable(
  rows: readonly UsageTableRow[],
  key: UsageTableSortKey,
  direction: "asc" | "desc",
): UsageTableRow[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "label") return a.label.localeCompare(b.label) * sign;
    if (key === "costUsd" && a.costCoverage !== b.costCoverage) {
      if (a.costCoverage === "unknown") return 1;
      if (b.costCoverage === "unknown") return -1;
    }
    const left = a[key] ?? -1;
    const right = b[key] ?? -1;
    return (left - right) * sign;
  });
}
