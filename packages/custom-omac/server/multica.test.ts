import { describe, expect, it, vi } from "vitest";
import type { BridgeConfig } from "./config.ts";
import { MulticaClient } from "./multica.ts";
import type { ContractRecord, ContractTask } from "../model.ts";

function config(): BridgeConfig {
  return {
    host: "127.0.0.1",
    port: 4399,
    workspaceDir: "/workspace",
    omacDir: "/workspace/.omac",
    multicaApiUrl: "http://multica.test",
    multicaToken: "token",
    multicaWorkspaceSlug: "demo",
    multicaProjectId: "project-1",
    multicaTimeoutMs: 5_000,
    allowedOrigins: [],
  };
}

function task(id: string, deps: string[] = []): ContractTask {
  return {
    id,
    title: `Title ${id}`,
    role: "Worker",
    deps,
    stage: "ready",
    acceptance: [{ text: `Accept ${id}`, status: "pending" }],
    logs: [],
  };
}

function contract(): ContractRecord {
  return {
    id: "contract-1",
    version: 1,
    wish: "Build the feature",
    attachments: [],
    createdAt: 1,
    contractPath: "/workspace/.omac/contracts/contract-1.json",
    execution: "not_configured",
    sync: "pending",
    tasks: [task("TASK-2", ["TASK-1"]), task("TASK-1")],
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function headers(init: RequestInit | undefined): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>;
}

describe("MulticaClient", () => {
  it("creates issues in dependency order with the real API fields and stable idempotency keys", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/comments")) return jsonResponse({ id: "comment-1" });
      const body = JSON.parse(String(init?.body)) as { title: string };
      const id = body.title.endsWith("TASK-1") ? "issue-1" : "issue-2";
      return jsonResponse({ id, identifier: `DEMO-${id.endsWith("1") ? 1 : 2}`, status: "todo", revision: 1 });
    });
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });

    const synced = await client.syncContract(contract());

    expect(synced.sync).toBe("synced");
    expect(synced.tasks.find((item) => item.id === "TASK-2")?.issueId).toBe("issue-2");
    const creates = calls.filter((call) => call.url.endsWith("/api/issues"));
    expect(creates).toHaveLength(2);
    const firstBody = JSON.parse(String(creates[0]!.init?.body));
    expect(creates[0]!.init?.method).toBe("POST");
    expect(firstBody).toMatchObject({
      title: "Title TASK-1",
      status: "todo",
      priority: "medium",
      project_id: "project-1",
      blocked_by: [],
    });
    expect(firstBody.description).toContain("<!-- omac:contract:v1 -->");
    expect(firstBody).not.toHaveProperty("assignee_type");
    expect(firstBody).not.toHaveProperty("assignee_id");
    expect(JSON.parse(String(creates[1]!.init?.body)).blocked_by).toEqual(["issue-1"]);
    expect(headers(creates[0]!.init)).toMatchObject({
      Authorization: "Bearer token",
      "X-Workspace-Slug": "demo",
      "Idempotency-Key": "omac:contract:v1:contract-1:TASK-1:issue",
    });

    const comments = calls.filter((call) => call.url.endsWith("/comments"));
    expect(comments).toHaveLength(2);
    expect(comments.every((call) => call.init?.method === "POST")).toBe(true);
    const commentBody = JSON.parse(String(comments[1]!.init?.body));
    expect(commentBody.type).toBe("comment");
    expect(commentBody.content).toContain("Accept TASK-2");
    expect(commentBody.content).toContain("TASK-1");
    expect(commentBody).not.toHaveProperty("body");
    expect(headers(comments[0]!.init)["Idempotency-Key"]).toBe(
      "omac:contract:v1:contract-1:TASK-1:comment",
    );
    expect(calls.some((call) => call.init?.method === "PATCH")).toBe(false);
  });

  it("uses GET then PUT with expected_revision for stage updates", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (!init?.method) return jsonResponse({ id: "issue-1", status: "todo", revision: 9 });
      return jsonResponse({ id: "issue-1", status: "in_review", revision: 10 });
    });
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });

    await client.updateStage("issue-1", "review", "stable-stage-key");

    expect(calls.map((call) => call.init?.method ?? "GET")).toEqual(["GET", "PUT"]);
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({
      status: "in_review",
      expected_revision: 9,
    });
    expect(headers(calls[1]!.init)["Idempotency-Key"]).toBe("stable-stage-key");
  });

  it("reads built-in statuses and custom status categories back through the model mapping", async () => {
    const issues = [
      { status: "done" },
      { status: "unknown" },
      { status: "in_progress" },
      { status: "custom_done", status_category: "done" },
      { status: "custom_started", status_category: "in_progress" },
    ];
    const fetcher = vi.fn(async () =>
      jsonResponse({ id: "issue-1", ...issues.shift(), revision: 2 }),
    );
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });

    await expect(client.readStage("issue-1")).resolves.toBe("merge");
    await expect(client.readStage("issue-1")).resolves.toBe("spec");
    await expect(client.readStage("issue-1")).resolves.toBe("exec");
    await expect(client.readStage("issue-1")).resolves.toBe("merge");
    await expect(client.readStage("issue-1")).resolves.toBe("exec");
  });

  it("writes structured evidence as an idempotent progress update", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ id: "comment-1" });
    });
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });
    const value = contract();
    const task = value.tasks[0]!;
    task.issueId = "issue-2";
    const event = {
      type: "acceptance",
      contractId: value.id,
      taskId: task.id,
      index: 0,
      status: "passed",
      evidence: "Vitest passed",
    } as const;

    await client.createEvidenceComment(value, task, event);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://multica.test/api/issues/issue-2/comments");
    expect(calls[0]!.init?.method).toBe("POST");
    const body = JSON.parse(String(calls[0]!.init?.body));
    expect(body.type).toBe("progress_update");
    expect(body.content).toContain("<!-- omac:evidence:v1 -->");
    expect(body.content).toContain("Acceptance: 1 (passed)");
    expect(body.content).toContain("Vitest passed");
    expect(headers(calls[0]!.init)["Idempotency-Key"]).toMatch(
      /^omac:evidence:v1:contract-1:TASK-2:[a-f0-9]{24}$/,
    );
  });

  it("persists a new issue association before attempting its contract comment", async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("/comments")) {
        return new Response("comment failed", { status: 500 });
      }
      return jsonResponse({ id: "issue-1", identifier: "DEMO-1", status: "todo", revision: 1 });
    });
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });
    const progress: ContractRecord[] = [];

    await expect(client.syncContract(contract(), async (value) => {
      progress.push(structuredClone(value));
    })).rejects.toThrow("comment failed");

    expect(progress).toHaveLength(1);
    expect(progress[0]!.tasks.find((item) => item.id === "TASK-1")).toMatchObject({
      issueId: "issue-1",
      issueIdentifier: "DEMO-1",
    });
  });

  it("resolves a parent Epic reference to a UUID and sets parent_issue_id on created issues", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (!init?.method) {
        return jsonResponse({ id: "parent-uuid", identifier: "MUL-123", status: "in_progress", revision: 1 });
      }
      if (String(url).endsWith("/comments")) return jsonResponse({ id: "comment-1" });
      return jsonResponse({ id: "issue-1", identifier: "DEMO-1", status: "todo", revision: 1 });
    });
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });
    const input = { ...contract(), parentIssueId: "MUL-123" };

    const synced = await client.syncContract(input);

    expect(synced.sync).toBe("synced");
    expect(calls[0]).toMatchObject({ url: "http://multica.test/api/issues/MUL-123" });
    expect(calls[0]!.init?.method).toBeUndefined();
    const creates = calls.filter((call) => call.url.endsWith("/api/issues"));
    expect(creates).toHaveLength(2);
    for (const create of creates) {
      const body = JSON.parse(String(create.init?.body));
      expect(body.parent_issue_id).toBe("parent-uuid");
    }
  });

  it("fails synchronization when the parent Epic cannot be resolved", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response("issue not found", { status: 404 });
    });
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });

    await expect(client.syncContract({ ...contract(), parentIssueId: "MUL-404" }))
      .rejects.toThrow(/404/);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://multica.test/api/issues/MUL-404");
  });

  it("files contract tasks under the requirement project and never labels them as requirements", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (!init?.method) {
        return jsonResponse({
          id: "parent-uuid",
          identifier: "REQ-1",
          status: "in_progress",
          revision: 1,
          project_id: "project-from-parent",
        });
      }
      if (String(url).endsWith("/comments")) return jsonResponse({ id: "comment-1" });
      return jsonResponse({ id: "issue-1", identifier: "DEMO-1", status: "todo", revision: 1 });
    });
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });

    const fromParent = await client.syncContract({ ...contract(), parentIssueId: "REQ-1" });

    expect(fromParent.projectId).toBe("project-from-parent");
    const creates = calls.filter((call) => call.url.endsWith("/api/issues"));
    expect(creates).toHaveLength(2);
    for (const create of creates) {
      const body = JSON.parse(String(create.init?.body));
      expect(body.project_id).toBe("project-from-parent");
      expect(body.parent_issue_id).toBe("parent-uuid");
      expect(body).not.toHaveProperty("labels");
      expect(body).not.toHaveProperty("label_ids");
    }

    calls.length = 0;
    const fromContract = await client.syncContract({
      ...contract(),
      parentIssueId: "REQ-1",
      projectId: "project-from-contract",
    });
    const contractCreates = calls.filter((call) => call.url.endsWith("/api/issues"));
    expect(contractCreates).toHaveLength(2);
    for (const create of contractCreates) {
      expect(JSON.parse(String(create.init?.body)).project_id).toBe("project-from-contract");
    }
    expect(fromContract.projectId).toBe("project-from-contract");
  });

  it("assigns unblocked tasks on create and blocked tasks after creation when agents are mapped", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/comments")) return jsonResponse({ id: "comment-1" });
      if (init?.method === "PUT") {
        return jsonResponse({ id: "issue-2", identifier: "DEMO-2", status: "todo", revision: 4 });
      }
      const body = JSON.parse(String(init?.body)) as { title: string };
      const first = body.title.endsWith("TASK-1");
      return jsonResponse({
        id: first ? "issue-1" : "issue-2",
        identifier: first ? "DEMO-1" : "DEMO-2",
        status: "todo",
        revision: 3,
      });
    });
    const client = new MulticaClient(
      {
        ...config(),
        multicaAgents: { Worker: "agent-worker", Reviewer: "agent-reviewer" },
      },
      { fetch: fetcher as typeof fetch },
    );

    const synced = await client.syncContract(contract());

    expect(synced.sync).toBe("synced");
    const creates = calls.filter((call) => call.url.endsWith("/api/issues"));
    expect(creates).toHaveLength(2);
    expect(JSON.parse(String(creates[0]!.init?.body))).toMatchObject({
      title: "Title TASK-1",
      assignee_type: "agent",
      assignee_id: "agent-worker",
    });
    const blockedCreate = JSON.parse(String(creates[1]!.init?.body));
    expect(blockedCreate.title).toBe("Title TASK-2");
    expect(blockedCreate.blocked_by).toEqual(["issue-1"]);
    expect(blockedCreate).not.toHaveProperty("assignee_type");
    expect(blockedCreate).not.toHaveProperty("assignee_id");

    const assigns = calls.filter((call) => call.init?.method === "PUT");
    expect(assigns).toHaveLength(1);
    expect(assigns[0]!.url).toBe("http://multica.test/api/issues/issue-2");
    expect(JSON.parse(String(assigns[0]!.init?.body))).toEqual({
      assignee_type: "agent",
      assignee_id: "agent-worker",
      expected_revision: 3,
    });
    expect(headers(assigns[0]!.init)["Idempotency-Key"]).toBe(
      "omac:contract:v1:contract-1:TASK-2:assignee",
    );
    const comments = calls.filter((call) => call.url.endsWith("/comments"));
    expect(comments).toHaveLength(2);
    for (const comment of comments) {
      expect(JSON.parse(String(comment.init?.body)).suppress_agent_ids).toEqual(["agent-worker"]);
    }
  });

  it("refuses to report a refresh as synced while any task is unlinked", async () => {
    const fetcher = vi.fn();
    const client = new MulticaClient(config(), { fetch: fetcher as typeof fetch });

    await expect(client.refreshContract(contract())).rejects.toThrow(
      "Cannot refresh unlinked tasks: TASK-2, TASK-1",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});
