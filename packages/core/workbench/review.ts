import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api, parseWithFallback } from "../api";
import { IssueSchema } from "../api/schemas";
import type { Issue } from "../types";
import { workbenchKeys } from "./keys";

const revision = z.number().int().positive();
const id = z.string().min(1);
const instant = z.string().refine((stamp) => Number.isFinite(Date.parse(stamp)));
const target = z.object({ status: id, handoff: z.boolean() }).nullable();
const reviewSchema = z.object({
  recorded_steps: z.array(id).default([]),
  revision,
  approve: target,
  return: target,
  reply: z
    .object({
      id,
      revision,
      author_id: id,
      updated_at: instant,
      excerpt: z.string().min(1),
      truncated: z.boolean(),
    })
    .nullable(),
  history: z.array(
    z.object({
      id,
      reviewer_id: id,
      created_at: instant,
      decision: z.enum(["approve", "return"]),
      status: id,
      note: z.string().optional(),
    }),
  ),
});
export type IssueReview = z.output<typeof reviewSchema>;
export type ReviewIntent = IssueReview["history"][number]["decision"];
export type ReviewDecision = {
  decision: ReviewIntent;
  note: string;
  reply_id?: string;
  reply_revision?: number;
  handoff: boolean;
};

export function issueReviewOptions(
  wsId: string,
  userId: string,
  issueId: string,
  issueRevision: number | undefined,
) {
  return queryOptions({
    queryKey: [...workbenchKeys.viewer(wsId, userId), "review", issueId, issueRevision] as const,
    enabled: !!wsId && !!userId && !!issueId && !!issueRevision,
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
    queryFn: async ({ signal }): Promise<IssueReview> => {
      const raw = await api.request(`/api/issues/${encodeURIComponent(issueId)}/review`, { signal });
      const review = parseWithFallback<IssueReview | null>(raw, reviewSchema, null, {
        endpoint: "GET /api/issues/{id}/review",
        sensitive: true,
      });
      if (!review) throw new Error("Invalid review response");
      return review;
    },
  });
}

export async function submitIssueReview(
  issueId: string,
  decision: ReviewDecision,
  fields: {
    status?: string;
    expected_revision?: number;
    stop_previous_assignee_runs?: boolean;
    suppress_run?: boolean;
  },
): Promise<Issue> {
  if (!fields.status || !fields.expected_revision) throw new Error("Missing review target");
  const raw = await api.request(`/api/issues/${encodeURIComponent(issueId)}/review`, {
    method: "POST",
    body: JSON.stringify({
      ...decision,
      status: fields.status,
      expected_revision: fields.expected_revision,
      stop_previous_assignee_runs: fields.stop_previous_assignee_runs,
      suppress_run: fields.suppress_run,
    }),
  });
  const saved = parseWithFallback<Issue | null>(raw, IssueSchema, null, {
    endpoint: "POST /api/issues/{id}/review",
    sensitive: true,
  });
  if (!saved || saved.id !== issueId) throw new Error("Invalid review receipt");
  return saved;
}
