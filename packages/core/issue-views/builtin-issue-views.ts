import type { IssueView } from "../api/schemas";
import type { IssueRelationFilter } from "../issues/stores/filter-tree";
import { baselineFromQuery, type IssueViewBaseline } from "./baseline";

/**
 * The built-in views that are All issues under a fixed filter. They are not
 * stored on the server: the workspace issues page opens them through the same
 * `?view=` id as a saved view, and these definitions stand in for the saved
 * ones.
 */
export type FilteredBuiltinViewKey = "my_work" | "working" | "subscribed";

/** The relation segments My work can narrow to. `all` is the default. */
export type MyWorkSegment = "all" | "assigned" | "created" | "my_agents" | "subscribed";
export type MyWorkPrimarySegment = "all" | "assigned" | "created";

/** Segments in page order: the three primary tabs, then the More menu. */
export const MY_WORK_SEGMENT_ORDER: readonly MyWorkSegment[] = [
  "all",
  "assigned",
  "created",
  "my_agents",
  "subscribed",
];
export const MY_WORK_PRIMARY_SEGMENTS: readonly MyWorkPrimarySegment[] = ["all", "assigned", "created"];

/** The relations each segment lists; OR-ed together and de-duplicated by the server. */
export const MY_WORK_SEGMENT_RELATIONS: Record<MyWorkSegment, IssueRelationFilter[]> = {
  all: ["assigned", "my_agents", "created"],
  assigned: ["assigned"],
  created: ["created"],
  my_agents: ["my_agents"],
  subscribed: ["subscribed"],
};

export function isMyWorkSegment(value: unknown): value is MyWorkSegment {
  return typeof value === "string" && (MY_WORK_SEGMENT_ORDER as readonly string[]).includes(value);
}

const QUERIES: Record<FilteredBuiltinViewKey, Record<string, unknown>> = {
  // Assigned to the viewer, to an agent they own, or created by the viewer.
  my_work: { relationFilters: MY_WORK_SEGMENT_RELATIONS.all },
  // An agent is running on it.
  working: { agentRunningFilter: true },
  subscribed: { relationFilters: ["subscribed"] },
};

const DISPLAY: Partial<Record<FilteredBuiltinViewKey, Record<string, unknown>>> = {
  // Show running work across every status (including Cancelled) on first open,
  // matching the sidebar Working list while still letting users customize it.
  working: { hiddenStatuses: [] },
};

function builtinView(key: FilteredBuiltinViewKey): IssueView {
  return {
    id: key,
    workspace_id: "",
    owner_id: "",
    name: "",
    scope_type: "workspace",
    scope_id: null,
    scope_variant: null,
    visibility: "private",
    definition_version: 1,
    query: QUERIES[key],
    display: DISPLAY[key] ?? {},
    revision: 1,
    created_at: "",
    updated_at: "",
  };
}

export const FILTERED_BUILTIN_VIEWS: Record<FilteredBuiltinViewKey, IssueView> = {
  my_work: builtinView("my_work"),
  working: builtinView("working"),
  subscribed: builtinView("subscribed"),
};

/**
 * Saved views can be edited, so their filters stay removable. These have no
 * editor: their condition is fixed, and clearing filters returns to it.
 */
const BASELINES: Record<FilteredBuiltinViewKey, IssueViewBaseline> = {
  my_work: baselineFromQuery(QUERIES.my_work),
  working: baselineFromQuery(QUERIES.working),
  subscribed: baselineFromQuery(QUERIES.subscribed),
};

/**
 * My work's baseline per segment, precomputed so switching segments hands the
 * surface a stable object instead of a fresh one each render.
 */
export const MY_WORK_BASELINES: Record<MyWorkSegment, IssueViewBaseline> = Object.fromEntries(
  MY_WORK_SEGMENT_ORDER.map((segment) => [
    segment,
    baselineFromQuery({ relationFilters: MY_WORK_SEGMENT_RELATIONS[segment] }),
  ]),
) as Record<MyWorkSegment, IssueViewBaseline>;

export function myWorkSegmentBaseline(segment: MyWorkSegment): IssueViewBaseline {
  return MY_WORK_BASELINES[segment] ?? MY_WORK_BASELINES.all;
}

export function isFilteredBuiltinViewKey(id: string | null | undefined): id is FilteredBuiltinViewKey {
  return id === "my_work" || id === "working" || id === "subscribed";
}

/** The built-in a workspace view id names, or `null` for a saved view. */
export function filteredBuiltinView(id: string | null | undefined): IssueView | null {
  return isFilteredBuiltinViewKey(id) ? FILTERED_BUILTIN_VIEWS[id] : null;
}

export function filteredBuiltinBaseline(
  view: Pick<IssueView, "id"> | null | undefined,
  myWorkSegment?: MyWorkSegment,
): IssueViewBaseline | null {
  if (!isFilteredBuiltinViewKey(view?.id)) return null;
  if (view.id === "my_work") return myWorkSegmentBaseline(myWorkSegment ?? "all");
  return BASELINES[view.id];
}
