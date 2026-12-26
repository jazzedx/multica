import { queryOptions, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "../api";

// The parsers live in ./schema, which does not import the API client, so the
// client can import them statically. Re-exported for existing callers.
export {
  parseExperienceFeedbackComments,
  parseExperienceFeedbackDetail,
  parseExperienceFeedbackLinkedIssueDetail,
  parseExperienceFeedbackList,
  parseExperienceFeedbackListItem,
  parseExperienceFeedbackReporters,
  parseExperienceFeedbackSummary,
  parseFeedbackMatches,
} from "./schema";

export const experienceFeedbackKeys = {
  all: (wsId: string) => ["workspaces", wsId, "experience-feedback"] as const,
  list: (wsId: string, params: Record<string, string | number | undefined>) =>
    [...experienceFeedbackKeys.all(wsId), "list", params] as const,
  summary: (wsId: string) => [...experienceFeedbackKeys.all(wsId), "summary"] as const,
  detail: (wsId: string, ref: string) =>
    [...experienceFeedbackKeys.all(wsId), "detail", ref] as const,
  linkedIssue: (wsId: string, ref: string, issueId: string) =>
    [...experienceFeedbackKeys.all(wsId), "linked-issue", ref, issueId] as const,
  comments: (wsId: string, ref: string) =>
    [...experienceFeedbackKeys.all(wsId), "comments", ref] as const,
  reporters: (wsId: string) => [...experienceFeedbackKeys.all(wsId), "reporters"] as const,
};

// Invalidation alone can reuse an initial read that started before the
// change. Cancel that read so it cannot overwrite a newer board snapshot.
export async function refreshExperienceFeedback(client: QueryClient, wsId: string) {
  const queryKey = experienceFeedbackKeys.all(wsId);
  await client.cancelQueries({
    queryKey,
    predicate: ({ state }) => state.data === undefined && state.fetchStatus === "fetching",
  });
  await client.invalidateQueries({ queryKey });
}

export const EXPERIENCE_FEEDBACK_POLL_MS = 30_000;

// Feedback refreshes on feedback:changed, which reaches the request, hub and
// source workspaces of a write. When the summary reports that this workspace
// also shows feedback whose changes it is not told about (poll_changes),
// refresh every active feedback query on a timer while the page is visible.
export function useExperienceFeedbackPolling(wsId: string, poll: boolean) {
  const client = useQueryClient();
  useEffect(() => {
    if (!wsId || !poll) return;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refreshExperienceFeedback(client, wsId);
    }, EXPERIENCE_FEEDBACK_POLL_MS);
    return () => clearInterval(timer);
  }, [client, wsId, poll]);
}

export function experienceFeedbackSummaryOptions(wsId: string) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.summary(wsId),
    queryFn: () => api.getExperienceFeedbackSummary(wsId),
    enabled: !!wsId,
  });
}

// Reporters of the feedback the viewer can see. Under experienceFeedbackKeys.all
// so a feedback:changed refresh picks up a new reporter.
export function experienceFeedbackReportersOptions(wsId: string) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.reporters(wsId),
    queryFn: () => api.listExperienceFeedbackReporters(wsId),
    enabled: !!wsId,
  });
}

export function experienceFeedbackListOptions(
  wsId: string,
  params: {
    page?: number;
    page_size?: number;
    view?: string;
    bucket?: string;
    statuses?: string;
    type_key?: string;
    source_workspace_id?: string;
    linked_issue_statuses?: string;
    linked_issue_id?: string;
    type_keys?: string;
    submitter_ids?: string;
    assignee_ids?: string;
    created_from?: string;
    created_to?: string;
    q?: string;
    sort?: string;
    order?: string;
  } = {},
) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.list(wsId, params),
    queryFn: () => api.listExperienceFeedback(wsId, params),
    enabled: !!wsId,
  });
}

export function experienceFeedbackDetailOptions(wsId: string, ref: string) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.detail(wsId, ref),
    queryFn: () => api.getExperienceFeedbackDetail(wsId, ref),
    enabled: !!wsId && !!ref,
  });
}

export function experienceFeedbackLinkedIssueOptions(
  wsId: string,
  ref: string,
  issueId: string,
) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.linkedIssue(wsId, ref, issueId),
    queryFn: () => api.getExperienceFeedbackLinkedIssue(wsId, ref, issueId),
    enabled: !!wsId && !!ref && !!issueId,
  });
}

export function experienceFeedbackCommentsOptions(wsId: string, ref: string) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.comments(wsId, ref),
    queryFn: () => api.listExperienceFeedbackComments(wsId, ref),
    enabled: !!wsId && !!ref,
  });
}