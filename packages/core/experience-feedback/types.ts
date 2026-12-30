import { z } from "zod";

export const ExperienceFeedbackPermissionsSchema = z.object({
  can_accept: z.boolean().catch(false),
  can_assign: z.boolean().catch(false),
  can_handover: z.boolean().catch(false),
  can_verify: z.boolean().catch(false),
  can_edit: z.boolean().catch(false),
  can_delete: z.boolean().catch(false),
  /** Link, add or remove tasks; only managers in the hub (or without a hub). */
  can_link: z.boolean().catch(false),
});

/** One status the workflow column may move this feedback to. */
export const ExperienceFeedbackTransitionSchema = z.object({
  to_status: z.string(),
  action: z.string(),
});

export type ExperienceFeedbackTransition = z.infer<typeof ExperienceFeedbackTransitionSchema>;

export const EXPERIENCE_FEEDBACK_EMPTY_PERMISSIONS = {
  can_accept: false,
  can_assign: false,
  can_handover: false,
  can_verify: false,
  can_edit: false,
  can_delete: false,
  can_link: false,
};

const feedbackIssueSchema = z.object({
  id: z.string(),
  identifier: z.string(),
  status: z.string().optional().catch(undefined),
  status_category: z.string().optional().catch(undefined),
  status_name: z.string().optional().catch(undefined),
  assignee_type: z.string().optional().catch(undefined),
  assignee_id: z.string().optional().catch(undefined),
  assignee_name: z.string().optional().catch(undefined),
  /** True when the task belongs to another workspace and opens read-only. */
  read_only: z.boolean().optional().catch(undefined),
});

export type ExperienceFeedbackLinkedIssue = z.infer<typeof feedbackIssueSchema>;

/** A file on a linked task, shown read-only outside the hub (VTX-452). */
const linkedIssueAttachmentSchema = z.object({
  id: z.string(),
  workspace_id: z.string().catch(""),
  issue_id: z.string().nullable().catch(null),
  comment_id: z.string().nullable().catch(null),
  chat_session_id: z.string().nullable().catch(null),
  chat_message_id: z.string().nullable().catch(null),
  uploader_type: z.string().catch(""),
  uploader_id: z.string().catch(""),
  filename: z.string().catch(""),
  url: z.string().catch(""),
  download_url: z.string().catch(""),
  markdown_url: z.string().catch(""),
  content_type: z.string().catch(""),
  size_bytes: z.number().catch(0),
  created_at: z.string().catch(""),
  width: z.number().optional().catch(undefined),
  height: z.number().optional().catch(undefined),
  thumbnail_url: z.string().optional().catch(undefined),
});

export type ExperienceFeedbackLinkedIssueAttachment = z.infer<
  typeof linkedIssueAttachmentSchema
>;

const linkedIssueActivitySchema = z.object({
  type: z.string().catch("activity"),
  id: z.string().catch(""),
  actor_type: z.string().catch(""),
  actor_id: z.string().catch(""),
  actor_name: z.string().optional().catch(undefined),
  created_at: z.string().catch(""),
  action: z.string().optional().catch(undefined),
  details: z.record(z.string(), z.unknown()).optional().catch(undefined),
  content: z.string().optional().catch(undefined),
  attachments: z.array(linkedIssueAttachmentSchema).catch([]),
  comment_type: z.string().optional().catch(undefined),
  coalesced_count: z.number().optional().catch(undefined),
});

export type ExperienceFeedbackLinkedIssueActivity = z.infer<
  typeof linkedIssueActivitySchema
>;

/** Read-only detail of a linked task from another workspace (VTX-452). */
export const ExperienceFeedbackLinkedIssueDetailSchema = z.object({
  id: z.string(),
  identifier: z.string().catch(""),
  title: z.string().catch(""),
  description: z.string().catch(""),
  status: z.string().catch(""),
  status_category: z.string().optional().catch(undefined),
  status_name: z.string().optional().catch(undefined),
  priority: z.string().catch(""),
  assignee_type: z.string().optional().catch(undefined),
  assignee_id: z.string().optional().catch(undefined),
  assignee_name: z.string().optional().catch(undefined),
  creator_type: z.string().optional().catch(undefined),
  creator_id: z.string().optional().catch(undefined),
  creator_name: z.string().optional().catch(undefined),
  start_date: z.string().optional().catch(undefined),
  due_date: z.string().optional().catch(undefined),
  created_at: z.string().catch(""),
  updated_at: z.string().catch(""),
  labels: z
    .array(
      z.object({
        id: z.string().catch(""),
        name: z.string().catch(""),
        color: z.string().catch(""),
      }),
    )
    .catch([]),
  /** Files on the task description, so inline images and cards render. */
  attachments: z.array(linkedIssueAttachmentSchema).catch([]),
  /** The task's read-only timeline: comments and system events, oldest first. */
  activity: z.array(linkedIssueActivitySchema).catch([]),
  /** Display names for actors referenced by activity text, keyed "type:id". */
  actor_names: z.record(z.string(), z.string()).catch({}),
  /** Display names for custom status keys referenced by activity text. */
  status_names: z.record(z.string(), z.string()).catch({}),
  read_only: z.boolean().catch(true),
});

