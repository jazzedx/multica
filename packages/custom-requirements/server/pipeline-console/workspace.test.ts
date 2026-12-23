// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildWorkspaceEnvelope, handlePipelineWorkspaceRequest } from "./workspace";
import type { WorkspaceInfo } from "../../pipeline-console/workspace-model";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const isoAgo = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const WORKSPACE: WorkspaceInfo = {
  id: "ws-1",
  name: "流水线定制",
  slug: "pipeline",
  issue_prefix: "MULT",
};

const PROJECTS = [
  { id: "p1", title: "流水线定制" },
  { id: "p2", title: "线性研发流水线" },
];

const MEMBERS = [
  { id: "m1", user_id: "u1", name: "XHB", role: "owner", email: "x@example.com" },
];
const AGENTS = [{ id: "a1", name: "DeveloperBot" }];
const SQUADS = [{ id: "s1", name: "交付小队" }];
const STATUSES = {
  statuses: [
    { key: "custom_review", name: "定制评审", category: "started" },
    { key: "in_progress", name: "In Progress", category: "started" },
  ],
};

function baseIssue(overrides: Record<string, unknown>) {
  return {
    id: "issue-default",
    identifier: "MULT-0",
    title: "默认工作项",
    status: "backlog",
    priority: "none",
    assignee_type: null,
    assignee_id: null,
    project_id: null,
    parent_issue_id: null,
    created_at: isoAgo(40 * DAY),
    updated_at: isoAgo(30 * DAY),
    ...overrides,
  };
}

function fixtureIssues(): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [
    baseIssue({
      id: "i1",
      identifier: "MULT-1",
      title: "修复登录问题",
      status: "in_progress",
      status_category: "started",
      priority: "high",
      assignee_type: "member",
      assignee_id: "u1",
      project_id: "p1",
      created_at: isoAgo(5 * DAY),
      updated_at: isoAgo(HOUR),
    }),
    baseIssue({
      id: "i2",
      identifier: "MULT-2",
      title: "需求评审",
      status: "custom_review",
      priority: "medium",
      assignee_type: "agent",
      assignee_id: "a1",
      project_id: "p2",
      created_at: isoAgo(6 * DAY),
      updated_at: isoAgo(2 * DAY),
    }),
    baseIssue({
      id: "i3",
      identifier: "MULT-3",
      title: "旧需求",
      status: "done",
      status_category: "completed",
      assignee_type: "squad",
      assignee_id: "s1",
      project_id: null,
      created_at: isoAgo(10 * DAY),
      updated_at: isoAgo(10 * DAY),
    }),
    baseIssue({
      id: "i4",
      identifier: "MULT-4",
      title: "积压需求",
      status: "backlog",
      status_category: "unstarted",
      project_id: "p1",
      created_at: isoAgo(8 * DAY),
      updated_at: isoAgo(DAY),
    }),
    baseIssue({
      id: "i5",
      identifier: "MULT-5",
      title: "已取消需求",
      status: "cancelled",
      status_category: "canceled",
      project_id: "p2",
      created_at: isoAgo(9 * DAY),
      updated_at: isoAgo(3 * DAY),
    }),
    baseIssue({
      id: "i6",
      identifier: "MULT-6",
      title: "子工作项",
      status: "todo",
      assignee_type: "member",
      assignee_id: "u2",
      project_id: "p1",
      parent_issue_id: "i1",
      created_at: isoAgo(9 * DAY),
      updated_at: isoAgo(8 * DAY),
    }),
  ];
  for (let index = 0; index < 99; index += 1) {
    items.push(
      baseIssue({
        id: `f${index}`,
        identifier: `OLD-${index}`,
        title: `历史条目 ${index}`,
        status: "backlog",
        project_id: "p2",
      }),
    );
  }
  return items;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface FetchCall {
  url: string;
  headers: Record<string, string>;
}

