// Board views and URL params. Kept small so the sidebar can link without loading the page.

export const BOARD_VIEWS = ["task", "pipeline", "ops", "delivery", "platform", "ai-delivery", "silicon"] as const;
export type BoardView = (typeof BOARD_VIEWS)[number];

export const BOARD_VIEW_PARAM = "view";
/** Bare `/boards` opens the default board (Project delivery). */
export const DEFAULT_BOARD_VIEW: BoardView = "delivery";

export const TASK_TABS = ["panel", "list", "stats"] as const;
export type TaskTab = (typeof TASK_TABS)[number];
export const TASK_TAB_PARAM = "tab";
export const DEFAULT_TASK_TAB: TaskTab = "panel";

export const TASK_FILTER_PARAM = "filter";
/** Highlights a task on the main panel after navigation from stats/list. */
export const TASK_ISSUE_PARAM = "issue";
/** List tab: comma-separated task board column ids (see `columns.ts`). */
export const TASK_LIST_STAGE_PARAM = "stage";
export const TASK_LIST_SORT_PARAM = "sort";
export const TASK_LIST_ORDER_PARAM = "order";

export type TaskListSortKey = "wait";
export type TaskListSortOrder = "asc" | "desc";

export function taskListStagesFromParam(value: string | null): ReadonlySet<string> | null {
  if (!value?.trim()) return null;
  const ids = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return ids.length > 0 ? new Set(ids) : null;
}

export function taskListSortFromParam(value: string | null): TaskListSortKey | null {
  return value === "wait" ? "wait" : null;
}

export function taskListOrderFromParam(value: string | null): TaskListSortOrder {
  return value === "asc" ? "asc" : "desc";
}
export const TASK_BOARD_FILTERS = [
  "all",
  "confirm",
  "failed",
  "blocked",
  "running",
  "queued",
] as const;
export type TaskBoardFilter = (typeof TASK_BOARD_FILTERS)[number];
export const DEFAULT_TASK_FILTER: TaskBoardFilter = "all";

const LEGACY_VIEWS = new Set(["agents", "squads", "tasks"]);

/** The board a `?view=` value names; legacy values and unknowns fall back to the default board. */
export function boardViewFromParam(value: string | null): BoardView {
  if (value && LEGACY_VIEWS.has(value)) return "task";
  return BOARD_VIEWS.find((view) => view === value) ?? DEFAULT_BOARD_VIEW;
}

/** Task board page tab from `?tab=`; only meaningful when the board is task. */
export function taskTabFromParam(value: string | null): TaskTab {
  return TASK_TABS.find((tab) => tab === value) ?? DEFAULT_TASK_TAB;
}

export function taskFilterFromParam(value: string | null): TaskBoardFilter {
  if (value === "human") return "confirm";
  return TASK_BOARD_FILTERS.find((f) => f === value) ?? DEFAULT_TASK_FILTER;
}

export type TaskBoardSearchOpts = {
  filter?: TaskBoardFilter;
  issueId?: string;
  stages?: ReadonlySet<string> | null;
  listSort?: TaskListSortKey | null;
  listOrder?: TaskListSortOrder;
};

/** `?view=` for a board; omitted for the default task board with default panel tab. */
export function boardViewSearch(view: BoardView, _tab?: TaskTab, taskOpts?: TaskBoardSearchOpts): string {
  const params = new URLSearchParams();
  if (view !== DEFAULT_BOARD_VIEW) params.set(BOARD_VIEW_PARAM, view);
  if (view === "task") {
    if (taskOpts?.filter && taskOpts.filter !== DEFAULT_TASK_FILTER) {
      params.set(TASK_FILTER_PARAM, taskOpts.filter);
    }
    if (taskOpts?.issueId) params.set(TASK_ISSUE_PARAM, taskOpts.issueId);
    if (taskOpts?.stages && taskOpts.stages.size > 0) {
      params.set(TASK_LIST_STAGE_PARAM, [...taskOpts.stages].sort().join(","));
    }
    if (taskOpts?.listSort) {
      params.set(TASK_LIST_SORT_PARAM, taskOpts.listSort);
      if (taskOpts.listOrder === "asc") params.set(TASK_LIST_ORDER_PARAM, "asc");
    }
  }
  const q = params.toString();
  return q ? `?${q}` : "";
}

/** Deep link to the pipeline board (workspace repository activity). */
export function pipelineBoardSearch(): string {
  return boardViewSearch("pipeline");
}

/** Deep link to the ops board. */
export function opsBoardSearch(): string {
  return boardViewSearch("ops");
}

/** Deep link to the project delivery board. */
export function deliveryBoardSearch(): string {
  return boardViewSearch("delivery");
}

/** Deep link to the AI delivery board. */
export function aiDeliveryBoardSearch(): string {
  return boardViewSearch("ai-delivery");
}

/** Deep link to the silicon board. */
export function siliconBoardSearch(): string {
  return boardViewSearch("silicon");
}

/** Deep link to the task board (replaces the old squad run graph link). */
export function taskBoardSearch(_tab?: TaskTab, opts?: TaskBoardSearchOpts): string {
  return boardViewSearch("task", undefined, opts);
}