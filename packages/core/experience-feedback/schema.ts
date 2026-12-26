import { z } from "zod";
import { parseWithFallback } from "../api/schema";
import {
  ExperienceFeedbackAttachmentSchema,
  ExperienceFeedbackSourceIssueSchema,
  ExperienceFeedbackCommentSchema,
  ExperienceFeedbackEventSchema,
  ExperienceFeedbackLinkedIssueDetailSchema,
  ExperienceFeedbackListItemSchema,
  ExperienceFeedbackListResponseSchema,
  ExperienceFeedbackReporterSchema,
  ExperienceFeedbackSummarySchema,
  ExperienceFeedbackTransitionSchema,
  type ExperienceFeedbackComment,
  type ExperienceFeedbackDetail,
  type ExperienceFeedbackLinkedIssueDetail,
  type ExperienceFeedbackListItem,
  type ExperienceFeedbackReporter,
  type ExperienceFeedbackSummary,
  type ExperienceFeedbackTransition,
} from "./types";

// Response parsers for the experience-feedback endpoints. Kept free of the API
// client so the client can import them statically.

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

export function parseExperienceFeedbackLinkedIssueDetail(
  raw: unknown,
): ExperienceFeedbackLinkedIssueDetail | null {
  const detail = parseWithFallback<ExperienceFeedbackLinkedIssueDetail | null>(
    raw,
    ExperienceFeedbackLinkedIssueDetailSchema,
    null,
    { endpoint: "GET /api/workspaces/:id/experience-feedback/:ref/linked-issues/:issueId" },
  );
  if (!detail || !detail.id || !detail.identifier) return null;
  return detail;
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
