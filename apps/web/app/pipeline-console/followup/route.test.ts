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