export type ExperienceFeedbackLinkedIssueDetail = z.infer<
  typeof ExperienceFeedbackLinkedIssueDetailSchema
>;

export const ExperienceFeedbackListItemSchema = z.object({
  id: z.string(),
  display_id: z.string(),
  type_key: z.string(),
  title: z.string(),
  scene_key: z.string(),
  status: z.string(),
  created_at: z.string().catch(""),
  updated_at: z.string(),
  /** When it entered its current status; absent when unknown or on older servers. */
  status_changed_at: z.string().optional().catch(undefined),
  reporter: z.object({ type: z.string(), id: z.string(), name: z.string().optional().catch(undefined) }).catch({
    type: "member",
    id: "",
  }),
  handler: z
    .object({ type: z.string(), id: z.string(), name: z.string().optional().catch(undefined) })
    .nullable()
    .catch(null),
  linked_issue: feedbackIssueSchema.nullable().catch(null),
  linked_issues: z.array(feedbackIssueSchema).optional().catch(undefined),
  source_workspace: z
    .object({ id: z.string(), name: z.string().catch(""), slug: z.string().catch("") })
    .nullable()
    .optional()
    .catch(null),
  url: z.string().optional().catch(undefined),
  comment_count: z.number().optional().catch(undefined),
  permissions: ExperienceFeedbackPermissionsSchema.catch(EXPERIENCE_FEEDBACK_EMPTY_PERMISSIONS),
  transitions: z.array(z.unknown()).catch([]),
});

export type ExperienceFeedbackListItem = Omit<
  z.infer<typeof ExperienceFeedbackListItemSchema>,
  "transitions"
> & {
  transitions: ExperienceFeedbackTransition[];
};

export const ExperienceFeedbackListResponseSchema = z.object({
  items: z.array(z.unknown()).catch([]),
  total: z.number().catch(0),
  page: z.number().catch(1),
  page_size: z.number().catch(20),
});

export const ExperienceFeedbackSourceSchema = z.object({
  workspace_id: z.string(),
  name: z.string().catch(""),
  slug: z.string().catch(""),
  count: z.number().catch(0),
});

export type ExperienceFeedbackSource = z.infer<typeof ExperienceFeedbackSourceSchema>;

export const ExperienceFeedbackSummarySchema = z.object({
  all: z.number().catch(0),
  accepted_bucket: z.number().catch(0),
  closed_bucket: z.number().catch(0),
  pending_for_admin: z.number().catch(0),
  needs_verify_for_reporter: z.number().catch(0),
  sources: z.array(ExperienceFeedbackSourceSchema).catch([]),
  /** Server decision: may the viewer use the 待受理 intake queue. */
  can_manage: z.boolean().catch(false),
  /** Set for a hub member browsing from another workspace: manage there. */
  hub_workspace_slug: z.string().optional().catch(undefined),
  /** Server decision: refresh periodically, change events miss some rows here. */
  poll_changes: z.boolean().catch(false),
});

export type ExperienceFeedbackSummary = z.infer<typeof ExperienceFeedbackSummarySchema>;

/** Someone who reported feedback the viewer can see (submitter filter). */
export const ExperienceFeedbackReporterSchema = z.object({
  id: z.string(),
  name: z.string().catch(""),
});

export type ExperienceFeedbackReporter = z.infer<typeof ExperienceFeedbackReporterSchema>;

export const ExperienceFeedbackEventHandlerSchema = z.object({
  type: z.string().catch(""),
  id: z.string().catch(""),
  name: z.string().optional().catch(undefined),
});

export type ExperienceFeedbackEventHandler = z.infer<typeof ExperienceFeedbackEventHandlerSchema>;

export const ExperienceFeedbackEventChangeSchema = z.object({
  field: z.string().catch(""),
  from: z.string().catch(""),
  to: z.string().catch(""),
});

export type ExperienceFeedbackEventChange = z.infer<typeof ExperienceFeedbackEventChangeSchema>;

export const ExperienceFeedbackEventIssueSchema = z.object({
  id: z.string().catch(""),
  identifier: z.string().optional().catch(undefined),
});

export type ExperienceFeedbackEventIssue = z.infer<typeof ExperienceFeedbackEventIssueSchema>;

/**
 * What the viewer may know about the task on one side of an event:
 * "unavailable" covers both a hidden and a deleted task. Absent when the event
 * did not record that side, on older servers, and for unknown values.
 */
export const ExperienceFeedbackEventIssueStateSchema = z
  .enum(["none", "unavailable", "visible"])
  .optional()
  .catch(undefined);

export const ExperienceFeedbackEventAttachmentSchema = z.object({
  id: z.string().catch(""),
  filename: z.string().catch(""),
});

export type ExperienceFeedbackEventAttachment = z.infer<typeof ExperienceFeedbackEventAttachmentSchema>;

