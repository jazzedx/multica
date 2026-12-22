import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultConfig, type PipelineConfig } from "./config.ts";
import { createPipelineDeps, type PipelineDeps } from "./engine.ts";
import type {
  CommentOptions,
  IssueCreateOptions,
  IssueUpdateOptions,
  MulticaIssue,
  MulticaPort,
  WakeupOptions,
  WakeupRecord,
} from "./multica-cli.ts";
import { MemoryStateStore } from "./state-branch.ts";
import type { ExecResult } from "./runner.ts";

export const PIPELINE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.join(PIPELINE_DIR, "fixtures");
export const REPO_ROOT = path.resolve(PIPELINE_DIR, "../../../..");

export async function readFixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(path.join(FIXTURES_DIR, `${name}.json`), "utf8")) as unknown;
}

export function makeIssue(id: string, overrides: Partial<MulticaIssue> = {}): MulticaIssue {
  return {
    id,
    identifier: `T-${id}`,
    title: `Issue ${id}`,
    status: "todo",
    blocked_by: [],
    assignee_id: null,
    assignee_type: null,
    parent_issue_id: null,
    revision: 1,
    ...overrides,
  };
}

export interface RecordedCall {
  method: string;
  args: unknown[];
}

export class FakeMultica implements MulticaPort {
  readonly issues = new Map<string, MulticaIssue>();
  readonly childrenMap = new Map<string, string[]>();
  readonly calls: RecordedCall[] = [];
  readonly assignCalls: Array<{ id: string; agentId: string; options?: { noStart?: boolean } }> = [];
  readonly statusCalls: Array<{ id: string; status: string; options?: { noStart?: boolean } }> = [];
  readonly comments: Array<{ id: string; content: string; options?: CommentOptions }> = [];
  readonly wakeups: Array<{ id: string; options: WakeupOptions }> = [];
  readonly wakeupRecords = new Map<string, WakeupRecord[]>();
  readonly createCalls: IssueCreateOptions[] = [];
  readonly updateCalls: Array<{ id: string; options: IssueUpdateOptions }> = [];
  versionResult: ExecResult = { stdout: "multica 1.0.0", stderr: "", exitCode: 0 };

  addIssue(issue: MulticaIssue, parentId?: string): void {
    this.issues.set(issue.id, structuredClone(issue));
    if (parentId) {
      const list = this.childrenMap.get(parentId) ?? [];
      list.push(issue.id);
      this.childrenMap.set(parentId, list);
    }
  }

  setStatus(id: string, status: string): void {
    const issue = this.issues.get(id);
    if (issue) issue.status = status;
  }

  async version(): Promise<ExecResult> {
    return this.versionResult;
  }

  async issueGet(id: string): Promise<MulticaIssue> {
    this.calls.push({ method: "issueGet", args: [id] });
    const issue = this.issues.get(id);
    if (!issue) throw new Error(`Issue not found: ${id}`);
    return structuredClone(issue);
  }

  async issueChildren(id: string): Promise<MulticaIssue[]> {
    this.calls.push({ method: "issueChildren", args: [id] });
    return (this.childrenMap.get(id) ?? []).map((childId) => {
      const child = this.issues.get(childId);
      if (!child) throw new Error(`Child issue not found: ${childId}`);
      return structuredClone(child);
    });
  }

  async issueList(): Promise<MulticaIssue[]> {
    this.calls.push({ method: "issueList", args: [] });
    return [...this.issues.values()].map((issue) => structuredClone(issue));
  }

  async issueStatus(
    id: string,
    status: string,
    options?: { noStart?: boolean },
  ): Promise<unknown> {
    this.calls.push({ method: "issueStatus", args: [id, status, options] });
    this.statusCalls.push({ id, status, ...(options ? { options } : {}) });
    const issue = this.issues.get(id);
    if (issue) issue.status = status;
    return { ok: true };
  }

  async issueAssign(
    id: string,
    agentId: string,
    options?: { noStart?: boolean },
  ): Promise<unknown> {
    this.calls.push({ method: "issueAssign", args: [id, agentId, options] });
    this.assignCalls.push({ id, agentId, ...(options ? { options } : {}) });
    const issue = this.issues.get(id);
    if (issue) {
      issue.assignee_id = agentId;
      issue.assignee_type = "agent";
    }
    return { ok: true };
  }

