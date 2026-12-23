// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { executeFollowupMock } = vi.hoisted(() => ({
  executeFollowupMock: vi.fn(),
}));

vi.mock("@multica/custom-requirements/server/pipeline-console", () => ({
  executeFollowup: executeFollowupMock,
  resolveConsoleConfig: () => ({ repoPath: "/tmp/pipeline-test-repo", branch: "pipeline/state" }),
}));

import { POST } from "./route";

type FetchCall = { url: string; init: RequestInit | undefined };

describe("POST /pipeline-console/followup", () => {
  const originalSkipAuth = process.env.PIPELINE_CONSOLE_SKIP_AUTH;
  const originalRemoteApi = process.env.REMOTE_API_URL;
  const originalNextApi = process.env.NEXT_PUBLIC_API_URL;

  beforeEach(() => {
    executeFollowupMock.mockReset();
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

  it("forwards the caller headers to comment, status and task cancel writes", async () => {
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
    executeFollowupMock.mockImplementation(
      async (port: {
        addComment: (issueId: string, content: string, key: string) => Promise<void>;
        updateIssueStatus: (issueId: string, status: string) => Promise<void>;
        cancelTask: (taskId: string) => Promise<void>;
        triggerLoop: (runId: string) => Promise<{ triggered: boolean; message?: string }>;
      }) => {
        await port.cancelTask("task-1");
        await port.addComment("issue-1", "comment body", "followup-key");
        await port.updateIssueStatus("issue-1", "flow_design");
        const loop = await port.triggerLoop("run-1");
        expect(loop.triggered).toBe(false);
        return { ok: true, action: "resume" };
      },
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
      body: JSON.stringify({ action: "resume" }),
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

    const commentCall = calls[1]!;
    expect(commentCall.url).toBe("https://api.example.test/api/issues/issue-1/comments");
    expect(commentCall.init?.method).toBe("POST");
    expect(commentCall.init?.headers).toMatchObject({
      "Idempotency-Key": "followup-key",
      "X-CSRF-Token": "csrf-token",
    });

    const statusCall = calls[2]!;
    expect(statusCall.url).toBe("https://api.example.test/api/issues/issue-1");
    expect(statusCall.init?.method).toBe("PUT");
  });

  it("maps follow-up failure stages to HTTP status codes", async () => {
    const cases: Array<[string, number]> = [
      ["validate", 400],
      ["conflict", 409],
      ["state", 500],
      ["task", 502],
      ["issue", 502],
      ["comment", 502],
      ["trigger", 502],
    ];
    for (const [stage, expectedStatus] of cases) {
      executeFollowupMock.mockResolvedValueOnce({ ok: false, action: "resume", stage, error: "x" });
      const response = await POST(
        new Request("https://console.example.test/pipeline-console/followup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "resume" }),
        }),
      );
      expect(response.status).toBe(expectedStatus);
    }
  });

  it("rejects invalid JSON with 400", async () => {
    const response = await POST(
      new Request("https://console.example.test/pipeline-console/followup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      }),
    );
    expect(response.status).toBe(400);
    expect(executeFollowupMock).not.toHaveBeenCalled();
  });

  it("requires a session when auth is not skipped", async () => {
    delete process.env.PIPELINE_CONSOLE_SKIP_AUTH;
    const response = await POST(
      new Request("https://console.example.test/pipeline-console/followup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resume" }),
      }),
    );
    expect(response.status).toBe(401);
    expect(executeFollowupMock).not.toHaveBeenCalled();
  });
});
