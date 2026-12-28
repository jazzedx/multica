// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

const STATUSES = [
  { key: "backlog", name: "待办池" },
  { key: "todo", name: "待办" },
  { key: "flow_design", name: "方案设计" },
  { key: "done", name: "完成" },
];

const PROJECTS = {
  projects: [
    { id: "proj-a", title: "流水线定制" },
    { id: "proj-b", title: "流水线测试" },
    { id: "proj-linear", title: "线性研发流水线" },
  ],
};

function step(statusKey: string, index: number) {
  return {
    status_key: statusKey,
    handler: { type: "none" },
    instructions: `step-${index}`,
    confirm_before_advance: false,
    skippable: false,
    next_status_key: "",
    back_status_key: "",
  };
}

function defaultWorkflow() {
  const keys = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"];
  return {
    id: "wf-default",
    name: "Default",
    description: "默认工作流",
    is_default: true,
    project_ids: ["proj-a", "proj-b"],
    updated_at: "2026-12-26T00:00:00Z",
    steps: keys.map((key, index) => step(key, index)),
  };
}

function linearWorkflow() {
  const keys = [
    "backlog",
    "todo",
    "flow_design",
    "flow_design_review",
    "flow_dev",
    "flow_self_review",
    "stage_4",
    "flow_review",
    "flow_merge",
    "flow_blocked",
    "done",
    "cancelled",
  ];
  return {
    id: "a71e8ebe-e647-4dd7-8801-588c13fbbec6",
    name: "线性研发流水线",
    description: "线性研发流水线",
    is_default: false,
    project_ids: ["proj-linear"],
    updated_at: "2026-12-26T01:00:00Z",
    steps: keys.map((key, index) => step(key, index)),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubApi(options: { projectsFail?: boolean } = {}) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/api/issue-workflows")) {
      return jsonResponse({ workflows: [defaultWorkflow(), linearWorkflow()] });
    }
    if (url.endsWith("/api/issue-statuses")) {
      return jsonResponse({ statuses: STATUSES });
    }
    if (url.includes("/api/projects")) {
      if (options.projectsFail) return jsonResponse({ error: "boom" }, 500);
      return jsonResponse(PROJECTS);
    }
    return jsonResponse({ error: `unexpected ${url}` }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function getRequest(query = ""): Request {
  return new Request(`https://console.example.test/pipeline-console/workflow${query}`, {
    method: "GET",
    headers: {
      cookie: "multica_auth=auth-token",
      "x-workspace-id": "workspace-1",
      "x-workspace-slug": "pipeline",
    },
  });
}

describe("GET /pipeline-console/workflow", () => {
  const originalRemoteApi = process.env.REMOTE_API_URL;
  const originalNextApi = process.env.NEXT_PUBLIC_API_URL;

  beforeEach(() => {
    process.env.REMOTE_API_URL = "https://api.example.test";
    delete process.env.NEXT_PUBLIC_API_URL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalRemoteApi === undefined) delete process.env.REMOTE_API_URL;
    else process.env.REMOTE_API_URL = originalRemoteApi;
    if (originalNextApi === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = originalNextApi;
  });

  it("defaults active_id to the project-bound linear pipeline and maps project titles", async () => {
    stubApi();
    const response = await GET(getRequest());
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      available: boolean;
      active_id: string;
      workflows: Array<{
        id: string;
        name: string;
        project: string;
        project_id: string;
        steps: unknown[];
      }>;
    };

    expect(body.available).toBe(true);
    expect(body.active_id).toBe("a71e8ebe-e647-4dd7-8801-588c13fbbec6");

    const linear = body.workflows.find((item) => item.id === "a71e8ebe-e647-4dd7-8801-588c13fbbec6")!;
    expect(linear.project).toBe("线性研发流水线");
    expect(linear.project_id).toBe("proj-linear");
    expect(linear.steps).toHaveLength(12);

    const fallback = body.workflows.find((item) => item.id === "wf-default")!;
    expect(fallback.project).toBe("流水线定制、流水线测试");
    expect(fallback.project_id).toBe("proj-a");
    expect(fallback.steps).toHaveLength(7);
  });

  it("selects the workflow matching ?project_id=", async () => {
    stubApi();
    const response = await GET(getRequest("?project_id=proj-b"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { active_id: string };
    expect(body.active_id).toBe("wf-default");
  });

  it("degrades to project ids when /api/projects fails", async () => {
    stubApi({ projectsFail: true });
    const response = await GET(getRequest());
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      active_id: string;
      workflows: Array<{ id: string; project: string; project_id: string }>;
    };
    expect(body.active_id).toBe("a71e8ebe-e647-4dd7-8801-588c13fbbec6");
    expect(body.workflows.find((item) => item.id === "a71e8ebe-e647-4dd7-8801-588c13fbbec6")?.project).toBe(
      "proj-linear",
    );
    expect(body.workflows.find((item) => item.id === "wf-default")?.project).toBe("proj-a、proj-b");
  });

  it("rejects an unauthenticated request", async () => {
    const fetchMock = stubApi();
    const response = await GET(
      new Request("https://console.example.test/pipeline-console/workflow"),
    );
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 404 workflow_missing when the workspace has no workflows", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/issue-workflows")) return jsonResponse({ workflows: [] });
        if (url.endsWith("/api/issue-statuses")) return jsonResponse({ statuses: STATUSES });
        return jsonResponse(PROJECTS);
      }),
    );
    const response = await GET(getRequest());
    expect(response.status).toBe(404);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("workflow_missing");
  });
});
