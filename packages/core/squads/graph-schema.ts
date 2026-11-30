import { z } from "zod";

// The snapshot a squad's run graph is drawn from. Statuses stay plain strings
// so a status this client has never heard of still parses; the graph draws
// what it does not know as neutral.

const nullable = <T extends z.ZodType>(schema: T) =>
  schema.nullable().optional().transform((value) => value ?? null);

const SquadGraphIssueSchema = z
  .object({
    id: z.string(),
    identifier: z.string(),
    title: z.string().default(""),
    status: z.string().default(""),
    status_category: z.string().default(""),
    assignee_type: nullable(z.string()),
    assignee_id: nullable(z.string()),
    parent_issue_id: nullable(z.string()),
    creator_type: z.string().default(""),
    creator_id: nullable(z.string()),
    assigned_to_squad: z.boolean().default(false),
    blocked_by: z.array(z.string()).default([]),
    blocked_count: z.number().default(0),
    updated_at: z.string().default(""),
  })
  .loose();

const SquadGraphRunSourceSchema = z
  .object({
    task_id: z.string(),
    agent_id: z.string(),
    via: z.string().default(""),
    comment_id: nullable(z.string()),
  })
  .loose();

const SquadGraphRunSchema = z
  .object({
    id: z.string(),
    agent_id: z.string(),
    restricted: z.boolean().default(false),
    runtime_id: z.string().default(""),
    issue_id: z.string().default(""),
    status: z.string().default(""),
    is_leader_task: z.boolean().default(false),
    sources: z.array(SquadGraphRunSourceSchema).default([]),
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
    tool_calls: z.number().default(0),
    last_tool: nullable(z.string()),
    last_tool_seq: z.number().default(0),
  })
  .loose();

export const SquadGraphSchema = z
  .object({
    squad_id: z.string(),
    window_hours: z.number().default(24),
    generated_at: z.string().default(""),
    issues: z.array(SquadGraphIssueSchema).default([]),
    runs: z.array(SquadGraphRunSchema).default([]),
    truncated: z.boolean().default(false),
  })
  .loose();

export interface SquadGraphIssue {
  id: string;
  identifier: string;
  title: string;
  status: string;
  status_category: string;
  assignee_type: string | null;
  assignee_id: string | null;
  parent_issue_id: string | null;
  creator_type: string;
  creator_id: string | null;
  /** The squad's own intake, as opposed to an issue its agents were pulled into. */
  assigned_to_squad: boolean;
  /** Blockers that are themselves on the graph. */
  blocked_by: string[];
  /** Every open blocker, on the graph or not. */
  blocked_count: number;
  updated_at: string;
}

/** One run that caused another. */
export interface SquadGraphRunSource {
  task_id: string;
  agent_id: string;
  /**
   * `trigger` for the comment that started the run, `coalesced` for an earlier
   * comment folded into it while it waited, `delegated` when no comment names
   * the upstream. Plain string: a kind this client does not know is still an
   * upstream.
   */
  via: string;
  comment_id: string | null;
}

export interface SquadGraphRun {
  id: string;
  agent_id: string;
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
  sources: SquadGraphRunSource[];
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
  /** Counted while the run is in flight; zero once it has finished. */
  tool_calls: number;
  last_tool: string | null;
  /** `seq` of `last_tool`; streamed frames at or below it are already counted. */
  last_tool_seq: number;
}

export interface SquadGraph {
  squad_id: string;
  window_hours: number;
  generated_at: string;
  issues: SquadGraphIssue[];
  runs: SquadGraphRun[];
  /** A server cap dropped runs or backlog issues. */
  truncated: boolean;
}