function createFetchMock(options: {
  workspaces?: unknown;
  workspacesStatus?: number;
  issues?: Record<string, unknown>[];
  issuesStatus?: number;
  projects?: unknown;
  projectsStatus?: number;
  membersStatus?: number;
  agentsStatus?: number;
  squadsStatus?: number;
  failConnection?: boolean;
} = {}) {
  const calls: FetchCall[] = [];
  const issues = options.issues ?? fixtureIssues();
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    if (options.failConnection) throw new TypeError("fetch failed");
    const parsed = new URL(url);
    const path = parsed.pathname;
    if (path === "/api/workspaces") {
      if (options.workspacesStatus && options.workspacesStatus !== 200) {
        return jsonResponse({ error: "failure" }, options.workspacesStatus);
      }
      return jsonResponse(
        options.workspaces ?? [
          { id: "ws-1", name: "流水线定制", slug: "pipeline", issue_prefix: "MULT" },
          { id: "ws-2", name: "另一个空间", slug: "other", issue_prefix: "OTHR" },
        ],
      );
    }
    if (path === "/api/projects") {
      if (options.projectsStatus && options.projectsStatus !== 200) {
        return jsonResponse({ error: "failure" }, options.projectsStatus);
      }
      return jsonResponse(options.projects ?? { projects: PROJECTS, total: PROJECTS.length });
    }
    if (path === "/api/issues") {
      if (options.issuesStatus && options.issuesStatus !== 200) {
        return jsonResponse({ error: "failure" }, options.issuesStatus);
      }
      const limit = Number(parsed.searchParams.get("limit") ?? 100);
      const offset = Number(parsed.searchParams.get("offset") ?? 0);
      return jsonResponse({
        issues: issues.slice(offset, offset + limit),
        total: issues.length,
      });
    }
    if (path === "/api/issue-statuses") return jsonResponse(STATUSES);
    if (path === "/api/workspaces/ws-1/members") {
      if (options.membersStatus && options.membersStatus !== 200) {
        return jsonResponse({ error: "failure" }, options.membersStatus);
      }
      return jsonResponse(MEMBERS);
    }
    if (path === "/api/agents") {
      if (options.agentsStatus && options.agentsStatus !== 200) {
        return jsonResponse({ error: "failure" }, options.agentsStatus);
      }
      return jsonResponse(AGENTS);
    }
    if (path === "/api/squads") {
      if (options.squadsStatus && options.squadsStatus !== 200) {
        return jsonResponse({ error: "failure" }, options.squadsStatus);
      }
      return jsonResponse(SQUADS);
    }
    return jsonResponse({ error: "not found" }, 404);
  };
  return { fetchImpl: fetchImpl as typeof fetch, calls };
}

function makeRequest(headers: Record<string, string> = {}, search = ""): Request {
  return new Request(`http://localhost/pipeline-console/workspace${search}`, { headers });
}

