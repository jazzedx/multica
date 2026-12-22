import { z } from "zod";
import { spawnRunner, type ExecResult, type ProcessRunner } from "./runner.ts";

export const multicaIssueSchema = z
  .object({
    id: z.string().min(1),
    identifier: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    status: z.string().default(""),
    status_category: z.string().optional(),
    assignee_id: z.string().nullable().optional(),
    assignee_type: z.string().nullable().optional(),
    parent_issue_id: z.string().nullable().optional(),
    blocked_by: z.array(z.unknown()).optional(),
    project_id: z.string().nullable().optional(),
    revision: z.number().optional(),
    updated_at: z.string().optional(),
  })
  .passthrough();

export interface MulticaIssue {
  id: string;
  identifier?: string;
  title?: string;
  description?: string;
  status: string;
  status_category?: string;
  assignee_id?: string | null;
  assignee_type?: string | null;
  parent_issue_id?: string | null;
  blocked_by: string[];
  project_id?: string | null;
  revision?: number;
  updated_at?: string;
}

export function normalizeMulticaIssue(raw: unknown): MulticaIssue {
  const parsed = multicaIssueSchema.parse(raw);
  const blockedBy = (parsed.blocked_by ?? [])
    .map((item) => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object" && "id" in item) {
        const id = (item as { id?: unknown }).id;
        return typeof id === "string" ? id : null;
      }
      return null;
    })
    .filter((id): id is string => Boolean(id));
  return {
    id: parsed.id,
    ...(parsed.identifier ? { identifier: parsed.identifier } : {}),
    ...(parsed.title ? { title: parsed.title } : {}),
    ...(parsed.description !== undefined ? { description: parsed.description } : {}),
    status: parsed.status,
    ...(parsed.status_category ? { status_category: parsed.status_category } : {}),
    ...(parsed.assignee_id !== undefined ? { assignee_id: parsed.assignee_id } : {}),
    ...(parsed.assignee_type !== undefined ? { assignee_type: parsed.assignee_type } : {}),
    ...(parsed.parent_issue_id !== undefined ? { parent_issue_id: parsed.parent_issue_id } : {}),
    blocked_by: blockedBy,
    ...(parsed.project_id !== undefined ? { project_id: parsed.project_id } : {}),
    ...(parsed.revision !== undefined ? { revision: parsed.revision } : {}),
    ...(parsed.updated_at ? { updated_at: parsed.updated_at } : {}),
  };
}

export class MulticaCliError extends Error {
  readonly exitCode: number;
  readonly stderr: string;

