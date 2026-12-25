import type { QueryClient } from "@tanstack/react-query";
import type { InboxDecision } from "../api/schemas";
import { markForCoalescedRefresh } from "../realtime/coalesced-refresh";
import type { Comment } from "../types";
import { inboxKeys } from "./queries";

/**
 * The decisions list is computed by the server from live issues and question
 * comments, not from inbox rows, so changes to those move it without any inbox
 * event: a review leaves it when the issue's status, assignee or project
 * changes or the issue is deleted, and an app confirmation when it is settled
 * or expires. The sidebar keeps its count mounted in every
 * tab, so the refetch takes the coalesced window.
 */
export function refreshInboxDecisions(qc: QueryClient, wsId: string) {
  markForCoalescedRefresh(qc, wsId, [{ queryKey: inboxKeys.decisions(wsId) }]);
}

/**
 * A question leaves the list when it is answered and returns when its answer is
 * withdrawn; the server sends the question comment again for both. Deleting a
 * question that has replies also arrives as an update, with the question gone.
 */
export function refreshInboxDecisionsForComment(qc: QueryClient, wsId: string, comment: Comment) {
  if (comment.question) refreshInboxDecisions(qc, wsId);
  else refreshInboxDecisionsForDeletedComment(qc, wsId, comment.id);
}

/**
 * The event does not say whether the comment was a question, so the loaded
 * list decides: deleting any other comment costs no request.
 */
export function refreshInboxDecisionsForDeletedComment(qc: QueryClient, wsId: string, commentId: string) {
  const loaded = qc.getQueryData<InboxDecision[]>(inboxKeys.decisions(wsId));
  if (loaded?.some((item) => item.kind === "question" && item.id === commentId)) refreshInboxDecisions(qc, wsId);
}
