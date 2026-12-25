import type {
  DeliveryRiskItem,
  DeliveryRiskKind,
  DeliveryRiskProjectCount,
  DeliveryRow,
  Issue,
  ProjectProgress,
} from "@multica/core/types";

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

/**
 * How far one task has moved through its project's workflow, as a percentage.
 *
 * The workflow's own order is the measure, but the position of the `done` step
 * is not the same thing as being done: a workflow may carry steps after it
 * (a publish or archive step), which used to leave finished tasks reading 92%.
 * A done task is 100% wherever its step sits, and a cancelled task has no
 * progress to report at all — drawing it as complete is what made a cancelled
 * task look finished.
 */
export function taskStepPercent(
  steps: readonly { status_key: string }[],
  issue: { status: string; status_category?: string },
): number | null {
  if (issue.status === "cancelled") return null;
  if (issue.status_category === "done" || issue.status === "done") return 100;
  if (steps.length === 0) return 0;
  const index = steps.findIndex((step) => step.status_key === issue.status);
  if (index < 0) return 0;
  // An open task sitting on the last step is still open; only the done check
  // above may reach 100.
  return Math.min(99, Math.round(((index + 1) / steps.length) * 100));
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
 *
 * A project belongs to the person who created it as much as to its lead, so
 * both may write; a guest never may.
 */
export function canEditRow(row: DeliveryRow, viewer: DeliveryViewer): boolean {
  if (viewer.role === "guest") return false;
  if (viewer.role === "owner" || viewer.role === "admin") return true;
  const { project } = row;
  return isViewerActor(project.creator_type, project.creator_id, viewer.userId) ||
    isViewerActor(project.lead_type, project.lead_id, viewer.userId);
}

/** Only a human can be the caller, so an agent actor never matches. */
function isViewerActor(actorType: string | null | undefined, actorId: string | null | undefined, userId: string) {
  return actorType === "member" && !!actorId && actorId === userId;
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

/** How many risk tasks of each kind a project (or 无项目) has. */
export function countRiskKinds(items: readonly DeliveryRiskItem[]): Record<DeliveryRiskKind, number> {
  const counts: Record<DeliveryRiskKind, number> = { blocked: 0, overdue: 0, due_soon: 0 };
  for (const item of items) {
    for (const kind of item.kinds) counts[kind]++;
  }
  return counts;
}

/**
 * Splits risk tasks into the listed projects' groups and the 无项目 group.
 * Only tasks with no project count as no-project; a task whose project is not
 * listed (archived, hidden, or not loaded yet) is left out rather than
 * misfiled under 无项目.
 */
export function groupRisksByProject(
  items: readonly DeliveryRiskItem[],
  projectIds: ReadonlySet<string>,
): { byProject: Map<string, DeliveryRiskItem[]>; noProject: DeliveryRiskItem[] } {
  const byProject = new Map<string, DeliveryRiskItem[]>();
  const noProject: DeliveryRiskItem[] = [];
  for (const item of items) {
    if (!item.project_id) {
      noProject.push(item);
    } else if (projectIds.has(item.project_id)) {
      const list = byProject.get(item.project_id) ?? [];
      list.push(item);
      byProject.set(item.project_id, list);
    }
  }
  return { byProject, noProject };
}

/** Key of the no-project group in {@link riskCountsByProject}. */
export const NO_PROJECT_RISK_KEY = "";

/**
 * The server's exact per-project risk counts, keyed by project id (the
 * no-project group under {@link NO_PROJECT_RISK_KEY}). Null when the server
 * sends none, so callers fall back to counting the listed items.
 */
export function riskCountsByProject(
  counts: readonly DeliveryRiskProjectCount[] | undefined,
): Map<string, DeliveryRiskProjectCount> | null {
  if (!counts) return null;
  const map = new Map<string, DeliveryRiskProjectCount>();
  for (const count of counts) map.set(count.project_id ?? NO_PROJECT_RISK_KEY, count);
  return map;
}

/**
 * The risk badge numbers of one group: the server's count when there is one
 * (exact even when the task list is capped), else the listed items' kinds.
 */
export function riskBadgeCounts(
  items: readonly DeliveryRiskItem[],
  counts: DeliveryRiskProjectCount | undefined,
): Record<DeliveryRiskKind, number> & { total: number } {
  if (counts) {
    return {
      blocked: counts.blocked,
      overdue: counts.overdue,
      due_soon: counts.due_soon,
      total: Math.max(counts.total, items.length),
    };
  }
  return { ...countRiskKinds(items), total: items.length };
}
