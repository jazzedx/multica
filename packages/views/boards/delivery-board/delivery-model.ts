import type { DeliveryRow, Issue, ProjectProgress } from "@multica/core/types";

export type DeliveryCtx = { today: string };
export type RiskReason = "started_without_task" | "overdue" | "blocked_or_failed";
export type DeliveryTone = "todo" | "done" | "risk" | "prog" | "cancelled";
export type DeliveryFocus = "rows" | "mine" | "blocked" | "overdue";
export type DeliveryKpis = Record<DeliveryFocus, number> & { incomplete: boolean };

export function toneOf({ project, health }: DeliveryRow): DeliveryTone {
  if (project.status === "cancelled") return "cancelled";
  if (project.status === "completed" || (project.progress?.percent ?? 0) >= 100) return "done";
  if (!project.progress?.scope) return "todo";
  return health.failed_issues || health.blocked_issues ? "risk" : "prog";
}

export function dayDifference(day: string, reference: string) {
  return (Date.parse(day) - Date.parse(reference)) / 86_400_000;
}

export function nearDeadline(row: DeliveryRow, ctx: DeliveryCtx) {
  const tone = toneOf(row);
  if (!row.project.due_date || tone === "done" || tone === "cancelled") return null;
  const days = dayDifference(row.project.due_date, ctx.today);
  return days === 0 ? "today" : days === 1 ? "tomorrow" : null;
}

export function ruleRisk(row: DeliveryRow, ctx: DeliveryCtx): RiskReason[] {
  const { project } = row;
  const tone = toneOf(row);
  if (tone === "done" || tone === "cancelled") return [];
  const reasons: RiskReason[] = [];
  if (project.start_date && project.start_date <= ctx.today && !project.progress?.scope) {
    reasons.push("started_without_task");
  }
  if (project.due_date && project.due_date < ctx.today && project.progress?.scope) {
    reasons.push("overdue");
  }
  if (tone === "risk") reasons.push("blocked_or_failed");
  return reasons;
}

function flags(row: DeliveryRow, ctx: DeliveryCtx) {
  const tone = toneOf(row);
  const open = tone !== "done" && tone !== "cancelled";
  const risks = ruleRisk(row, ctx);
  const mine = open && (row.health.awaiting_me ?? 0) > 0;
  const blocked = open && row.health.blocked_issues > 0;
  const overdue = risks.includes("overdue");
  const priority = overdue
    ? 0
    : blocked
      ? 1
      : tone === "risk"
        ? 2
        : mine
          ? 3
          : risks.length
            ? 4
            : open
              ? 5
              : 6;
  return { rows: true, mine, blocked, overdue, priority };
}

export function computeKpis(rows: DeliveryRow[], ctx: DeliveryCtx): DeliveryKpis {
  const counts = { rows: rows.length, blocked: 0, overdue: 0, mine: 0, incomplete: false };
  for (const row of rows) {
    const state = flags(row, ctx);
    if (state.blocked) counts.blocked++;
    if (state.overdue) counts.overdue++;
    if (state.mine) counts.mine++;
    if (row.health.unavailable || row.health.awaiting_me == null) counts.incomplete = true;
  }
  return counts;
}

export function focusRows(rows: DeliveryRow[], ctx: DeliveryCtx, focus: DeliveryFocus) {
  return rows
    .map((row) => ({ row, state: flags(row, ctx) }))
    .filter(({ state }) => state[focus])
    .sort(
      (a, b) =>
        a.state.priority - b.state.priority ||
        (a.row.project.due_date ?? "~").localeCompare(b.row.project.due_date ?? "~"),
    )
    .map(({ row }) => row);
}

// An update can move an issue across an offset boundary between requests.
// Keep the server order and show one copy of each issue until the next refresh.
export function loadedIssues(pages: readonly { issues: Issue[] }[]) {
  const unique = new Map<string, Issue>();
  for (const { issues } of pages) {
    for (const issue of issues) if (!unique.has(issue.id)) unique.set(issue.id, issue);
  }
  return [...unique.values()];
}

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
    if (
      search &&
      ![
        row.project.title,
        row.delivery?.delivery_artifact,
        row.delivery?.delivery_target,
        row.health.next?.title,
      ].some((value) => value?.toLowerCase().includes(search))
    )
      return false;
    return true;
  });
}

/** The five group values, in the prototype's order, as stored in the DB. */
export const DELIVERY_CATEGORY_IDS = ["", "pipeline", "product", "delivery", "toolkit"] as const;
