import { createHash } from "node:crypto";
import { z } from "zod";
import {
  OMAC_STAGES,
  stageForMulticaStatus,
  type ContractRecord,
  type ContractTask,
  type DaemonEvent,
  type StageId,
} from "../model.ts";
import type { BridgeConfig } from "./config.ts";
import { resolveMulticaAssignee } from "./config.ts";

const issueSchema = z
  .object({
    id: z.string().min(1),
    identifier: z.string().optional(),
    status: z.string().default("backlog"),
    status_category: z.string().optional(),
    revision: z.number().int().nonnegative().default(0),
  })
  .passthrough();
const commentSchema = z.object({ id: z.string().optional() }).passthrough();

export type MulticaIssue = z.infer<typeof issueSchema>;

export class MulticaApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MulticaApiError";
    this.status = status;
  }
}

export interface MulticaClientOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function contractComment(contract: ContractRecord, task: ContractTask): string {
  const acceptance = task.acceptance.map((criterion) => `- ${criterion.text}`);
  const dependencies = task.deps.length > 0 ? task.deps.map((dep) => `- ${dep}`) : ["- 无"];
  return [
    "<!-- omac:contract:v1 -->",
    `Contract: ${contract.id}`,
    `Task: ${task.id}`,
    `Role: ${task.role}`,
    "",
    "验收：",
    ...acceptance,
    "",
    "依赖：",
    ...dependencies,
  ].join("\n");
}

function creationOrder(tasks: ContractTask[]): ContractTask[] {
  const ordered: ContractTask[] = [];
  const added = new Set<string>();
  while (ordered.length < tasks.length) {
    const before = ordered.length;
    for (const task of tasks) {
      if (!added.has(task.id) && task.deps.every((dep) => added.has(dep))) {
        ordered.push(task);
        added.add(task.id);
      }
    }
    if (ordered.length === before) throw new Error("Contract task dependencies contain a cycle");
  }
  return ordered;
}

