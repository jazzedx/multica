import { queryOptions } from "@tanstack/react-query";
import { isTaskMessageTaskId, taskMessagesOptions } from "@multica/core/chat/queries";
import { issueTasksOptions, issueTimelineOptions } from "@multica/core/issues/queries";
import {
  squadListOptions,
  squadMemberStatusOptions,
} from "@multica/core/workspace/queries";

/**
 * The canvas reads nothing of its own: every query here is an upstream one,
 * kept under the core key prefix it already lives under (`["issues", …]`,
 * `["workspaces", wsId, "squads", …]`, `["task-messages", …]`), so the
 * websocket handlers that invalidate those prefixes refresh the canvas with
 * the rest of the issue. The wrappers only add the gating the canvas needs.
 */

/** Every run recorded on one issue. */
export function canvasRunsOptions(issueId: string) {
  return issueTasksOptions(issueId);
}

/** The issue's own timeline, for the status changes that really happened. */
export function canvasTimelineOptions(issueId: string) {
  // The upstream options always fetch; the canvas has no issue to read until a
  // task is selected.
  return queryOptions({ ...issueTimelineOptions(issueId), enabled: issueId !== "" });
}

/** The workspace's squads, for naming one and reading its member roles. */
export function canvasSquadsOptions(wsId: string) {
  return queryOptions({ ...squadListOptions(wsId), enabled: wsId !== "" });
}

/** One squad's real-time member status snapshot. */
export function canvasSquadStatusOptions(wsId: string, squadId: string) {
  return squadMemberStatusOptions(wsId, squadId);
}

/** The messages of one run; null while no node is selected. */
export function canvasTaskMessagesOptions(taskId: string | null) {
  return taskMessagesOptions(isTaskMessageTaskId(taskId) ? taskId : "");
}
