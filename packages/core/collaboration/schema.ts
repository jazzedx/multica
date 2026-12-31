import { z } from "zod";

// The collaboration snapshot the boards and a squad's run graph are drawn
// from. Statuses and kinds stay plain strings so a value this client has never
// heard of still parses; the pictures draw what they do not know as neutral.

const nullable = <T extends z.ZodType>(schema: T) =>
  schema.nullable().optional().transform((value) => value ?? null);

const CollaborationIssueSchema = z
  .object({
    id: z.string(),
    identifier: z.string(),
    title: z.string().default(""),
    description: z.string().default(""),
    status: z.string().default(""),
    status_category: z.string().default(""),
    assignee_type: nullable(z.string()),
    assignee_id: nullable(z.string()),
    parent_issue_id: nullable(z.string()),
    project_id: nullable(z.string()),
    root_issue_id: z.string().default(""),
    creator_type: z.string().default(""),
    creator_id: nullable(z.string()),
    requester_id: nullable(z.string()),
    blocked_by: z.array(z.string()).default([]),
    blocked_count: z.number().default(0),
    created_at: z.string().default(""),
    updated_at: z.string().default(""),
    completed_at: nullable(z.string()),
  })
  .loose()
  // An older server that names no root makes every issue the top of its own tree.
  .transform((issue) => ({ ...issue, root_issue_id: issue.root_issue_id || issue.id }));

const CollaborationRunSourceSchema = z
  .object({
    task_id: z.string(),
    agent_id: z.string(),
    // Left undefined when an older server does not send it: "not said" is
    // not the same as null, "outside any squad".
    squad_id: z.string().nullable().optional(),
    via: z.string().default(""),
    comment_id: nullable(z.string()),
  })
  .loose();

const CollaborationRunSchema = z
  .object({
    id: z.string(),
    agent_id: z.string(),
    squad_id: nullable(z.string()),
    restricted: z.boolean().default(false),
    runtime_id: z.string().default(""),
    issue_id: z.string().default(""),
    status: z.string().default(""),
    is_leader_task: z.boolean().default(false),
    sources: z.array(CollaborationRunSourceSchema).default([]),
    trigger_author_type: nullable(z.string()),
    trigger_author_id: nullable(z.string()),
    retry_of_task_id: nullable(z.string()),
    rerun_of_task_id: nullable(z.string()),
    originator_user_id: nullable(z.string()),
    accountable_user_id: nullable(z.string()),
    created_at: z.string().default(""),
    started_at: nullable(z.string()),
    completed_at: nullable(z.string()),
    failure_reason: nullable(z.string()),
    // Set when an admin cleared the run's log; absent from older servers.
    transcript_purged_at: nullable(z.string()),
    transcript_purged_by: z.string().default(""),
    tool_calls: z.number().default(0),
    last_tool: nullable(z.string()),
    last_tool_seq: z.number().default(0),
  })
  .loose();

const CollaborationUnattachedSchema = z
  .object({
    agent_id: z.string(),
    kind: z.string().default("other"),
    runs: z.number().default(0),
    in_flight: z.number().default(0),
    failed: z.number().default(0),
  })
  .loose();

const CollaborationIssueDurationSchema = z
  .object({
    agent_ms: z.number().default(0),
    human_ms: z.number().default(0),
    runtime_ms: z.number().default(0),
    queue_ms: z.number().default(0),
  })
  .loose();

const CollaborationIssueSpanSchema = z
  .object({
    started_at: z.string().default(""),
    ended_at: z.string().default(""),
    duration_ms: z.number().default(0),
    in_progress: z.boolean().default(false),
  })
  .loose();

const CollaborationIssueStageSchema = z
  .object({
    status_key: z.string().default(""),
    entered_at: z.string().default(""),
    left_at: nullable(z.string()),
    duration_ms: z.number().default(0),
    agent_ms: z.number().default(0),
    human_ms: z.number().default(0),
    runtime_ms: z.number().default(0),
    queue_ms: z.number().default(0),
    visits: z.number().default(1),
    in_progress: z.boolean().default(false),
    spans: z.array(CollaborationIssueSpanSchema).default([]),
  })
  .loose();

export const CollaborationSchema = z
  .object({
    window_hours: z.number().default(24),
    generated_at: z.string().default(""),
    issues: z.array(CollaborationIssueSchema),
    runs: z.array(CollaborationRunSchema),
    unattached: z.array(CollaborationUnattachedSchema).default([]),
    issue_durations: z.record(z.string(), CollaborationIssueDurationSchema).default({}),
    issue_stages: z.record(z.string(), z.array(CollaborationIssueStageSchema)).default({}),
    truncated: z.boolean().default(false),
  })
  .loose();