  constructor(message: string, exitCode: number, stderr = "") {
    super(message);
    this.name = "MulticaCliError";
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export interface MulticaCliOptions {
  bin?: string;
  workspaceId?: string;
  runner?: ProcessRunner;
  cwd?: string;
  timeoutMs?: number;
}

export interface WakeupRecord {
  id?: string;
  agent_id?: string | null;
  mode?: string | null;
  event_types?: string[];
  filter_actor_type?: string | null;
  filter_actor_id?: string | null;
  filter_comment_marker?: string | null;
  enabled?: boolean;
  disabled_at?: string | null;
  [key: string]: unknown;
}

export interface CommentOptions {
  parent?: string;
  idempotencyKey?: string;
}

export interface WakeupOptions {
  event?: string[];
  filterActorType?: "member" | "agent";
  filterActorId?: string;
  filterCommentMarker?: string;
  agentId?: string;
  parent?: string;
  instruction?: string;
  expiresIn?: string;
  mode?: "once" | "continuous";
  untilStatus?: string;
  untilChildrenDone?: boolean;
  stage?: number;
}

export interface IssueCreateOptions {
  title: string;
  description?: string;
  parent?: string;
  blockedBy?: string[];
  project?: string;
  status?: string;
  assigneeId?: string;
}

export interface IssueUpdateOptions {
  addBlockedBy?: string[];
  removeBlockedBy?: string[];
  noStart?: boolean;
}

const childrenResponseSchema = z
  .object({
    stages: z
      .array(z.object({ issues: z.array(z.unknown()).default([]) }).passthrough())
      .default([]),
    unstaged: z.array(z.unknown()).default([]),
  })
  .passthrough();

/**
 * Thin wrapper over the `multica` CLI. All platform interaction goes through
 * the CLI subprocess (never direct database access); tests inject `runner`.
 */
export class MulticaCli {
  readonly bin: string;
  private readonly workspaceId?: string;
  private readonly runner: ProcessRunner;
  private readonly cwd?: string;
  private readonly timeoutMs?: number;

  constructor(options: MulticaCliOptions = {}) {
    this.bin = options.bin ?? process.env.MULTICA_CLI_PATH ?? "multica";
    this.workspaceId = options.workspaceId;
    this.runner = options.runner ?? spawnRunner;
    this.cwd = options.cwd;
    this.timeoutMs = options.timeoutMs;
  }

  private async runRaw(args: string[], input?: string): Promise<ExecResult> {
    const fullArgs = [...args];
    if (this.workspaceId) fullArgs.push("--workspace-id", this.workspaceId);
    return this.runner(this.bin, fullArgs, {
      input,
      cwd: this.cwd,
      ...(this.timeoutMs !== undefined ? { timeoutMs: this.timeoutMs } : {}),
    });
  }

  private async runJson(args: string[], input?: string): Promise<unknown> {
    const result = await this.runRaw([...args, "--output", "json"], input);
    if (result.exitCode !== 0) {
      throw new MulticaCliError(
        `multica ${args.join(" ")} failed (${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 1000)}`,
        result.exitCode,
        result.stderr,
      );
    }
    const stdout = result.stdout.trim();
    if (!stdout) return null;
    try {
      return JSON.parse(stdout) as unknown;
    } catch {
      throw new MulticaCliError(`multica ${args.join(" ")} returned invalid JSON`, 1, result.stderr);
    }
  }

  async version(): Promise<ExecResult> {
    return this.runRaw(["--version"]);
  }

  async issueGet(id: string): Promise<MulticaIssue> {
    return normalizeMulticaIssue(await this.runJson(["issue", "get", id]));
  }

  async issueChildren(id: string): Promise<MulticaIssue[]> {
    const raw = await this.runJson(["issue", "children", id]);
    const parsed = childrenResponseSchema.parse(raw);
    const issues: unknown[] = [];
    for (const stage of parsed.stages) issues.push(...stage.issues);
    issues.push(...parsed.unstaged);
    return issues.map(normalizeMulticaIssue);
  }

  async issueList(filter: { project?: string; status?: string } = {}): Promise<MulticaIssue[]> {
    const issues: MulticaIssue[] = [];
    let offset: number | undefined;
    for (let page = 0; page < 50; page += 1) {
      const args = ["issue", "list"];
      if (filter.project) args.push("--project", filter.project);
      if (filter.status) args.push("--status", filter.status);
      if (offset !== undefined) args.push("--offset", String(offset));
      const raw = await this.runJson(args);
      if (Array.isArray(raw)) return raw.map(normalizeMulticaIssue);
      if (!raw || typeof raw !== "object") return issues;
      const wrapped = raw as { issues?: unknown; has_more?: unknown; offset?: unknown };
      const batch = Array.isArray(wrapped.issues) ? wrapped.issues : [];
      issues.push(...batch.map(normalizeMulticaIssue));
      if (wrapped.has_more === true && batch.length > 0) {
        offset =
          typeof wrapped.offset === "number"
            ? wrapped.offset + batch.length
            : issues.length;
        continue;
      }
      return issues;
    }
    return issues;
  }

  async issueWakeupList(issueId: string): Promise<WakeupRecord[]> {
    const raw = await this.runJson(["issue", "wakeup", "list", issueId]);
    if (Array.isArray(raw)) return raw.filter((item): item is WakeupRecord => Boolean(item && typeof item === "object"));
    if (raw && typeof raw === "object" && Array.isArray((raw as { wakeups?: unknown }).wakeups)) {
      return (raw as { wakeups: unknown[] }).wakeups.filter(
        (item): item is WakeupRecord => Boolean(item && typeof item === "object"),
      );
    }
    return [];
  }

  async issueStatus(id: string, status: string, options: { noStart?: boolean } = {}): Promise<unknown> {
    const args = ["issue", "status", id, status];
    if (options.noStart) args.push("--no-start");
    return this.runJson(args);
  }

  async issueAssign(id: string, agentId: string, options: { noStart?: boolean } = {}): Promise<unknown> {
    const args = ["issue", "assign", id, "--to-id", agentId];
    if (options.noStart) args.push("--no-start");
    return this.runJson(args);
  }

  async issueCommentAdd(id: string, content: string, options: CommentOptions = {}): Promise<unknown> {
    const args = ["issue", "comment", "add", id, "--content-stdin"];
    if (options.parent) args.push("--parent", options.parent);
    if (options.idempotencyKey) args.push("--idempotency-key", options.idempotencyKey);
    return this.runJson(args, content);
  }

  async issueWakeupCreate(issueId: string, options: WakeupOptions): Promise<unknown> {
    const args = ["issue", "wakeup", "create", issueId];
    if (options.event && options.event.length > 0) args.push("--event", options.event.join(","));
    if (options.filterActorType) args.push("--filter-actor-type", options.filterActorType);
    if (options.filterActorId) args.push("--filter-actor-id", options.filterActorId);
    if (options.filterCommentMarker) args.push("--filter-comment-marker", options.filterCommentMarker);
    if (options.agentId) args.push("--agent-id", options.agentId);
    if (options.parent) args.push("--parent", options.parent);
    if (options.instruction) args.push("--instruction", options.instruction);
    if (options.expiresIn) args.push("--expires-in", options.expiresIn);
    if (options.mode) args.push("--mode", options.mode);
    if (options.untilStatus) args.push("--until-status", options.untilStatus);
    if (options.untilChildrenDone) args.push("--until-children-done");
    if (options.stage !== undefined) args.push("--stage", String(options.stage));
    return this.runJson(args);
  }

  async issueWakeupDisable(issueId: string, wakeupId: string): Promise<unknown> {
    return this.runJson(["issue", "wakeup", "disable", issueId, wakeupId]);
  }

  async issueCreate(options: IssueCreateOptions): Promise<MulticaIssue> {
    const args = ["issue", "create", "--title", options.title];
    if (options.description !== undefined) args.push("--description-stdin");
    if (options.parent) args.push("--parent", options.parent);
    for (const dep of options.blockedBy ?? []) args.push("--blocked-by", dep);
    if (options.project) args.push("--project", options.project);
    if (options.status) args.push("--status", options.status);
    if (options.assigneeId) args.push("--assignee-id", options.assigneeId);
    const raw = await this.runJson(args, options.description);
    return normalizeMulticaIssue(raw);
  }

  async issueUpdate(id: string, options: IssueUpdateOptions): Promise<unknown> {
    const args = ["issue", "update", id];
    for (const dep of options.addBlockedBy ?? []) args.push("--blocked-by", dep);
    for (const dep of options.removeBlockedBy ?? []) args.push("--remove-blocked-by", dep);
    if (options.noStart) args.push("--no-start");
    return this.runJson(args);
  }
}

export interface MulticaPort {
  version?(): Promise<ExecResult>;
  issueGet(id: string): Promise<MulticaIssue>;
  issueChildren(id: string): Promise<MulticaIssue[]>;
  issueList(filter?: { project?: string; status?: string }): Promise<MulticaIssue[]>;
  issueWakeupList?(issueId: string): Promise<WakeupRecord[]>;
  issueStatus(id: string, status: string, options?: { noStart?: boolean }): Promise<unknown>;
  issueAssign(id: string, agentId: string, options?: { noStart?: boolean }): Promise<unknown>;
  issueCommentAdd(id: string, content: string, options?: CommentOptions): Promise<unknown>;
  issueWakeupCreate(issueId: string, options: WakeupOptions): Promise<unknown>;
  issueWakeupDisable?(issueId: string, wakeupId: string): Promise<unknown>;
  issueCreate(options: IssueCreateOptions): Promise<MulticaIssue>;
  issueUpdate(id: string, options: IssueUpdateOptions): Promise<unknown>;
}
