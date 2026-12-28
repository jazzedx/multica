import { z } from "zod";
import { api } from "../api";
import { parseWithFallback } from "../api/schema";
import type { DashboardWorkload, DashboardWorkloadCodeStatus } from "../types";

// GET /api/dashboard/workload?code=only: the repository half of the workload
// report. The board has the roster already and merges these rows into it.

const count = z.number().int().nonnegative().catch(0).default(0);

const WorkloadCodeRowSchema = z.object({
  user_id: z.string().default(""),
  commits: count,
  code_merges: count,
  code_additions: count,
  code_deletions: count,
  code_repos: count,
});

const WorkloadCodeResponseSchema = z.object({
  from: z.string().default(""),
  to: z.string().default(""),
  // An unknown status must not present its figures as complete.
  code_status: z.enum(["ok", "partial", "unavailable", "none"]).catch("unavailable"),
  code_repos_connected: count,
  code_repos_read: count,
  code_refreshed_at: z.string().nullable().catch(null),
  code: z.array(WorkloadCodeRowSchema).optional().catch(undefined),
  // A server without code=only ignores the parameter and sends the full
  // report, which has the same five figures on each roster row.
  people: z.array(WorkloadCodeRowSchema).optional().catch(undefined),
});

export type DashboardWorkloadCodeRow = z.infer<typeof WorkloadCodeRowSchema>;

export interface DashboardWorkloadCode {
  from: string;
  to: string;
  code_status: DashboardWorkloadCodeStatus;
  code_repos_connected: number;
  code_repos_read: number;
  code_refreshed_at: string | null;
  rows: DashboardWorkloadCodeRow[];
}

/** Reads either answer shape; null when the response carries no code block. */
export function parseWorkloadCode(data: unknown): DashboardWorkloadCode | null {
  const parsed = parseWithFallback<z.infer<typeof WorkloadCodeResponseSchema> | null>(
    data,
    WorkloadCodeResponseSchema,
    null,
    { endpoint: "GET /api/dashboard/workload?code=only" },
  );
  const rows = parsed?.code ?? parsed?.people;
  if (!parsed || !rows) return null;
  const { from, to, code_status, code_repos_connected, code_repos_read, code_refreshed_at } = parsed;
  return { from, to, code_status, code_repos_connected, code_repos_read, code_refreshed_at, rows };
}

export async function getDashboardWorkloadCode(params: {
  from: string;
  to: string;
  tz?: string;
  project_id?: string;
}): Promise<DashboardWorkloadCode | null> {
  const search = new URLSearchParams({ from: params.from, to: params.to, code: "only" });
  if (params.tz) search.set("tz", params.tz);
  if (params.project_id) search.set("project_id", params.project_id);
  return parseWorkloadCode(await api.request(`/api/dashboard/workload?${search}`));
}

/**
 * Puts the code figures on the report's roster by user id and recomputes the
 * totals from the rows that matched, so the summary always equals the table.
 * The roster lists every member, so one who has code but no task gets figures
 * here too. The window and everything else stay the report's own.
 */
export function mergeWorkloadCode(report: DashboardWorkload, code: DashboardWorkloadCode): DashboardWorkload {
  const byUser = new Map(code.rows.map((row) => [row.user_id, row]));
  const volume = { commits: 0, code_merges: 0, code_additions: 0, code_deletions: 0 };
  const people = report.people.map((person) => {
    const row = byUser.get(person.user_id);
    volume.commits += row?.commits ?? 0;
    volume.code_merges += row?.code_merges ?? 0;
    volume.code_additions += row?.code_additions ?? 0;
    volume.code_deletions += row?.code_deletions ?? 0;
    return {
      ...person,
      commits: row?.commits ?? 0,
      code_merges: row?.code_merges ?? 0,
      code_additions: row?.code_additions ?? 0,
      code_deletions: row?.code_deletions ?? 0,
      code_repos: row?.code_repos ?? 0,
    };
  });
  return {
    ...report,
    people,
    totals: report.totals && { ...report.totals, ...volume },
    code_status: code.code_status,
    code_repos_connected: code.code_repos_connected,
    code_repos_read: code.code_repos_read,
    code_refreshed_at: code.code_refreshed_at,
  };
}
