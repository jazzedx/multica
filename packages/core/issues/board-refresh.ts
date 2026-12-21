import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import { deliveryIssueKeys, deliveryKeys } from "../delivery/queries";
import { markForCoalescedRefresh } from "../realtime/coalesced-refresh";
import type { UpdateIssueRequest } from "../types";
import { workbenchKeys } from "../workbench/keys";

/**
 * The delivery board and the workbench are computed by the server from issues.
 * Their keys sit under `projectKeys.all`, so invalidating every project query
 * on each `issue:updated` used to keep them fresh, at the price of refetching
 * both on every title autosave. Here each query is refreshed only for the
 * changes it reads, through the coalesced window.
 *
 * Titles are left out on purpose: both boards show them, but refresh
 * themselves every minute while open, and an autosaved title is not worth a
 * request per pause in typing. Neither board reads the start date.
 */
export interface BoardIssueChange {
  status: boolean;
  project: boolean;
  assignee: boolean;
  dueDate: boolean;
  priority: boolean;
  /** Its blockers, stage or parent: an earlier stage blocks a later one. */
  relations: boolean;
}

/**
 * Refresh the board queries one `issue:updated` can move. `projectIds` are the
 * projects the issue is in or left, `null` standing for no project; leave it
 * undefined when they cannot be named.
 */
export function refreshBoardsForIssueUpdate(
  qc: QueryClient,
  wsId: string,
  changed: BoardIssueChange,
  projectIds: readonly (string | null)[] | undefined,
) {
  const filters: QueryFilters[] = [];
  const membership = changed.status || changed.project || changed.assignee;
  if (membership || changed.dueDate || changed.relations) {
    // Not narrowed to the issue's projects: its status or blockers can hold up
    // or release a task of any other project.
    filters.push({ queryKey: deliveryKeys.list(wsId) }, { queryKey: workbenchKeys.all(wsId) });
  }
  if (membership || changed.dueDate || changed.relations || changed.priority) {
    filters.push({ queryKey: [...deliveryKeys.all(wsId), "risks"] });
  }
  if (membership) {
    // The drill-down shows status and assignee; `noProject` also holds the
    // completion of the tasks outside every project.
    if (projectIds === undefined) filters.push({ queryKey: deliveryIssueKeys.all(wsId) });
    else {
      for (const id of projectIds) {
        filters.push({
          queryKey: id ? deliveryIssueKeys.byProject(wsId, id) : deliveryIssueKeys.noProject(wsId),
        });
      }
    }
  }
  if (filters.length > 0) markForCoalescedRefresh(qc, wsId, filters);
}

const WORKBENCH_WRITE_FIELDS = [
  "status",
  "project_id",
  "assignee_type",
  "assignee_id",
  "due_date",
  "parent_issue_id",
  "stage",
  "blocked_by",
  "remove_blocked_by",
  "duplicate_of_issue_id",
] as const satisfies readonly (keyof UpdateIssueRequest)[];

/** Whether this client's own write can change what the workbench shows. */
export function issueWriteMovesWorkbench(fields: Partial<UpdateIssueRequest>): boolean {
  return WORKBENCH_WRITE_FIELDS.some((field) => fields[field] !== undefined);
}