export const ExperienceFeedbackEventInitialSchema = z.object({
  status: z.string().optional().catch(undefined),
  handler: ExperienceFeedbackEventHandlerSchema.nullable().optional().catch(undefined),
  title: z.string().optional().catch(undefined),
  type_key: z.string().optional().catch(undefined),
  scene_key: z.string().optional().catch(undefined),
});

export type ExperienceFeedbackEventInitial = z.infer<typeof ExperienceFeedbackEventInitialSchema>;

export const ExperienceFeedbackEventSchema = z.object({
  id: z.string(),
  kind: z.string(),
  actor_type: z.string(),
  actor_id: z.string(),
  actor_name: z.string().optional().catch(undefined),
  from_status: z.string().optional().catch(undefined),
  to_status: z.string().optional().catch(undefined),
  // What the actor did; older servers omit it.
  action: z.string().optional().catch(undefined),
  /** Handler before/after; absent on older servers and non-assignment events. */
  handler_change: z
    .object({
      from: ExperienceFeedbackEventHandlerSchema.nullable().optional().catch(null),
      to: ExperienceFeedbackEventHandlerSchema.nullable().optional().catch(null),
    })
    .optional()
    .catch(undefined),
  /** Field diffs recorded by content edits. */
  changes: z.array(ExperienceFeedbackEventChangeSchema).optional().catch(undefined),
  from_issue: ExperienceFeedbackEventIssueSchema.nullable().optional().catch(undefined),
  to_issue: ExperienceFeedbackEventIssueSchema.nullable().optional().catch(undefined),
  from_issue_state: ExperienceFeedbackEventIssueStateSchema,
  to_issue_state: ExperienceFeedbackEventIssueStateSchema,
  attachment: ExperienceFeedbackEventAttachmentSchema.nullable().optional().catch(undefined),
  /** Initial values for the submission event. */
  initial: ExperienceFeedbackEventInitialSchema.nullable().optional().catch(undefined),
  created_at: z.string(),
});

export const ExperienceFeedbackSourceIssueSchema = z.object({
  id: z.string().min(1),
  identifier: z.string().min(1),
  workspace_slug: z.string().min(1),
});

export const ExperienceFeedbackAttachmentSchema = z.object({
  can_remove: z.boolean().optional().catch(false),
  id: z.string(),
  filename: z.string(),
  content_type: z.string().catch(""),
  size_bytes: z.number().catch(0),
  url: z.string().catch(""),
  created_at: z.string().catch(""),
});

export type ExperienceFeedbackAttachment = z.infer<typeof ExperienceFeedbackAttachmentSchema>;

export const ExperienceFeedbackDetailSchema = ExperienceFeedbackListItemSchema.extend({
  body: z.string().catch(""),
  events: z.array(z.unknown()).catch([]),
  source_issues: z.array(z.unknown()).catch([]),
  attachments: z.array(z.unknown()).catch([]),
});

export type ExperienceFeedbackDetail = ExperienceFeedbackListItem & {
  body: string;
  events: Array<z.infer<typeof ExperienceFeedbackEventSchema>>;
  source_issues?: Array<z.infer<typeof ExperienceFeedbackSourceIssueSchema>>;
  attachments: ExperienceFeedbackAttachment[];
};

/**
 * An image posted with a feedback comment (VTX-549). The server omits the
 * field on plain text comments, so an older server and a text comment both
 * read as an empty list.
 */
export const ExperienceFeedbackCommentAttachmentSchema = z.object({
  id: z.string(),
  workspace_id: z.string().catch(""),
  issue_id: z.string().nullable().catch(null),
  comment_id: z.string().nullable().catch(null),
  chat_session_id: z.string().nullable().catch(null),
  chat_message_id: z.string().nullable().catch(null),
  uploader_type: z.string().catch(""),
  uploader_id: z.string().catch(""),
  filename: z.string().catch(""),
  url: z.string().catch(""),
  download_url: z.string().catch(""),
  markdown_url: z.string().catch(""),
  content_type: z.string().catch(""),
  size_bytes: z.number().catch(0),
  created_at: z.string().catch(""),
  width: z.number().optional().catch(undefined),
  height: z.number().optional().catch(undefined),
  thumbnail_url: z.string().optional().catch(undefined),
}).loose();

export type ExperienceFeedbackCommentAttachment = z.infer<
  typeof ExperienceFeedbackCommentAttachmentSchema
>;

export const ExperienceFeedbackCommentSchema = z.object({
  id: z.string(),
  author_type: z.string(),
  author_id: z.string(),
  author_name: z.string().optional().catch(undefined),
  content: z.string(),
  created_at: z.string(),
  attachments: z
    .array(ExperienceFeedbackCommentAttachmentSchema)
    .catch([])
    .default([]),
});

export type ExperienceFeedbackComment = z.infer<typeof ExperienceFeedbackCommentSchema>;

export type ExperienceFeedbackViewFilter =
  | "all"
  | "mine_submitted"
  | "pending"
  | "needs_verify"
  | "closed"
  | "open";