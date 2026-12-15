import type { AgentTask } from "@multica/core/types";

/**
 * Per-task time consumption, derived from the same `/api/issues/:id/task-runs`
 * rows MULT-3 already uses for token drill-down. No new collection chain:
 * `started_at` / `completed_at` are persisted on every task.
 *
 * The duration rule mirrors the server's dashboard rollups
 * (`ListDashboardAgentRunTime` / `ListDashboardRunTimeDaily` in
 * server/pkg/db/queries/task_usage.sql): only terminal runs (completed,
 * failed, cancelled) with BOTH timestamps contribute, and the duration is
 * `completed_at - started_at` truncated to whole seconds. A run that never
 * started or never finished has no finite duration and is counted as
 * unreported/in-flight instead of being silently turned into zero.
 */

const TERMINAL_STATUSES = new Set<AgentTask["status"]>(["completed", "failed", "cancelled"]);

export interface RunTimeRow {
  taskId: string;
  agentId: string;
  squadId: string | null;
  status: AgentTask["status"];
  /** Whole seconds; null when the run has no finite duration. */
  seconds: number | null;
  completedAt: string | null;
  /** Terminal run with both timestamps — the only kind that has a duration. */
  reported: boolean;
  /** Non-terminal run — no finite duration yet, but not a missing report. */
  inFlight: boolean;
}

/** Whole-second duration with the same truncation as the backend's
 * `EXTRACT(EPOCH FROM (completed_at - started_at))::bigint`. Negative spans
 * from clock skew are clamped to zero rather than reported as negative time. */
export function durationSeconds(task: AgentTask): number | null {
  if (!task.started_at || !task.completed_at) return null;
  const start = Date.parse(task.started_at);
  const end = Date.parse(task.completed_at);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.floor((end - start) / 1000));
}

export function runTime(task: AgentTask): RunTimeRow {
  const inFlight = !TERMINAL_STATUSES.has(task.status);
  const seconds = inFlight ? null : durationSeconds(task);
  const completedAt = task.completed_at ?? null;
  return {
    taskId: task.id,
    agentId: task.agent_id,
    squadId: task.squad_id || null,
    status: task.status,
    seconds,
    completedAt,
    reported: seconds !== null,
    inFlight,
  };
}

export interface RunTimeSummary {
  /** Sum of the durations of reported runs only. */
  totalSeconds: number;
  reportedRuns: number;
  /** Terminal runs missing a timestamp — numbers were not reported. */
  unreportedRuns: number;
  /** Non-terminal runs — no duration yet, not a missing report. */
  inFlightRuns: number;
  totalRuns: number;
}

export function summarizeRunTimes(runs: readonly RunTimeRow[]): RunTimeSummary {
  let totalSeconds = 0;
  let reportedRuns = 0;
  let unreportedRuns = 0;
  let inFlightRuns = 0;
  for (const run of runs) {
    if (run.inFlight) {
      inFlightRuns += 1;
    } else if (run.seconds === null) {
      unreportedRuns += 1;
    } else {
      totalSeconds += run.seconds;
      reportedRuns += 1;
    }
  }
  return { totalSeconds, reportedRuns, unreportedRuns, inFlightRuns, totalRuns: runs.length };
}

export interface RoleTimeRow {
  agentId: string;
  seconds: number;
  reportedRuns: number;
  unreportedRuns: number;
  inFlightRuns: number;
  squadIds: string[];
}

/** Groups runs by the agent that executed them — the same "role in task"
 * unit MULT-3 uses for token drill-down. */
export function foldRunTimesByRole(runs: readonly RunTimeRow[]): RoleTimeRow[] {
  const byAgent = new Map<string, RoleTimeRow>();
  const squads = new Map<string, Set<string>>();
  for (const run of runs) {
    const row = byAgent.get(run.agentId) ?? {
      agentId: run.agentId,
      seconds: 0,
      reportedRuns: 0,
      unreportedRuns: 0,
      inFlightRuns: 0,
      squadIds: [],
    };
    if (run.inFlight) row.inFlightRuns += 1;
    else if (run.seconds === null) row.unreportedRuns += 1;
    else {
      row.seconds += run.seconds;
      row.reportedRuns += 1;
    }
    byAgent.set(run.agentId, row);
    if (run.squadId) {
      const set = squads.get(run.agentId) ?? new Set<string>();
      set.add(run.squadId);
      squads.set(run.agentId, set);
    }
  }
  for (const [agentId, set] of squads) {
    const row = byAgent.get(agentId);
    if (row) row.squadIds = [...set].sort();
  }
  return [...byAgent.values()].sort((a, b) => b.seconds - a.seconds);
}

export interface DailyTimePoint {
  date: string;
  seconds: number;
  runs: number;
}

/** Buckets reported runs by the calendar day of `completed_at`, sliced in the
 * viewer's timezone so it lines up with the token trend on the same board. */
export function dailyRunTimeTrend(
  runs: readonly RunTimeRow[],
  timeZone = "UTC",
): DailyTimePoint[] {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const byDate = new Map<string, DailyTimePoint>();
  for (const run of runs) {
    if (run.seconds === null || !run.completedAt) continue;
    const date = formatter.format(new Date(run.completedAt));
    const point = byDate.get(date) ?? { date, seconds: 0, runs: 0 };
    point.seconds += run.seconds;
    point.runs += 1;
    byDate.set(date, point);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Average response time. Sub-10s values keep one decimal so a half-second
 * mean does not round away to `0s`. */
export function formatLatency(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  return formatDuration(Math.round(seconds));
}

/** Language-neutral compact notation (the token board uses the same idea
 * with k/M/B). `null` is rendered by the caller as "未上报". */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
