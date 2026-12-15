// The delivery board's decisions, as pure functions: what a row's progress tone
// is, which risk rules it trips, what the five KPI cells count, and who may edit
// it. Kept out of the components so the fixed sample in delivery-model.test.ts
// recomputes the acceptance baseline's numbers exactly.

import type { DeliveryHealth, DeliveryRow, Project, ProjectProgress } from "@multica/core/types";

/** Injected, never read from the clock, so a test can recompute any day's cells. */
export type DeliveryCtx = { today: string };

export type RiskReason = "started_without_task" | "overdue" | "blocked_or_failed";

export type DeliveryTone = "todo" | "done" | "risk" | "prog";

export type DeliveryKpis = {
  rows: number;
  risky: number;
  blocked: number;
  unlinked: number;
  overdue: number;
};

function progressOf(project: Project): ProjectProgress | undefined {
  return project.progress;
}

function scopeOf(project: Project): number {
  return progressOf(project)?.scope ?? 0;
}

function percentOf(project: Project): number {
  return progressOf(project)?.percent ?? 0;
}

function healthOf(health: DeliveryHealth | undefined): DeliveryHealth {
  return health ?? { failed_issues: 0, blocked_issues: 0 };
}

/**
 * Progress tone, matching the prototype's `progressTone`: a project with nothing
 * in scope has no readable progress, a finished project is done even when a task
 * inside it ended in a failed run, and only then does task health colour the bar.
 */
export function toneOf(row: DeliveryRow): DeliveryTone {
  const project = row.project;
  if (scopeOf(project) === 0) return "todo";
  if (percentOf(project) >= 100) return "done";
  const health = healthOf(row.health);
  if (health.failed_issues > 0 || health.blocked_issues > 0) return "risk";
  return "prog";
}

/**
 * The three rules behind 「需关注」. Any hit makes the row risky; the reasons are
 * returned so the row can say why instead of only flagging it.
 *
 * R1: the planned start has arrived and the project still has no task.
 * R2: the planned finish has passed on a project that has work and is not done.
 * R3: a task inside the project is blocked or its last run failed, on a project
 *     whose progress tone is "risk" — a finished project cannot be risky.
 */
export function ruleRisk(row: DeliveryRow, ctx: DeliveryCtx): RiskReason[] {
  const project = row.project;
  const reasons: RiskReason[] = [];
  const scope = scopeOf(project);
  if (project.start_date && project.start_date <= ctx.today && scope === 0) {
    reasons.push("started_without_task");
  }
  if (
    project.due_date &&
    project.due_date < ctx.today &&
    percentOf(project) < 100 &&
    scope > 0
  ) {
    reasons.push("overdue");
  }
  if (toneOf(row) === "risk") reasons.push("blocked_or_failed");
  return reasons;
}

/**
 * The five KPI cells, over whatever rows are currently visible. 「计划已逾期」
 * deliberately does NOT require `scope > 0`, unlike R2 above: that difference is
 * in the prototype and it is the one place a "tidy up the duplicate" refactor
 * would change a number on screen.
 */
export function computeKpis(rows: DeliveryRow[], ctx: DeliveryCtx): DeliveryKpis {
  let risky = 0;
  let blocked = 0;
  let unlinked = 0;
  let overdue = 0;
  for (const row of rows) {
    if (ruleRisk(row, ctx).length > 0) risky += 1;
    if (toneOf(row) === "risk") blocked += 1;
    if ((row.project.issue_count ?? 0) === 0 || scopeOf(row.project) === 0) unlinked += 1;
    if (
      row.project.due_date &&
      row.project.due_date < ctx.today &&
      percentOf(row.project) < 100
    ) {
      overdue += 1;
    }
  }
  return { rows: rows.length, risky, blocked, unlinked, overdue };
}

/**
 * Whether a project's bar breathes: work is in scope, not finished, and at least
 * one task has started. A full bar turns green and rests.
 */
export function isProgressActive(progress: ProjectProgress | undefined): boolean {
  if (!progress) return false;
  return progress.scope > 0 && progress.percent < 100 && progress.started > 0;
}

/** `MM-DD → MM-DD`, or an em dash for a project with no dates at all. */
export function formatPlanRange(start: string | null, due: string | null): string {
  const short = (value: string | null) => {
    if (!value) return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return match ? `${match[2]}-${match[3]}` : value;
  };
  const from = short(start);
  const to = short(due);
  if (from && to) return `${from} → ${to}`;
  if (from) return `${from} → —`;
  if (to) return `— → ${to}`;
  return "—";
}

export type DeliveryViewer = { role: string; userId: string };

/**
 * The same rule the server applies, mirrored so the row can grey out without
 * waiting for a write to be rejected. The server stays authoritative: a write
 * re-runs its own check.
 */
export function canEditRow(row: DeliveryRow, viewer: DeliveryViewer): boolean {
  if (viewer.role === "guest") return false;
  if (viewer.role === "owner" || viewer.role === "admin") return true;
  return row.project.lead_type === "member" && row.project.lead_id === viewer.userId;
}

export type DeliveryFilters = {
  /** "" is 未分组; null shows every group. */
  category: string | null;
  /** Matches the project title, case-insensitively. */
  search: string;
};

export const EMPTY_DELIVERY_FILTERS: DeliveryFilters = { category: null, search: "" };

/** Filters run before the KPI cells, so the cells describe what is on screen. */
export function filterRows(rows: DeliveryRow[], filters: DeliveryFilters): DeliveryRow[] {
  const search = filters.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (filters.category !== null && (row.delivery?.category_id ?? "") !== filters.category) {
      return false;
    }
    if (search && !row.project.title.toLowerCase().includes(search)) return false;
    return true;
  });
}

/** The five group values, in the prototype's order, as stored in the DB. */
export const DELIVERY_CATEGORY_IDS = ["", "pipeline", "product", "delivery", "toolkit"] as const;

/**
 * The drill-down's order: newest activity first, ties broken by identifier so
 * two tasks saved in the same second do not swap places between refreshes. The
 * server already sorts by `updated_at desc`; this keeps the result stable when
 * it cannot tell two rows apart.
 */
export function orderProjectIssues<T extends { identifier: string; updated_at: string }>(
  issues: readonly T[],
): T[] {
  return [...issues].sort((a, b) => {
    if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
    return a.identifier.localeCompare(b.identifier, undefined, { numeric: true });
  });
}

/**
 * How far through its workflow a task sits: the position of the step it is on,
 * over the number of steps. The first step reads as reached-or-past rather than
 * as zero, which is how the prototype draws it. A task on a status the workflow
 * does not name reads 0 rather than borrowing a neighbour's position.
 */
export function workflowStepPercent(
  steps: readonly { status_key: string }[],
  statusKey: string,
): number {
  if (steps.length === 0) return 0;
  const index = steps.findIndex((step) => step.status_key === statusKey);
  if (index < 0) return 0;
  return Math.round(((index + 1) / steps.length) * 100);
}

/**
 * `YYYY-MM-DD` for the caller's own calendar day, the same shape projects store
 * their dates in. The delivery board compares date strings, so this is the only
 * place a clock is read — the rules below it take the result as an argument.
 */
export function localDateOf(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
