// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "./route";

type FetchCall = { url: string; init: RequestInit | undefined };

describe("POST /pipeline-console/followup", () => {
  const originalSkipAuth = process.env.PIPELINE_CONSOLE_SKIP_AUTH;
  const originalRemoteApi = process.env.REMOTE_API_URL;
  const originalNextApi = process.env.NEXT_PUBLIC_API_URL;

  beforeEach(() => {
    process.env.PIPELINE_CONSOLE_SKIP_AUTH = "1";
    process.env.REMOTE_API_URL = "https://api.example.test";
    delete process.env.NEXT_PUBLIC_API_URL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalSkipAuth === undefined) delete process.env.PIPELINE_CONSOLE_SKIP_AUTH;
    else process.env.PIPELINE_CONSOLE_SKIP_AUTH = originalSkipAuth;
    if (originalRemoteApi === undefined) delete process.env.REMOTE_API_URL;
    else process.env.REMOTE_API_URL = originalRemoteApi;
    if (originalNextApi === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = originalNextApi;
  });

  it("forwards the caller headers to task cancel, status and comment writes", async () => {
    const calls: FetchCall[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    const request = new Request("https://console.example.test/pipeline-console/followup", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "multica_auth=auth-token; multica_csrf=csrf-token",
        "x-csrf-token": "csrf-token",
        "x-workspace-id": "workspace-1",
        "x-workspace-slug": "pipeline",
      },
      body: JSON.stringify({
        action: "terminate",
        run_id: "run-1",
        node_id: "node-1",
        issue_id: "issue-1",
        actor: "xhb",
        comment: "终止本次运行",
        expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
      }),
    });

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(3);
    const cancelCall = calls[0]!;
    expect(cancelCall.url).toBe("https://api.example.test/api/tasks/task-1/cancel");
    expect(cancelCall.init?.method).toBe("POST");
    expect(cancelCall.init?.headers).toMatchObject({
      Cookie: "multica_auth=auth-token; multica_csrf=csrf-token",
      "X-CSRF-Token": "csrf-token",
      "X-Workspace-ID": "workspace-1",
      "X-Workspace-Slug": "pipeline",
    });

    const statusCall = calls[1]!;
    expect(statusCall.url).toBe("https://api.example.test/api/issues/issue-1");
    expect(statusCall.init?.method).toBe("PUT");
    expect(JSON.parse(String(statusCall.init?.body))).toEqual({ status: "cancelled" });

    const commentCall = calls[2]!;
    expect(commentCall.url).toBe("https://api.example.test/api/issues/issue-1/comments");
    expect(commentCall.init?.method).toBe("POST");
    expect(commentCall.init?.headers).toMatchObject({
      "X-CSRF-Token": "csrf-token",
      "X-Workspace-ID": "workspace-1",
      "X-Workspace-Slug": "pipeline",
    });
  });

  it("records a nudge as one idempotent issue comment without cancelling or changing status", async () => {
    const calls: FetchCall[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_234_567_890_000);

    const request = new Request("https://console.example.test/pipeline-console/followup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "nudge",
        run_id: "run-1",
        node_id: "node-1",
        node_identifier: "MULT-230",
        issue_id: "issue-1",
        issue_identifier: "MULT-230",
        gate_name: "G2 方案设计\n · 卡住",
        actor: "xhb\n伪造行",
        comment: "请尽快处理\n第二行备注",
        waited_seconds: 90061.4,
        reason: "节点派发后长时间没有证据\n请确认",
        next_owner: "工位负责人 方案设计",
      }),
    });

    const response = await POST(request);
    nowSpy.mockRestore();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      action: "nudge",
      status_to: null,
      task_cancelled: false,
      loop_triggered: false,
      commented: true,
    });
    expect(calls).toHaveLength(1);
    const commentCall = calls[0]!;
    expect(commentCall.url).toBe("https://api.example.test/api/issues/issue-1/comments");
    expect(commentCall.init?.method).toBe("POST");
    expect(commentCall.init?.headers).toMatchObject({
      "Idempotency-Key": `pipeline-console:nudge:issue-1:node-1:${Math.floor(1_234_567_890_000 / 600000)}`,
    });
    const payload = JSON.parse(String(commentCall.init?.body)) as {
      content: string;
      type: string;
    };
    expect(payload.type).toBe("comment");
    expect(payload.content).toContain("## 卡住催办");
    expect(payload.content).toContain("- 催办人：xhb 伪造行");
    expect(payload.content).toContain("- 节点：MULT-230 · MULT-230");
    expect(payload.content).toContain("- 当前工位：G2 方案设计 · 卡住");
    expect(payload.content).toContain("- 已等待：25h 1m");
    expect(payload.content).toContain("- 下一步找谁：工位负责人 方案设计");
    expect(payload.content).toContain("- 卡住原因：节点派发后长时间没有证据 请确认");
    expect(payload.content).toContain("> 请尽快处理\n> 第二行备注");
  });

  it("rejects invalid nudge payloads with 400 without calling upstream", async () => {
    const valid = {
      action: "nudge",
      run_id: "run-1",
      node_id: "node-1",
      issue_id: "issue-1",
      actor: "xhb",
    };
    for (const patch of [
      { comment: "x".repeat(501) },
      { waited_seconds: -1 },
      { waited_seconds: "12" },
      { reason: "x".repeat(501) },
      { next_owner: "x".repeat(121) },
      { actor: "" },
    ]) {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const response = await POST(
        new Request("https://console.example.test/pipeline-console/followup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...valid, ...patch }),
        }),
      );
      expect(response.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("still requires expected for non-nudge follow-up actions", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      new Request("https://console.example.test/pipeline-console/followup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "resume",
          run_id: "run-1",
          node_id: "node-1",
          issue_id: "issue-1",
          resume_status_key: "flow_dev",
          actor: "xhb",
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 502 when the nudge comment upstream fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "评论写入失败" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const response = await POST(
      new Request("https://console.example.test/pipeline-console/followup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "nudge",
          run_id: "run-1",
          node_id: "node-1",
          issue_id: "issue-1",
          actor: "xhb",
        }),
      }),
    );
    expect(response.status).toBe(502);
    const body = (await response.json()) as { ok: boolean; stage: string; error: string };
    expect(body.ok).toBe(false);
    expect(body.stage).toBe("state");
    expect(body.error).toContain("发布评论失败");
  });

  it("rejects invalid follow-up payloads with 400", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      new Request("https://console.example.test/pipeline-console/followup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "cancel_task", actor: "xhb" }),
      }),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON with 400", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      new Request("https://console.example.test/pipeline-console/followup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      }),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires a session when auth is not skipped", async () => {
    delete process.env.PIPELINE_CONSOLE_SKIP_AUTH;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      new Request("https://console.example.test/pipeline-console/followup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resume" }),
      }),
    );
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