describe("workspace aggregation model", () => {
  it("normalizes issues, computes whole-workspace metrics and project progress", () => {
    const payload = buildWorkspaceEnvelope({
      workspace: WORKSPACE,
      issues: fixtureIssues(),
      projects: PROJECTS,
      members: MEMBERS,
      agents: AGENTS,
      squads: SQUADS,
      statuses: STATUSES.statuses,
      filters: { page_size: 25 },
      now: NOW,
    });

    expect(payload.available).toBe(true);
    expect(payload.workspace).toEqual(WORKSPACE);
    expect(payload.total_all).toBe(105);
    expect(payload.metrics).toEqual({
      total: 105,
      projects: 2,
      in_progress: 2,
      done: 1,
      not_started: 101,
      closed: 1,
      updated_last_7d: 4,
      by_category: { unstarted: 101, started: 2, done: 1, closed: 1 },
    });

    expect(payload.projects.map((project) => project.key)).toEqual(["p2", "p1", "unassigned"]);
    const p2 = payload.projects[0];
    expect(p2).toMatchObject({
      id: "p2",
      title: "线性研发流水线",
      total: 101,
      done: 0,
      in_progress: 1,
      not_started: 99,
      closed: 1,
      progress: 0,
    });
    const p1 = payload.projects[1];
    expect(p1).toMatchObject({
      id: "p1",
      title: "流水线定制",
      total: 3,
      done: 0,
      in_progress: 1,
      not_started: 2,
      closed: 0,
      progress: 0,
    });
    const unassigned = payload.projects[2];
    expect(unassigned).toMatchObject({
      id: null,
      key: "unassigned",
      title: "未归属项目",
      total: 1,
      done: 1,
      progress: 100,
    });

    expect(payload.list.page).toBe(1);
    expect(payload.list.page_size).toBe(25);
    expect(payload.list.total).toBe(105);
    expect(payload.list.total_pages).toBe(5);
    expect(payload.list.has_more).toBe(true);
    expect(payload.list.items).toHaveLength(25);
    // Most recently updated first: MULT-1 was updated an hour ago.
    expect(payload.list.items[0]?.identifier).toBe("MULT-1");
  });

  it("resolves member, agent and squad assignees, project titles, parents and urls", () => {
    const payload = buildWorkspaceEnvelope({
      workspace: WORKSPACE,
      issues: fixtureIssues(),
      projects: PROJECTS,
      members: MEMBERS,
      agents: AGENTS,
      squads: SQUADS,
      statuses: STATUSES.statuses,
      filters: { q: "MULT-", page_size: 100 },
      now: NOW,
    });
    const byIdentifier = new Map(payload.list.items.map((item) => [item.identifier, item]));

    const memberItem = byIdentifier.get("MULT-1");
    expect(memberItem).toMatchObject({
      id: "i1",
      title: "修复登录问题",
      status: "in_progress",
      status_category: "started",
      priority: "high",
      assignee_type: "member",
      assignee_id: "u1",
      assignee_name: "XHB",
      project_id: "p1",
      project_title: "流水线定制",
      parent_id: null,
      parent_identifier: null,
      url: "/pipeline/issues/MULT-1",
    });
    // The catalog supplies both the custom status name and its lifecycle category.
    expect(byIdentifier.get("MULT-2")).toMatchObject({
      status: "custom_review",
      status_name: "定制评审",
      status_category: "started",
      assignee_type: "agent",
      assignee_name: "DeveloperBot",
      project_title: "线性研发流水线",
    });
    // Legacy `completed` maps to done, `canceled` to closed; missing project is explicit.
    expect(byIdentifier.get("MULT-3")).toMatchObject({
      status_category: "done",
      assignee_type: "squad",
      assignee_name: "交付小队",
      project_id: null,
      project_title: "未归属项目",
    });
    expect(byIdentifier.get("MULT-4")).toMatchObject({ status_category: "unstarted" });
    expect(byIdentifier.get("MULT-5")).toMatchObject({ status_category: "closed" });
    expect(byIdentifier.get("MULT-6")).toMatchObject({
      assignee_type: "member",
      assignee_name: null,
      parent_id: "i1",
      parent_identifier: "MULT-1",
    });
  });

  it("applies search, status, project filters and clamps pagination", () => {
    const base = {
      workspace: WORKSPACE,
      issues: fixtureIssues(),
      projects: PROJECTS,
      members: MEMBERS,
      agents: AGENTS,
      squads: SQUADS,
      statuses: STATUSES.statuses,
      now: NOW,
    };

    const byTitle = buildWorkspaceEnvelope({ ...base, filters: { q: "登录" } });
    expect(byTitle.list.total).toBe(1);
    expect(byTitle.list.items[0]?.identifier).toBe("MULT-1");

    const byIdentifier = buildWorkspaceEnvelope({ ...base, filters: { q: "MULT-2" } });
    expect(byIdentifier.list.items.map((item) => item.identifier)).toEqual(["MULT-2"]);

    const started = buildWorkspaceEnvelope({ ...base, filters: { status: "started" } });
    expect(started.list.total).toBe(2);
    expect(started.list.items.map((item) => item.identifier).sort()).toEqual(["MULT-1", "MULT-2"]);

    const closed = buildWorkspaceEnvelope({ ...base, filters: { status: "closed" } });
    expect(closed.list.items.map((item) => item.identifier)).toEqual(["MULT-5"]);

    const p2 = buildWorkspaceEnvelope({ ...base, filters: { project: "p2", page_size: 100 } });
    expect(p2.list.total).toBe(101);
    expect(p2.list.items.every((item) => item.project_id === "p2")).toBe(true);

    const unassigned = buildWorkspaceEnvelope({ ...base, filters: { project: "unassigned" } });
    expect(unassigned.list.total).toBe(1);
    expect(unassigned.list.items[0]?.identifier).toBe("MULT-3");

    const combined = buildWorkspaceEnvelope({
      ...base,
      filters: { status: "started", project: "p2" },
    });
    expect(combined.list.items.map((item) => item.identifier)).toEqual(["MULT-2"]);

    const page2 = buildWorkspaceEnvelope({
      ...base,
      filters: { page: 2, page_size: 25 },
    });
    expect(page2.list.page).toBe(2);
    expect(page2.list.items).toHaveLength(25);
    expect(page2.list.has_more).toBe(true);

    const clamped = buildWorkspaceEnvelope({
      ...base,
      filters: { page: 99, page_size: 25 },
    });
    expect(clamped.list.page).toBe(5);
    expect(clamped.list.items).toHaveLength(5);
    expect(clamped.list.has_more).toBe(false);
    expect(clamped.filters.page).toBe(5);

    const empty = buildWorkspaceEnvelope({ ...base, filters: { q: "不存在的关键词" } });
    expect(empty.list).toMatchObject({
      items: [],
      total: 0,
      page: 1,
      total_pages: 0,
      has_more: false,
    });
    expect(empty.total_all).toBe(105);

    const truncated = buildWorkspaceEnvelope({ ...base, truncated: true });
    expect(truncated.truncated).toBe(true);
  });
});

