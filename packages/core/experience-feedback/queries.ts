import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api";
import { parseWithFallback } from "../api/schema";
import {
  ExperienceFeedbackCommentSchema,
  ExperienceFeedbackEventSchema,
  ExperienceFeedbackListItemSchema,
  ExperienceFeedbackListResponseSchema,
  ExperienceFeedbackSummarySchema,
  type ExperienceFeedbackComment,
  type ExperienceFeedbackDetail,
  type ExperienceFeedbackListItem,
  type ExperienceFeedbackSummary,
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
};

export function experienceFeedbackSummaryOptions(wsId: string) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.summary(wsId),
    queryFn: () => api.getExperienceFeedbackSummary(wsId),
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
    type_key?: string;
    q?: string;
    sort?: string;
  } = {},
) {
  return queryOptions({
    queryKey: experienceFeedbackKeys.list(wsId, params),
    queryFn: () => api.listExperienceFeedback(wsId, params),
    enabled: !!wsId,
  });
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
    page_size: 10,
  }, { endpoint: "GET /api/workspaces/:id/experience-feedback" });
  const items: ExperienceFeedbackListItem[] = [];
  for (const item of envelope.items) {
    const row = parseWithFallback(item, ExperienceFeedbackListItemSchema, null, {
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

export function parseExperienceFeedbackSummary(raw: unknown): ExperienceFeedbackSummary {
  return parseWithFallback(raw, ExperienceFeedbackSummarySchema, {
    all: 0,
    accepted_bucket: 0,
    closed_bucket: 0,
    pending_for_admin: 0,
    needs_verify_for_reporter: 0,
  }, { endpoint: "GET /api/workspaces/:id/experience-feedback/summary" });
}

export function parseExperienceFeedbackDetail(raw: unknown): ExperienceFeedbackDetail | null {
  const item = parseWithFallback(raw, ExperienceFeedbackListItemSchema, {} as ExperienceFeedbackListItem, {
    endpoint: "GET /api/workspaces/:id/experience-feedback/:ref",
  });
  if (!item.id || !item.display_id) return null;
  const envelope = parseWithFallback(
    raw,
    z.object({ body: z.string().catch(""), events: z.array(z.unknown()).catch([]) }),
    { body: "", events: [] },
    { endpoint: "GET /api/workspaces/:id/experience-feedback/:ref" },
  );
  const events: ExperienceFeedbackDetail["events"] = [];
  for (const ev of envelope.events) {
    const row = parseWithFallback(ev, ExperienceFeedbackEventSchema, null, {
      endpoint: "GET /api/workspaces/:id/experience-feedback/:ref#event",
    });
    if (row) events.push(row);
  }
  const detail: ExperienceFeedbackDetail = { ...item, body: envelope.body, events };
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