export class MulticaClient {
  readonly config: BridgeConfig;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: BridgeConfig, options: MulticaClientOptions = {}) {
    this.config = config;
    if (!config.multicaApiUrl || !config.multicaToken) {
      throw new Error("Multica API URL and token are required");
    }
    this.fetcher = options.fetch ?? fetch;
    this.timeoutMs = Math.min(options.timeoutMs ?? config.multicaTimeoutMs, 10_000);
  }

  private headers(idempotencyKey?: string): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.multicaToken}`,
      "Content-Type": "application/json",
    };
    if (this.config.multicaWorkspaceId) {
      headers["X-Workspace-ID"] = this.config.multicaWorkspaceId;
    } else if (this.config.multicaWorkspaceSlug) {
      headers["X-Workspace-Slug"] = this.config.multicaWorkspaceSlug;
    }
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    return headers;
  }

  private async request<T>(
    apiPath: string,
    schema: z.ZodType<T>,
    init: RequestInit = {},
    idempotencyKey?: string,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetcher(`${this.config.multicaApiUrl}${apiPath}`, {
        ...init,
        headers: { ...this.headers(idempotencyKey), ...(init.headers ?? {}) },
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 2_000);
        throw new MulticaApiError(response.status, `Multica ${response.status}: ${detail}`);
      }
      const body: unknown = await response.json();
      return schema.parse(body);
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`Multica request timed out: ${apiPath}`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  getIssue(issueId: string): Promise<MulticaIssue> {
    return this.request(`/api/issues/${encodeURIComponent(issueId)}`, issueSchema);
  }

  assignAgent(
    issueId: string,
    agentId: string,
    expectedRevision: number,
    idempotencyKey?: string,
  ): Promise<MulticaIssue> {
    return this.request(
      `/api/issues/${encodeURIComponent(issueId)}`,
      issueSchema,
      {
        method: "PUT",
        body: JSON.stringify({
          assignee_type: "agent",
          assignee_id: agentId,
          expected_revision: expectedRevision,
        }),
      },
      idempotencyKey,
    );
  }

  async createIssue(
    contract: ContractRecord,
    task: ContractTask,
    blockedBy: string[] = [],
    parentIssueId?: string,
    parentProjectId?: string,
  ): Promise<MulticaIssue> {
    const comment = contractComment(contract, task);
    const status = OMAC_STAGES.find((stage) => stage.id === task.stage)?.status ?? "backlog";
    const assigneeId = resolveMulticaAssignee(this.config, task.role);
    // Contract tasks belong to the requirement's project: the dispatched
    // project wins, then the parent requirement's own project, and only then
    // the bridge's configured fallback. They carry no requirement label, so
    // they never enter the requirement pool.
    const projectId = contract.projectId || parentProjectId || this.config.multicaProjectId;
    // An unblocked issue assigned at creation is enqueued by Multica right
    // away. A blocked issue must not run before its dependencies close, so it
    // is created unassigned and assigned in a second write; the assign update
    // is declined while blockers are open and the blocker wakeup runs it later.
    const assignOnCreate = Boolean(assigneeId) && blockedBy.length === 0;
    const issue = await this.request(
      "/api/issues",
      issueSchema,
      {
        method: "POST",
        body: JSON.stringify({
          title: task.title,
          description: `${contract.wish}\n\n${comment}`,
          status,
          priority: "medium",
          ...(projectId ? { project_id: projectId } : {}),
          ...(parentIssueId ? { parent_issue_id: parentIssueId } : {}),
          ...(assignOnCreate ? { assignee_type: "agent", assignee_id: assigneeId } : {}),
          blocked_by: blockedBy,
        }),
      },
      `omac:contract:v1:${contract.id}:${task.id}:issue`,
    );
    if (!assigneeId || assignOnCreate) return issue;
    return this.assignAgent(
      issue.id,
      assigneeId,
      issue.revision,
      `omac:contract:v1:${contract.id}:${task.id}:assignee`,
    );
  }

  createContractComment(contract: ContractRecord, task: ContractTask): Promise<unknown> {
    if (!task.issueId) return Promise.reject(new Error(`Task has no issue: ${task.id}`));
    const assigneeId = resolveMulticaAssignee(this.config, task.role);
    return this.request(
      `/api/issues/${encodeURIComponent(task.issueId)}/comments`,
      commentSchema,
      {
        method: "POST",
        body: JSON.stringify({
          content: contractComment(contract, task),
          type: "comment",
          // The contract comment repeats the issue description; it must not
          // start a second run beside the one the assignment already queued.
          ...(assigneeId ? { suppress_agent_ids: [assigneeId] } : {}),
        }),
      },
      `omac:contract:v1:${contract.id}:${task.id}:comment`,
    );
  }

  createEvidenceComment(
    contract: ContractRecord,
    task: ContractTask,
    event: Extract<DaemonEvent, { type: "stage" | "acceptance" }>,
  ): Promise<unknown> {
    if (!task.issueId) return Promise.reject(new Error(`Task has no issue: ${task.id}`));
    const details = event.type === "acceptance"
      ? [
          `Acceptance: ${event.index + 1} (${event.status})`,
          task.acceptance[event.index]?.text ?? "",
          "",
          "证据：",
          event.evidence ?? "无",
        ]
      : [`Stage: ${event.stage}`, "", "证据：", event.evidence ?? "无"];
    const content = [
      "<!-- omac:evidence:v1 -->",
      `Contract: ${contract.id}`,
      `Task: ${task.id}`,
      ...details,
    ].join("\n");
    const eventDigest = createHash("sha256").update(JSON.stringify(event)).digest("hex").slice(0, 24);
    return this.request(
      `/api/issues/${encodeURIComponent(task.issueId)}/comments`,
      commentSchema,
      {
        method: "POST",
        body: JSON.stringify({ content, type: "progress_update" }),
      },
      `omac:evidence:v1:${contract.id}:${task.id}:${eventDigest}`,
    );
  }

  async updateStage(
    issueId: string,
    stage: StageId,
    idempotencyKey = `omac:contract:v1:${issueId}:stage:${stage}`,
  ): Promise<MulticaIssue> {
    const current = await this.getIssue(issueId);
    const status = OMAC_STAGES.find((item) => item.id === stage)?.status ?? "backlog";
    return this.request(
      `/api/issues/${encodeURIComponent(issueId)}`,
      issueSchema,
      {
        method: "PUT",
        body: JSON.stringify({ status, expected_revision: current.revision }),
      },
      idempotencyKey,
    );
  }

  async readStage(issueId: string): Promise<StageId> {
    const issue = await this.getIssue(issueId);
    return stageForMulticaStatus(issue.status, issue.status_category);
  }

  async syncContract(
    input: ContractRecord,
    onProgress?: (contract: ContractRecord) => Promise<void>,
  ): Promise<ContractRecord> {
    const contract = structuredClone(input);
    let parentIssueId: string | undefined;
    let parentProjectId: string | undefined;
    if (contract.parentIssueId) {
      const parent = await this.getIssue(contract.parentIssueId);
      parentIssueId = parent.id;
      if (typeof parent.project_id === "string" && parent.project_id.trim()) {
        parentProjectId = parent.project_id.trim();
      }
      if (!contract.projectId && parentProjectId) {
        contract.projectId = parentProjectId;
      }
    }
    const issueIds = new Map<string, string>();
    for (const task of contract.tasks) {
      if (task.issueId) issueIds.set(task.id, task.issueId);
    }
    for (const orderedTask of creationOrder(contract.tasks)) {
      const task = contract.tasks.find((item) => item.id === orderedTask.id)!;
      if (!task.issueId) {
        const issue = await this.createIssue(
          contract,
          task,
          task.deps.map((dep) => issueIds.get(dep)).filter((id): id is string => Boolean(id)),
          parentIssueId,
          parentProjectId,
        );
        task.issueId = issue.id;
        task.issueIdentifier = issue.identifier;
        issueIds.set(task.id, issue.id);
        await onProgress?.(contract);
      }
      await this.createContractComment(contract, task);
      await onProgress?.(contract);
    }
    contract.sync = "synced";
    delete contract.syncError;
    return contract;
  }

  async refreshContract(input: ContractRecord): Promise<ContractRecord> {
    const unlinked = input.tasks.filter((task) => !task.issueId).map((task) => task.id);
    if (unlinked.length > 0) {
      throw new Error(`Cannot refresh unlinked tasks: ${unlinked.join(", ")}`);
    }
    const contract = structuredClone(input);
    for (const task of contract.tasks) {
      if (task.issueId) task.stage = await this.readStage(task.issueId);
    }
    contract.sync = "synced";
    delete contract.syncError;
    return contract;
  }
}
