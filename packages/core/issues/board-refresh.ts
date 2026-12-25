import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import { deliveryIssueKeys, deliveryKeys } from "../delivery/queries";
import { markForCoalescedRefresh } from "../realtime/coalesced-refresh";
import type { UpdateIssueRequest } from "../types";
import { workbenchKeys } from "../workbench/keys";
import { issueDeliveryKeys } from "./delivery";

/**
 * The delivery board and the workbench are computed by the server from issues.
 * Their keys sit under `projectKeys.all`, so invalidating every project query
 * on each `issue:updated` used to keep them fresh, at the price of refetching
 * both on every title autosave. Here each query is refreshed only for the
 * changes it reads, through the coalesced window.
 *
 * A title only refreshes the delivery board's task lists, which name the task.
 * The project rows and the workbench catch up with their own refresh, every
 * minute while open: an autosaved title is not worth recomputing them at each
 * pause in typing. Neither board reads the start date.
 *
 * The delivery overview on a parent issue's page is refreshed here too: it
 * counts the whole tree under that issue, and its lead time follows the
 * issue's own status.
 */
export interface BoardIssueChange {
  status: boolean;
  project: boolean;
  assignee: boolean;
  dueDate: boolean;
  priority: boolean;
  title: boolean;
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
  if (membership || changed.dueDate || changed.relations || changed.priority || changed.title) {
    filters.push({ queryKey: [...deliveryKeys.all(wsId), "risks"] });
  }
  if (membership || changed.title) {
    // The drill-down shows title, status and assignee; `noProject` also holds the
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
  if (changed.status || changed.project || changed.relations) {
    // Every open overview: the event names the issue's parent at most, not the
    // ancestors whose tree it is in.
    filters.push({ queryKey: issueDeliveryKeys.all(wsId) });
  }
  if (filters.length > 0) markForCoalescedRefresh(qc, wsId, filters);
}

/**
 * Refresh the board queries an issue that was created or deleted appears in.
 * `projectId` is its project, `null` for none; leave it undefined when the
 * event does not say, as `issue:deleted` does not.
 */
export function refreshBoardsForIssueMembership(qc: QueryClient, wsId: string, projectId?: string | null) {
  refreshBoardsForIssueUpdate(
    qc,
    wsId,
    { status: true, project: true, assignee: true, dueDate: true, priority: true, title: true, relations: true },
    projectId === undefined ? undefined : [projectId],
  );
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
