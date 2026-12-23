// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "./route";

type FetchCall = { url: string; init: RequestInit | undefined };

describe("POST /pipeline-console/decision", () => {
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

    const request = new Request("https://console.example.test/pipeline-console/decision", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "multica_auth=auth-token; multica_csrf=csrf-token",
        "x-csrf-token": "csrf-token",
        "x-workspace-id": "workspace-1",
        "x-workspace-slug": "pipeline",
      },
      body: JSON.stringify({
        kind: "signoff",
        run_id: "run-1",
        node_id: "node-1",
        issue_id: "issue-1",
        gate_name: "G1 人工审核",
        status_from: "flow_review",
        next_status_key: "flow_merge",
        choice: "approve",
        actor: "XHB",
        comment: "同意通过",
        auto_advance: true,
      }),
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
    expect(JSON.parse(String(statusCall.init?.body))).toEqual({ status: "flow_merge" });
  });

  it("rejects an invalid decision payload without writing anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      new Request("https://console.example.test/pipeline-console/decision", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "signoff", choice: "bogus" }),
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
      new Request("https://console.example.test/pipeline-console/decision", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