describe("pipeline workspace HTTP handler", () => {
  it("returns 401 without session credentials and never contacts the API", async () => {
    const mock = createFetchMock();
    const result = await handlePipelineWorkspaceRequest({
      request: makeRequest(),
      apiBase: "http://api",
      fetchImpl: mock.fetchImpl,
      now: NOW,
    });
    expect(result.status).toBe(401);
    expect(result.body).toMatchObject({ available: false, code: "unauthorized" });
    expect(mock.calls).toHaveLength(0);
  });

  it("maps session failure and inaccessible workspace to explicit 403/503 envelopes", async () => {
    const rejected = createFetchMock({ workspacesStatus: 403 });
    const forbidden = await handlePipelineWorkspaceRequest({
      request: makeRequest({ Cookie: "multica_auth=abc" }),
      apiBase: "http://api",
      fetchImpl: rejected.fetchImpl,
      now: NOW,
    });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toMatchObject({ available: false, code: "forbidden" });

    const offline = createFetchMock({ failConnection: true });
    const unreachable = await handlePipelineWorkspaceRequest({
      request: makeRequest({ Cookie: "multica_auth=abc" }),
      apiBase: "http://api",
      fetchImpl: offline.fetchImpl,
      now: NOW,
    });
    expect(unreachable.status).toBe(503);
    expect(unreachable.body).toMatchObject({ available: false, code: "session_check_failed" });

    const mock = createFetchMock();
    const wrongWorkspace = await handlePipelineWorkspaceRequest({
      request: makeRequest({ Cookie: "multica_auth=abc", "X-Workspace-Slug": "missing" }),
      apiBase: "http://api",
      fetchImpl: mock.fetchImpl,
      now: NOW,
    });
    expect(wrongWorkspace.status).toBe(403);
    expect(wrongWorkspace.body).toMatchObject({ available: false, code: "forbidden" });
  });

  it("aggregates all issue pages through the Multica API and forwards workspace headers", async () => {
    const mock = createFetchMock();
    const result = await handlePipelineWorkspaceRequest({
      request: makeRequest(
        {
          Cookie: "multica_auth=session-token",
          "X-Workspace-Slug": "pipeline",
        },
        "?q=MULT-&page_size=100",
      ),
      apiBase: "http://api/",
      fetchImpl: mock.fetchImpl,
      now: NOW,
    });
    expect(result.status).toBe(200);
    if (result.body.available !== true) throw new Error("expected available envelope");
    expect(result.body.available).toBe(true);
    expect(result.body.workspace.id).toBe("ws-1");
    expect(result.body.total_all).toBe(105);
    expect(result.body.list.total).toBe(6);
    expect(result.body.list.page_size).toBe(100);
    expect(result.body.list.items.map((item) => item.identifier).sort()).toEqual([
      "MULT-1",
      "MULT-2",
      "MULT-3",
      "MULT-4",
      "MULT-5",
      "MULT-6",
    ]);

    const issueCalls = mock.calls.filter((call) => call.url.includes("/api/issues?"));
    expect(issueCalls).toHaveLength(2);
    expect(issueCalls[0]?.url).toContain("limit=100&offset=0&sort=updated_at&direction=desc");
    expect(issueCalls[1]?.url).toContain("limit=100&offset=100");
    expect(issueCalls[0]?.headers.Cookie).toBe("multica_auth=session-token");
    expect(issueCalls[0]?.headers["X-Workspace-Slug"]).toBe("pipeline");
    expect(issueCalls[0]?.headers["X-Workspace-ID"]).toBe("ws-1");
    const projectsCall = mock.calls.find((call) => call.url.endsWith("/api/projects"));
    expect(projectsCall?.headers["X-Workspace-ID"]).toBe("ws-1");
  });

  it("degrades directory lookups without failing the workspace payload", async () => {
    const mock = createFetchMock({
      membersStatus: 500,
      agentsStatus: 403,
      squadsStatus: 500,
    });
    const result = await handlePipelineWorkspaceRequest({
      request: makeRequest(
        { Cookie: "multica_auth=abc", "X-Workspace-Slug": "pipeline" },
        "?q=MULT-1",
      ),
      apiBase: "http://api",
      fetchImpl: mock.fetchImpl,
      now: NOW,
    });
    expect(result.status).toBe(200);
    if (result.body.available !== true) throw new Error("expected available envelope");
    const item = result.body.list.items[0];
    expect(item?.identifier).toBe("MULT-1");
    expect(item?.assignee_type).toBe("member");
    expect(item?.assignee_name).toBeNull();
    expect(item?.project_title).toBe("流水线定制");
  });

  it("returns an explicit unavailable envelope when issues cannot be read", async () => {
    const failing = createFetchMock({ issuesStatus: 500 });
    const result = await handlePipelineWorkspaceRequest({
      request: makeRequest({ Cookie: "multica_auth=abc", "X-Workspace-Slug": "pipeline" }),
      apiBase: "http://api",
      fetchImpl: failing.fetchImpl,
      now: NOW,
    });
    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({
      available: false,
      code: "workspace_unavailable",
    });

    const expired = createFetchMock({ issuesStatus: 401 });
    const unauthorized = await handlePipelineWorkspaceRequest({
      request: makeRequest({ Cookie: "multica_auth=abc", "X-Workspace-Slug": "pipeline" }),
      apiBase: "http://api",
      fetchImpl: expired.fetchImpl,
      now: NOW,
    });
    expect(unauthorized.status).toBe(403);
    expect(unauthorized.body).toMatchObject({ available: false, code: "forbidden" });
  });

  it("reports truncation instead of silently dropping work items past the scan cap", async () => {
    const huge = Array.from({ length: 100 * 100 + 5 }, (_, index) =>
      baseIssue({ id: `h${index}`, identifier: `OLD-${index}`, title: `历史条目 ${index}` }),
    );
    const mock = createFetchMock({ issues: huge });
    const result = await handlePipelineWorkspaceRequest({
      request: makeRequest(
        { Cookie: "multica_auth=abc", "X-Workspace-Slug": "pipeline" },
        "?page_size=25",
      ),
      apiBase: "http://api",
      fetchImpl: mock.fetchImpl,
      now: NOW,
    });
    expect(result.status).toBe(200);
    if (result.body.available !== true) throw new Error("expected available envelope");
    expect(result.body.truncated).toBe(true);
    expect(result.body.total_all).toBe(100 * 100);
  });
});
