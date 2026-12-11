/**
 * What the evidence panel reads. Every option here is an upstream query, and
 * the panel reaches them only through this module, so the set of records the
 * panel depends on is readable in one place.
 *
 * Nothing defines a key of its own: each option carries an upstream key —
 * `["issues", "tasks", …]`, `["issues", "timeline", …]`,
 * `["issues", "attachments", …]`, `["issues", <wsId>, "environments", …]`,
 * `["issues", <wsId>, "children", …]` and `["github", "pull-requests", …]` —
 * so the websocket handlers that already invalidate issue, task and
 * pull-request caches refresh the evidence too, with no realtime import and
 * no cache of our own to keep in step.
 */
export {
  childIssuesOptions,
  issueAttachmentsOptions,
  issueEnvironmentsOptions,
  issueTasksOptions,
  issueTimelineOptions,
} from "@multica/core/issues/queries";
export { issuePullRequestsOptions } from "@multica/core/github/queries";
export { agentListOptions } from "@multica/core/workspace/queries";
