// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { executeDecisionMock } = vi.hoisted(() => ({
  executeDecisionMock: vi.fn(),
}));

vi.mock("@multica/custom-requirements/server/pipeline-console", () => ({
  executeDecision: executeDecisionMock,
  resolveConsoleConfig: () => ({ repoPath: "/tmp/pipeline-test-repo", branch: "pipeline/state" }),
}));

import { POST } from "./route";

type FetchCall = { url: string; init: RequestInit | undefined };

describe("POST /pipeline-console/decision", () => {
  const originalSkipAuth = process.env.PIPELINE_CONSOLE_SKIP_AUTH;
  const originalRemoteApi = process.env.REMOTE_API_URL;
  const originalNextApi = process.env.NEXT_PUBLIC_API_URL;

  beforeEach(() => {
    executeDecisionMock.mockReset();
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

  it("forwards the caller CSRF token to upstream comment and status writes", async () => {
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
    executeDecisionMock.mockImplementation(
      async (port: {
        addComment: (issueId: string, content: string, key: string) => Promise<void>;
        updateIssueStatus: (issueId: string, status: string) => Promise<void>;
      }) => {
        await port.addComment("issue-1", "comment body", "decision-key");
        await port.updateIssueStatus("issue-1", "flow_merge");
        return { ok: true };
      },
    );

    const request = new Request("https://console.example.test/pipeline-console/decision", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "multica_auth=auth-token; multica_csrf=csrf-token",
        "x-csrf-token": "csrf-token",
        "x-workspace-id": "workspace-1",
        "x-workspace-slug": "pipeline",
      },
      body: JSON.stringify({ kind: "signoff" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    const commentCall = calls[0]!;
    expect(commentCall.url).toBe("https://api.example.test/api/issues/issue-1/comments");
    expect(commentCall.init?.method).toBe("POST");
    expect(commentCall.init?.headers).toMatchObject({
      Cookie: "multica_auth=auth-token; multica_csrf=csrf-token",
      "X-CSRF-Token": "csrf-token",
      "X-Workspace-ID": "workspace-1",
      "X-Workspace-Slug": "pipeline",
    });

    const statusCall = calls[1]!;
    expect(statusCall.url).toBe("https://api.example.test/api/issues/issue-1");
    expect(statusCall.init?.method).toBe("PUT");
    expect(statusCall.init?.headers).toMatchObject({
      "X-CSRF-Token": "csrf-token",
      "X-Workspace-Slug": "pipeline",
    });
  });
});