  async issueCommentAdd(id: string, content: string, options?: CommentOptions): Promise<unknown> {
    this.calls.push({ method: "issueCommentAdd", args: [id, content, options] });
    this.comments.push({ id, content, ...(options ? { options } : {}) });
    return { id: `comment-${this.comments.length}` };
  }

  async issueWakeupCreate(issueId: string, options: WakeupOptions): Promise<unknown> {
    this.calls.push({ method: "issueWakeupCreate", args: [issueId, options] });
    this.wakeups.push({ id: issueId, options });
    const records = this.wakeupRecords.get(issueId) ?? [];
    records.push({
      id: `wakeup-${this.wakeups.length}`,
      agent_id: options.agentId ?? null,
      mode: options.mode ?? "once",
      event_types: [...(options.event ?? [])],
      filter_actor_type: options.filterActorType ?? null,
      filter_actor_id: options.filterActorId ?? null,
      filter_comment_marker: options.filterCommentMarker ?? null,
      enabled: true,
    });
    this.wakeupRecords.set(issueId, records);
    return { id: `wakeup-${this.wakeups.length}` };
  }

  async issueWakeupDisable(issueId: string, wakeupId: string): Promise<unknown> {
    this.calls.push({ method: "issueWakeupDisable", args: [issueId, wakeupId] });
    const records = this.wakeupRecords.get(issueId) ?? [];
    const record = records.find((candidate) => candidate.id === wakeupId);
    if (record) {
      record.enabled = false;
      record.disabled_at = new Date().toISOString();
    }
    return { ok: true };
  }

  async issueWakeupList(issueId: string): Promise<WakeupRecord[]> {
    this.calls.push({ method: "issueWakeupList", args: [issueId] });
    return (this.wakeupRecords.get(issueId) ?? []).map((record) => structuredClone(record));
  }

  async issueCreate(options: IssueCreateOptions): Promise<MulticaIssue> {
    this.calls.push({ method: "issueCreate", args: [options] });
    this.createCalls.push(options);
    const index = this.createCalls.length;
    const issue = makeIssue(`fix-issue-${index}`, {
      identifier: `MULT-FIX-${index}`,
      title: options.title,
      ...(options.description !== undefined ? { description: options.description } : {}),
      status: options.status ?? "todo",
      blocked_by: [...(options.blockedBy ?? [])],
      parent_issue_id: options.parent ?? null,
      assignee_id: options.assigneeId ?? null,
      assignee_type: options.assigneeId ? "agent" : null,
    });
    this.addIssue(issue, options.parent);
    return structuredClone(issue);
  }

  async issueUpdate(id: string, options: IssueUpdateOptions): Promise<unknown> {
    this.calls.push({ method: "issueUpdate", args: [id, options] });
    this.updateCalls.push({ id, options });
    const issue = this.issues.get(id);
    if (issue) {
      if (options.addBlockedBy) {
        issue.blocked_by = [...new Set([...issue.blocked_by, ...options.addBlockedBy])];
      }
      if (options.removeBlockedBy) {
        issue.blocked_by = issue.blocked_by.filter((dep) => !options.removeBlockedBy!.includes(dep));
      }
    }
    return { ok: true };
  }
}

export function makeDeps(options: {
  config?: Partial<PipelineConfig>;
  multica?: FakeMultica;
  store?: MemoryStateStore;
  now?: () => string;
  cwd?: string;
} = {}): {
  deps: PipelineDeps;
  multica: FakeMultica;
  store: MemoryStateStore;
  config: PipelineConfig;
} {
  const config = defaultConfig({
    project: "流水线定制",
    workflow: "线性研发流水线",
    root_issue: "root",
    run_id: "run-test",
    ...options.config,
  });
  const multica = options.multica ?? new FakeMultica();
  const store = options.store ?? new MemoryStateStore();
  const deps = createPipelineDeps({
    cwd: options.cwd ?? REPO_ROOT,
    config,
    multica,
    store,
    now: options.now ?? (() => "2026-12-20T10:00:00.000Z"),
  });
  return { deps, multica, store, config };
}
