import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api, parseWithFallback } from "../api";
import { workbenchKeys } from "./keys";

export { issueReviewOptions, type IssueReview, type ReviewIntent, type ReviewDecision } from "./review";
export { workbenchKeys } from "./keys";
export const primaryWorkbenchScopes = ["mine", "review", "waiting", "unassigned", "stale", "all"] as const;
export const workbenchScopes = [...primaryWorkbenchScopes, "risk"] as const;
export const workbenchOwners = ["all", "member", "agent"] as const;
export type WorkbenchScope = (typeof workbenchScopes)[number];
export type WorkbenchOwner = (typeof workbenchOwners)[number];
export type WorkbenchFilter = {
  scope: WorkbenchScope;
  owner: WorkbenchOwner;
  projectId?: string;
  search?: string;
  today?: string;
  offset: number;
  limit: number;
};

const instant = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const optionalId = z
  .string()
  .nullish()
  .transform((value) => value || null);
const count = z.number().int().nonnegative();
const workbenchSchema = z.object({
  generated_at: instant,
  oldest_wait: instant.nullish(),
  counts: z.object({
    mine: count,
    review: count,
    waiting: count,
    unassigned: count,
    stale: count,
    all: count,
    risk: count.optional(),
    overdue: count.optional(),
    due_soon: count.optional(),
    trouble: count.optional(),
  }),
  total: count,
  items: z.array(
    z.object({
      id: z.string().min(1),
      identifier: z.string().min(1),
      title: z.string().default(""),
      status: z.string().default(""),
      assignee_type: z.enum(["agent", "squad", "member"]).nullable().catch(null),
      assignee_id: optionalId,
      project_id: optionalId,
      due_date: z.string().nullish(),
      parent_identifier: optionalId,
      parent_title: z.string().default(""),
      reason: z
        .enum([
          "review",
          "blocked",
          "failed",
          "directory",
          "running",
          "scheduled",
          "queue",
          "children",
          "none",
        ])
        .catch("none"),
      mentioned: z.boolean().default(false),
      review: z.boolean().default(false),
      stale: z.boolean().default(false),
      overdue: z.boolean().default(false),
      due_soon: z.boolean().default(false),
      trouble: z.boolean().default(false),
      waiting_since: instant.nullish(),
      last_active: instant,
    }),
  ),
});
export type WorkbenchResponse = z.output<typeof workbenchSchema>;
export type WorkbenchIssue = WorkbenchResponse["items"][number];

export function workbenchOptions(wsId: string, userId: string, filter: WorkbenchFilter) {
  const params = new URLSearchParams({
    scope: filter.scope,
    owner: filter.owner,
    limit: String(filter.limit),
    offset: String(filter.offset),
  });
  if (filter.today) params.set("today", filter.today);
  if (filter.projectId) params.set("project_id", filter.projectId);
  if (filter.search?.trim()) params.set("q", filter.search.trim());
  // A filter change re-keys the list. Keep the previous rows and counts while
  // the new request runs, so switching filters never drops the page to a
  // skeleton. Only the same workspace and viewer may stand in.
  const viewerKey = workbenchKeys.viewer(wsId, userId);
  return queryOptions({
    queryKey: [...viewerKey, params.toString()] as const,
    enabled: !!wsId && !!userId,
    placeholderData: (previous: WorkbenchResponse | undefined, previousQuery) => {
      const key = previousQuery?.queryKey;
      return key && viewerKey.every((part, i) => key[i] === part)
        ? keepPreviousData(previous)
        : undefined;
    },
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnMount: "always",
    queryFn: async ({ signal }): Promise<WorkbenchResponse> => {
      const raw = await api.request(`/api/workspaces/${encodeURIComponent(wsId)}/workbench?${params}`, {
        signal,
      });
      const result = parseWithFallback<WorkbenchResponse | null>(raw, workbenchSchema, null, {
        endpoint: "GET /api/workspaces/{id}/workbench",
        sensitive: true,
      });
      // A malformed response must not clear a personal queue.
      if (!result) throw new Error("Invalid workbench response");
      return result;
    },
  });
}
