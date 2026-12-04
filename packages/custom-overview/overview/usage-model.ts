import type {
  AgentTask,
  DashboardUsageByAgent,
  DashboardUsageDaily,
  IssueUsageSummary,
  TaskUsage,
} from "@multica/core/types";
import type { Project } from "@multica/core/types";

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

export interface AgentUsageRow extends TokenBreakdown {
  agentId: string;
  bucketTaskCount: number;
}

/** Folds per-(agent, provider, model) rows into one row per agent. */
export function foldUsageByAgent(rows: readonly DashboardUsageByAgent[]): AgentUsageRow[] {
  const byAgent = new Map<string, AgentUsageRow>();
  for (const row of rows) {
    const entry = byAgent.get(row.agent_id) ?? {
      agentId: row.agent_id,
      ...emptyBreakdown(),
      bucketTaskCount: 0,
    };
    addTokens(entry, row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_write_tokens);
    entry.bucketTaskCount += row.task_count;
    byAgent.set(row.agent_id, entry);
  }
  return [...byAgent.values()].sort((a, b) => b.tokens - a.tokens);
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

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs < 1_000) return String(value);
  if (abs < 1_000_000) return `${trimDecimal(value / 1_000)}k`;
  if (abs < 1_000_000_000) return `${trimDecimal(value / 1_000_000)}M`;
  return `${trimDecimal(value / 1_000_000_000)}B`;
}

function trimDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

/** Projects that actually have usage rows, sorted by total tokens desc. */
export interface ProjectUsageRow extends TokenBreakdown {
  project: Project | null;
  projectId: string;
  bucketTaskCount: number;
}

export function buildProjectUsage(
  projects: readonly Project[],
  usageByProject: ReadonlyMap<string, TokenBreakdown>,
): ProjectUsageRow[] {
  const rows = projects.map((project) => {
    const totals = usageByProject.get(project.id) ?? emptyBreakdown();
    return {
      project,
      projectId: project.id,
      ...totals,
      bucketTaskCount: 0,
    };
  });
  return rows.sort((a, b) => b.tokens - a.tokens);
}
