import { queryOptions, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { api } from "../api";
import { parseWithFallback } from "../api/schema";
import {
  ExperienceFeedbackAttachmentSchema,
  ExperienceFeedbackSourceIssueSchema,
  ExperienceFeedbackCommentSchema,
  ExperienceFeedbackEventSchema,
  ExperienceFeedbackListItemSchema,
  ExperienceFeedbackListResponseSchema,
  ExperienceFeedbackReporterSchema,
  ExperienceFeedbackSummarySchema,
  ExperienceFeedbackTransitionSchema,
  type ExperienceFeedbackComment,
  type ExperienceFeedbackDetail,
  type ExperienceFeedbackListItem,
  type ExperienceFeedbackReporter,
  type ExperienceFeedbackSummary,
  type ExperienceFeedbackTransition,
} from "./types";

export const experienceFeedbackKeys = {
  all: (wsId: string) => ["workspaces", wsId, "experience-feedback"] as const,
  list: (wsId: string, params: Record<string, string | number | undefined>) =>
    [...experienceFeedbackKeys.all(wsId), "list", params] as const,
  summary: (wsId: string) => [...experienceFeedbackKeys.all(wsId), "summary"] as const,
  detail: (wsId: string, ref: string) =>
    [...experienceFeedbackKeys.all(wsId), "detail", ref] as const,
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

export function parseExperienceFeedbackReporters(raw: unknown): ExperienceFeedbackReporter[] {
  const envelope = parseWithFallback(
    raw,
    z.object({ items: z.array(z.unknown()).catch([]) }),
    { items: [] },
    { endpoint: "GET /api/workspaces/:id/experience-feedback/reporters" },
  );
  const items: ExperienceFeedbackReporter[] = [];
  for (const item of envelope.items) {
    const row = parseWithFallback(item, ExperienceFeedbackReporterSchema, null, {
      endpoint: "GET /api/workspaces/:id/experience-feedback/reporters#item",
    });
    if (row) items.push(row);
  }
  return items;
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

const feedbackMatchesSchema = z.object({
  matches: z.array(ExperienceFeedbackListItemSchema.pick({
    display_id: true, title: true, type_key: true, status: true,
  })),
});

export function parseFeedbackMatches(raw: unknown) {
  return parseWithFallback<z.infer<typeof feedbackMatchesSchema>>(raw, feedbackMatchesSchema, { matches: [] }, {
    endpoint: "GET /api/workspaces/:id/experience-feedback?similar_title",
  }).matches.slice(0, 3);
}

export function parseExperienceFeedbackList(raw: unknown): {
  items: ExperienceFeedbackListItem[];
  total: number;
  page: number;
  page_size: number;
} {
  const envelope = parseWithFallback(raw, ExperienceFeedbackListResponseSchema, {
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
  }, { endpoint: "GET /api/workspaces/:id/experience-feedback" });
  const items: ExperienceFeedbackListItem[] = [];
  for (const item of envelope.items) {
    const row = parseExperienceFeedbackListItem(item, {
      endpoint: "GET /api/workspaces/:id/experience-feedback#item",
    });
    if (row) items.push(row);
  }
  return {
    items,
    total: envelope.total,
    page: envelope.page,
    page_size: envelope.page_size,
  };
}

/**
 * Parses one feedback row, including the per-row workflow options the list's
 * status column offers. A malformed option drops that option only — an
 * unparsable row still drops the row.
 */
export function parseExperienceFeedbackListItem(
  raw: unknown,
  context: { endpoint: string },
): ExperienceFeedbackListItem | null {
  const row = parseWithFallback<z.infer<typeof ExperienceFeedbackListItemSchema> | null>(
    raw,
    ExperienceFeedbackListItemSchema,
    null,
    context,
  );
  if (!row) return null;
  const transitions: ExperienceFeedbackTransition[] = [];
  for (const rawTransition of row.transitions) {
    const parsed = parseWithFallback<ExperienceFeedbackTransition | null>(
      rawTransition,
      ExperienceFeedbackTransitionSchema,
      null,
      context,
    );
    if (parsed) transitions.push(parsed);
  }
  return { ...row, transitions };
}

export function parseExperienceFeedbackSummary(raw: unknown): ExperienceFeedbackSummary {
  return parseWithFallback(raw, ExperienceFeedbackSummarySchema, {
    all: 0,
    accepted_bucket: 0,
    closed_bucket: 0,
    pending_for_admin: 0,
    needs_verify_for_reporter: 0,
    sources: [],
    can_manage: false,
    poll_changes: false,
  }, { endpoint: "GET /api/workspaces/:id/experience-feedback/summary" });
}

export function parseExperienceFeedbackDetail(raw: unknown): ExperienceFeedbackDetail | null {
  const item = parseExperienceFeedbackListItem(raw, {
    endpoint: "GET /api/workspaces/:id/experience-feedback/:ref",
  });
  if (!item || !item.id || !item.display_id) return null;
  const envelope = parseWithFallback(
    raw,
    z.object({
      body: z.string().catch(""),
      events: z.array(z.unknown()).catch([]),
      source_issues: z.array(z.unknown()).catch([]),
      attachments: z.array(z.unknown()).catch([]),
    }),
    { body: "", events: [], attachments: [], source_issues: [] },
    { endpoint: "GET /api/workspaces/:id/experience-feedback/:ref" },
  );
  const events: ExperienceFeedbackDetail["events"] = [];
  for (const ev of envelope.events) {
    const row = parseWithFallback(ev, ExperienceFeedbackEventSchema, null, {
      endpoint: "GET /api/workspaces/:id/experience-feedback/:ref#event",
    });
    if (row) events.push(row);
  }
  const attachments: ExperienceFeedbackDetail["attachments"] = [];
  for (const rawAttachment of envelope.attachments) {
    const row = parseWithFallback(rawAttachment, ExperienceFeedbackAttachmentSchema, null, {
      endpoint: "GET /api/workspaces/:id/experience-feedback/:ref#attachment",
    });
    if (row) attachments.push(row);
  }
  const sourceIssues: NonNullable<ExperienceFeedbackDetail["source_issues"]> = [];
  for (const rawIssue of envelope.source_issues) {
    const row = parseWithFallback(rawIssue, ExperienceFeedbackSourceIssueSchema, null, {
      endpoint: "GET /api/workspaces/:id/experience-feedback/:ref#source_issue",
    });
    if (row) sourceIssues.push(row);
  }
  return { ...item, body: envelope.body, events, attachments, source_issues: sourceIssues };
}

export function parseExperienceFeedbackComments(raw: unknown): ExperienceFeedbackComment[] {
  const envelope = parseWithFallback(
    raw,
    z.object({ items: z.array(z.unknown()).catch([]) }),
    { items: [] },
    { endpoint: "GET /api/workspaces/:id/experience-feedback/:ref/comments" },
  );
  const items: ExperienceFeedbackComment[] = [];
  for (const item of envelope.items) {
    const row = parseWithFallback(item, ExperienceFeedbackCommentSchema, null, {
      endpoint: "GET /api/workspaces/:id/experience-feedback/:ref/comments#item",
    });
    if (row) items.push(row);
  }
  return items;
}

export function experienceFeedbackDetailOptions(wsId: string, ref: string) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.detail(wsId, ref),
    queryFn: () => api.getExperienceFeedbackDetail(wsId, ref),
    enabled: !!wsId && !!ref,
  });
}

export function experienceFeedbackCommentsOptions(wsId: string, ref: string) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.comments(wsId, ref),
    queryFn: () => api.listExperienceFeedbackComments(wsId, ref),
    enabled: !!wsId && !!ref,
  });
}