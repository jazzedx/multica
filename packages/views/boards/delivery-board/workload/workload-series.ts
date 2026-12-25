import type { WorkloadRow, WorkloadSummary } from "./workload-model";

export type WorkloadMode = "issues_created" | "issues_completed" | "runs" | "tokens";
type Scope = WorkloadRow | WorkloadSummary;
export function measure(top: number | undefined, rest: number | undefined) {
  if (top === undefined || rest === undefined || top < 0 || rest < 0 || top + rest === 0) return null;
  return { top, total: top + rest, fraction: top / (top + rest) };
}
export function ratios(row: Scope) {
  return {
    issues_created: measure(row.issues_done, row.issues_created - row.issues_done),
    runs: row.success === null ? null : measure(row.runs_succeeded, row.runs_failed),
    tokens: measure(row.pricedRecords ?? row.priced_records, row.unpricedRecords ?? row.unpriced_records),
  };
}

// Keep legacy rows with partial data visible, without assigning unknown outcomes.
export function workSegments(row: Scope, mode: WorkloadMode): number[] | null {
  const value = row[mode];
  if (value === undefined) return null;
  let parts: number[];
  switch (mode) {
    case "issues_created":
      parts = [row.issues_done, row.issues_active, value - row.issues_done - row.issues_active];
      break;
    case "issues_completed":
      if (row.issues_carried === undefined) return null;
      parts = [value - row.issues_carried, row.issues_carried];
      break;
    case "runs":
      if (row.runs_succeeded === undefined) return null;
      parts = [row.runs_succeeded, row.runs_failed, value - row.runs_succeeded - row.runs_failed];
      break;
    case "tokens":
      if (row.failed_tokens === undefined) return null;
      parts = [value - row.failed_tokens, row.failed_tokens];
      break;
  }
  return parts.every((n) => n >= 0) ? parts : null;
}
