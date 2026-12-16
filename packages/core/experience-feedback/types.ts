import { z } from "zod";

export const ExperienceFeedbackPermissionsSchema = z.object({
  can_accept: z.boolean().catch(false),
  can_handover: z.boolean().catch(false),
  can_verify: z.boolean().catch(false),
});

export const ExperienceFeedbackListItemSchema = z.object({
  id: z.string(),
  display_id: z.string(),
  type_key: z.string(),
  title: z.string(),
  scene_key: z.string(),
  status: z.string(),
  updated_at: z.string(),
  reporter: z.object({ type: z.string(), id: z.string(), name: z.string().optional().catch(undefined) }).catch({
    type: "member",
    id: "",
  }),
  handler: z
    .object({ type: z.string(), id: z.string(), name: z.string().optional().catch(undefined) })
    .nullable()
    .catch(null),
  linked_issue: z
    .object({ id: z.string(), identifier: z.string() })
    .nullable()
    .catch(null),
  permissions: ExperienceFeedbackPermissionsSchema.catch({
    can_accept: false,
    can_handover: false,
    can_verify: false,
  }),
});

export type ExperienceFeedbackListItem = z.infer<typeof ExperienceFeedbackListItemSchema>;

export const ExperienceFeedbackListResponseSchema = z.object({
  items: z.array(z.unknown()).catch([]),
  total: z.number().catch(0),
  page: z.number().catch(1),
  page_size: z.number().catch(10),
});

export const ExperienceFeedbackSummarySchema = z.object({
  all: z.number().catch(0),
  accepted_bucket: z.number().catch(0),
  closed_bucket: z.number().catch(0),
  pending_for_admin: z.number().catch(0),
  needs_verify_for_reporter: z.number().catch(0),
});

export type ExperienceFeedbackSummary = z.infer<typeof ExperienceFeedbackSummarySchema>;

export const ExperienceFeedbackEventSchema = z.object({
  id: z.string(),
  kind: z.string(),
  actor_type: z.string(),
  actor_id: z.string(),
  actor_name: z.string().optional().catch(undefined),
  from_status: z.string().optional().catch(undefined),
  to_status: z.string().optional().catch(undefined),
  created_at: z.string(),
});

export const ExperienceFeedbackDetailSchema = ExperienceFeedbackListItemSchema.extend({
  body: z.string().catch(""),
  events: z.array(z.unknown()).catch([]),
});

export type ExperienceFeedbackDetail = z.infer<typeof ExperienceFeedbackListItemSchema> & {
  body: string;
  events: Array<z.infer<typeof ExperienceFeedbackEventSchema>>;
};

export const ExperienceFeedbackCommentSchema = z.object({
  id: z.string(),
  author_type: z.string(),
  author_id: z.string(),
  author_name: z.string().optional().catch(undefined),
  content: z.string(),
  created_at: z.string(),
});

export type ExperienceFeedbackComment = z.infer<typeof ExperienceFeedbackCommentSchema>;

export type ExperienceFeedbackViewFilter =
  | "all"
  | "mine_submitted"
  | "pending"
  | "needs_verify"
  | "open";