export interface CollaborationIssue {
  id: string;
  identifier: string;
  title: string;
  /** The issue's body text; absent from an older server, which parses as "". */
  description?: string;
  status: string;
  status_category: string;
  assignee_type: string | null;
  assignee_id: string | null;
  parent_issue_id: string | null;
  project_id?: string | null;
  /**
   * The top of this issue's tree as the viewer sees it: the topmost ancestor
   * they may see, or the issue itself.
   */
  root_issue_id: string;
  creator_type: string;
  creator_id: string | null;
  /**
   * The person behind the issue's first run ever; null when it has never run
   * or nobody was behind that run. Read from the issue's whole history, so it
   * does not change with the time window.
   */
  requester_id: string | null;
  /** Blockers that are themselves in the snapshot. */
  blocked_by: string[];
  /** Every open blocker, in the snapshot or not. */
  blocked_count: number;
  created_at: string;
  updated_at: string;
  /**
   * The last time the issue entered a done-category status; null when its
   * recorded history never did. Absent from an older server, which parses as null.
   */
  completed_at?: string | null;
}

/** One run that caused another. */
export interface CollaborationRunSource {
  task_id: string;
  agent_id: string;
  /**
   * The squad the upstream run was for: null outside any squad, undefined
   * when the server did not say. It matters when the upstream is older than
   * the snapshot, and nothing else says where the work came from.
   */
  squad_id?: string | null;
  /**
   * `trigger` for the comment that started the run, `coalesced` for an earlier
   * comment folded into it while it waited, `delegated` when no comment names
   * the upstream. Plain string: a kind this client does not know is still an
   * upstream.
   */
  via: string;
  comment_id: string | null;
}

export interface CollaborationRun {
  id: string;
  agent_id: string;
  /** The squad the run is attributed to; null for work outside any squad. */
  squad_id: string | null;
  /**
   * A run on an issue in a project the viewer cannot see. It keeps its place
   * in the chain; `issue_id`, `runtime_id`, the people and the tool fields
   * are empty.
   */
  restricted: boolean;
  /** Empty on a restricted run. */
  runtime_id: string;
  /** Empty on a restricted run. */
  issue_id: string;
  status: string;
  is_leader_task: boolean;
  /** The runs that caused this one; empty when a person or the assignment did. */
  sources: CollaborationRunSource[];
  trigger_author_type: string | null;
  trigger_author_id: string | null;
  retry_of_task_id: string | null;
  rerun_of_task_id: string | null;
  /**
   * The person at the top of the chain that led to this run; null when nobody
   * is. A queued run that absorbs a later comment takes that comment's
   * people, so read them from the run a chain starts at.
   */
  originator_user_id: string | null;
  accountable_user_id: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  failure_reason: string | null;
  /** When an admin cleared the run's log, and who; unset on a run nobody cleared. */
  transcript_purged_at?: string | null;
  transcript_purged_by?: string;
  /** As of the snapshot, for a run in flight; zero once it has finished. */
  tool_calls: number;
  last_tool: string | null;
  /** `seq` of `last_tool`. */
  last_tool_seq: number;
}

/** Runs of one agent that belong to no issue. A squad's snapshot has none. */
export interface CollaborationUnattachedRuns {
  agent_id: string;
  /** `chat`, `autopilot` or `other`; plain string so a new kind still counts. */
  kind: string;
  runs: number;
  in_flight: number;
  failed: number;
}

/** Task-board stats: agent work, human confirm wait, runtime wait, queue. */
export interface CollaborationIssueDuration {
  agent_ms: number;
  human_ms: number;
  runtime_ms: number;
  queue_ms: number;
}

/**
 * Time one issue spent in one status it visited. A status the issue is still
 * in has no `left_at` and counts up to the snapshot. The four reason bands
 * split the same time by what was happening.
 */
export interface CollaborationIssueSpan {
  started_at: string;
  ended_at: string;
  duration_ms: number;
  in_progress: boolean;
}

export interface CollaborationIssueStage {
  status_key: string;
  entered_at: string;
  left_at: string | null;
  duration_ms: number;
  agent_ms: number;
  human_ms: number;
  runtime_ms: number;
  queue_ms: number;
  visits: number;
  in_progress: boolean;
  /** Each continuous visit's calendar interval; absent from an older server. */
  spans?: CollaborationIssueSpan[];
}

export interface Collaboration {
  window_hours: number;
  generated_at: string;
  issues: CollaborationIssue[];
  runs: CollaborationRun[];
  unattached: CollaborationUnattachedRuns[];
  /** Per-issue duration bands for board stats; empty when omitted by an older server. */
  issue_durations: Record<string, CollaborationIssueDuration>;
  /** Per-issue per-status durations; empty when omitted by an older server. */
  issue_stages?: Record<string, CollaborationIssueStage[]>;
  /** A server cap dropped runs or issues. */
  truncated: boolean;
}
