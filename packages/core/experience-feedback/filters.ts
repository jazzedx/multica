import { createdRangeApiParams } from "./created-range";

/**
 * The feedback list's filter state. Every entry point — the quick views, the
 * column header filters, the advanced drawer and the URL — reads and writes
 * this one shape, so adding a filter never needs a second code path.
 *
 * The URL keeps the same names, so a copied link reopens the same view.
 */
export interface ExperienceFeedbackFilter {
  keyword: string;
  /** User UUIDs, or the `me` token the server resolves to the viewer. */
  submitterIds: string[];
  /** User UUIDs, `me`, or `unassigned` for rows without a handler. */
  assigneeIds: string[];
  statuses: string[];
  types: string[];
  /** Inclusive days in the viewer's time zone, YYYY-MM-DD. */
  createdFrom: string;
  createdTo: string;
  /** Submitting workspace id (hub members only); absent means all sources. */
  sourceWorkspaceId?: string;
  /** Issue status keys of the linked task(s); the 关联任务号 column filter. */
  linkedIssueStatuses: string[];
}

export const EMPTY_EXPERIENCE_FEEDBACK_FILTER: ExperienceFeedbackFilter = {
  keyword: "",
  submitterIds: [],
  assigneeIds: [],
  statuses: [],
  types: [],
  createdFrom: "",
  createdTo: "",
  linkedIssueStatuses: [],
};

export const UNASSIGNED_FILTER = "unassigned";
export const ME_FILTER = "me";

function csv(value: string | null): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (const part of value.split(",")) {
    const v = part.trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

export function parseExperienceFeedbackFilter(
  params: URLSearchParams,
): ExperienceFeedbackFilter {
  return {
    keyword: params.get("q")?.trim() ?? "",
    submitterIds: csv(params.get("submitter")),
    assigneeIds: csv(params.get("assignee")),
    statuses: csv(params.get("status")),
    types: csv(params.get("type")),
    createdFrom: params.get("from")?.trim() ?? "",
    createdTo: params.get("to")?.trim() ?? "",
    linkedIssueStatuses: csv(params.get("link_status")),
    ...(params.get("source")?.trim() ? { sourceWorkspaceId: params.get("source")!.trim() } : {}),
  };
}

export function serializeExperienceFeedbackFilter(
  filter: ExperienceFeedbackFilter,
): URLSearchParams {
  const params = new URLSearchParams();
  if (filter.keyword.trim()) params.set("q", filter.keyword.trim());
  if (filter.submitterIds.length) params.set("submitter", filter.submitterIds.join(","));
  if (filter.assigneeIds.length) params.set("assignee", filter.assigneeIds.join(","));
  if (filter.statuses.length) params.set("status", filter.statuses.join(","));
  if (filter.types.length) params.set("type", filter.types.join(","));
  if (filter.createdFrom) params.set("from", filter.createdFrom);
  if (filter.createdTo) params.set("to", filter.createdTo);
  if (filter.sourceWorkspaceId) params.set("source", filter.sourceWorkspaceId);
  if (filter.linkedIssueStatuses.length) params.set("link_status", filter.linkedIssueStatuses.join(","));
  return params;
}

export function experienceFeedbackFilterIsActive(filter: ExperienceFeedbackFilter): boolean {
  return (
    filter.keyword.trim() !== "" ||
    filter.submitterIds.length > 0 ||
    filter.assigneeIds.length > 0 ||
    filter.statuses.length > 0 ||
    filter.types.length > 0 ||
    filter.createdFrom !== "" ||
    filter.createdTo !== "" ||
    Boolean(filter.sourceWorkspaceId) ||
    filter.linkedIssueStatuses.length > 0
  );
}

export function experienceFeedbackFilterCount(filter: ExperienceFeedbackFilter): number {
  let count = 0;
  if (filter.submitterIds.length) count += 1;
  if (filter.assigneeIds.length) count += 1;
  if (filter.statuses.length) count += 1;
  if (filter.types.length) count += 1;
  if (filter.createdFrom || filter.createdTo) count += 1;
  if (filter.sourceWorkspaceId) count += 1;
  if (filter.linkedIssueStatuses.length) count += 1;
  if (filter.keyword.trim()) count += 1;
  return count;
}

/**
 * Maps the filter to the list endpoint's query parameters. Empty fields are
 * left out so the request stays identical to the pre-filter API when no
 * filter is active. The date bounds become instants in `timeZone`, the zone
 * the list shows its times in.
 */
export function experienceFeedbackFilterApiParams(
  filter: ExperienceFeedbackFilter,
  timeZone: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (filter.keyword.trim()) out.q = filter.keyword.trim();
  if (filter.submitterIds.length) out.submitter_ids = filter.submitterIds.join(",");
  if (filter.assigneeIds.length) out.assignee_ids = filter.assigneeIds.join(",");
  if (filter.statuses.length) out.statuses = filter.statuses.join(",");
  if (filter.types.length === 1) out.type_key = filter.types[0]!;
  else if (filter.types.length > 1) out.type_keys = filter.types.join(",");
  Object.assign(out, createdRangeApiParams(filter.createdFrom, filter.createdTo, timeZone));
  if (filter.sourceWorkspaceId) out.source_workspace_id = filter.sourceWorkspaceId;
  if (filter.linkedIssueStatuses.length) out.linked_issue_statuses = filter.linkedIssueStatuses.join(",");
  return out;
}

export function toggleFilterValue(list: readonly string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}
