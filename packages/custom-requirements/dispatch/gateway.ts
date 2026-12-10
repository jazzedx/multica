import type { AgentTask, CreateIssueRequest, IssuePriority, IssueStatusCategory } from "@multica/core/types";

/**
 * Platform seam of the Multica dispatch adapter (MULT-32).
 *
 * The adapter talks to Multica only through this gateway, so the orchestration
 * (dedupe, reconcile, stale-step refusal, fact collection) is tested against a
 * fake and never against a live workspace. `createCoreApiGateway` is the one
 * implementation that reaches the real API client.
 */

/** The issue fields the adapter reads or writes. */
export interface DispatchIssueLike {
  id: string;
  title: string;
  description: string | null;
  status: string;
  status_category?: IssueStatusCategory | null;
  priority?: IssuePriority;
  parent_issue_id?: string | null;
  project_id?: string | null;
}

/** One comment of an issue, oldest first. */
export interface DispatchCommentLike {
  content?: string | null;
  created_at: string;
}

/** A workspace member: the member row id and the user behind it. */
export interface DispatchMemberLike {
  /** The workspace member row id. */
  id: string;
  /**
   * The user id. Multica stores a member assignee as the user id
   * (`validateAssigneePair` looks the member up by user), so this is what an
   * issue's `assignee_id` holds.
   */
  user_id: string;
}

export interface DispatchAgentLike {
  id: string;
  name?: string;
  archived_at?: string | null;
  /** False exactly when the agent has no runtime. */
  runtime_bound?: boolean;
}

export interface DispatchSquadLike {
  id: string;
  leader_id: string;
  archived_at?: string | null;
}

export interface MulticaDispatchGateway {
  getIssue(issueId: string): Promise<DispatchIssueLike>;
  listComments(issueId: string): Promise<DispatchCommentLike[]>;
  listChildren(parentIssueId: string): Promise<DispatchIssueLike[]>;
  /** Every run of one issue. */
  listRuns(issueId: string): Promise<AgentTask[]>;
  createIssue(request: CreateIssueRequest): Promise<DispatchIssueLike>;
  addComment(issueId: string, content: string): Promise<void>;
  listMembers(): Promise<DispatchMemberLike[]>;
  listAgents(): Promise<DispatchAgentLike[]>;
  listSquads(): Promise<DispatchSquadLike[]>;
}

/**
 * A failed gateway call. `status` is the HTTP status; it is absent when the
 * call never got an answer (network error, timeout, malformed body).
 */
export interface GatewayFailure {
  status?: number;
  message: string;
}

export function isGatewayFailure(error: unknown): error is GatewayFailure {
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { message?: unknown }).message === "string"
  );
}

/** True when the platform answered and refused; false when the outcome is unclear. */
export function isDefiniteRefusal(error: unknown): boolean {
  const status = isGatewayFailure(error) ? error.status : undefined;
  return typeof status === "number" && status >= 400 && status < 500;
}
