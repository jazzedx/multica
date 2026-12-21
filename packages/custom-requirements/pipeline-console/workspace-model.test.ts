// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildConsoleHash, parseConsoleHash } from "./model";
import {
  normalizeWorkspaceFilters,
  parseWorkspaceEnvelope,
  WORKSPACE_ENDPOINT,
  WORKSPACE_PAGE_SIZE,
  workspaceAssigneeLabel,
  workspaceProjectLabel,
  workspaceStatusLabel,
  workspaceStatusTone,
  type WorkspaceEnvelopeAvailable,
} from "./workspace-model";

const ENVELOPE: WorkspaceEnvelopeAvailable = {
  available: true,
  workspace: { id: "ws-1", name: "流水线定制", slug: "pipeline", issue_prefix: "MULT" },
  generated_at: "2026-12-21T12:00:00.000Z",
  metrics: {
    total: 105,
    projects: 2,
    in_progress: 2,
    done: 1,
    not_started: 101,
    closed: 1,
    updated_last_7d: 4,
    by_category: { unstarted: 101, started: 2, done: 1, closed: 1 },
  },
  projects: [
    {
      id: "p2",
      key: "p2",
      title: "线性研发流水线",
      total: 101,
      done: 0,
      in_progress: 1,
      not_started: 99,
      closed: 1,
      progress: 0,
    },
    {
      id: null,
      key: "unassigned",
      title: "未归属项目",
      total: 1,
      done: 1,
      in_progress: 0,
      not_started: 0,
      closed: 0,
      progress: 100,
    },
  ],
  list: {
    items: [
      {
        id: "i1",
        identifier: "MULT-1",
        title: "修复登录问题",
        status: "in_progress",
        status_name: "",
        status_category: "started",
        priority: "high",
        assignee_type: "member",
        assignee_id: "u1",
        assignee_name: "XHB",
        project_id: "p1",
        project_title: "流水线定制",
        parent_id: null,
        parent_identifier: null,
        created_at: "2026-12-16T12:00:00.000Z",
        updated_at: "2026-12-21T11:00:00.000Z",
        url: "/pipeline/issues/MULT-1",
      },
    ],
    total: 105,
    page: 1,
    page_size: 25,
    total_pages: 5,
    has_more: true,
  },
  filters: { q: "", status: "all", project: "all", page: 1, page_size: 25 },
  total_all: 105,
  truncated: false,
};

describe("workspace model helpers", () => {
  it("normalizes filter inputs and clamps pagination values", () => {
    expect(normalizeWorkspaceFilters({})).toEqual({
      q: "",
      status: "all",
      project: "all",
      page: 1,
      page_size: WORKSPACE_PAGE_SIZE,
    });
    expect(
      normalizeWorkspaceFilters({
        q: "  MULT-213  ",
        status: "STARTED",
        project: "p1",
        page: "2",
        page_size: "50",
      }),
    ).toEqual({ q: "MULT-213", status: "started", project: "p1", page: 2, page_size: 50 });

    expect(
      normalizeWorkspaceFilters({
        status: "bogus",
        page: "0",
        page_size: "1000",
      }),
    ).toEqual({ q: "", status: "all", project: "all", page: 1, page_size: WORKSPACE_PAGE_SIZE });

    expect(normalizeWorkspaceFilters({ page_size: "100" }).page_size).toBe(100);
    expect(normalizeWorkspaceFilters({ q: "x".repeat(300) }).q).toHaveLength(120);
  });

  it("keeps the endpoint off the /api proxy prefix", () => {
    expect(WORKSPACE_ENDPOINT).toBe("/pipeline-console/workspace");
    expect(WORKSPACE_ENDPOINT.startsWith("/api/")).toBe(false);
  });

  it("parses a valid available envelope and an explicit unavailable envelope", () => {
    expect(parseWorkspaceEnvelope(ENVELOPE)).toEqual(ENVELOPE);
    expect(
      parseWorkspaceEnvelope({ available: false, code: "forbidden", message: "无权限" }),
    ).toEqual({ available: false, code: "forbidden", message: "无权限" });
    expect(parseWorkspaceEnvelope({ available: true, workspace: {}, metrics: {}, list: {} })).toBeNull();
    expect(parseWorkspaceEnvelope({ available: true, workspace: { id: "ws-1" }, metrics: {}, list: {} })).not.toBeNull();
    expect(parseWorkspaceEnvelope(null)).toBeNull();
    expect(parseWorkspaceEnvelope({ available: "yes" })).toBeNull();
  });

  it("defaults malformed optional fields defensively", () => {
    const parsed = parseWorkspaceEnvelope({
      available: true,
      workspace: { id: "ws-1", name: "空间", slug: "s", issue_prefix: "S" },
      metrics: { total: "oops" },
      projects: [{ id: "p1", title: "项目", total: 2, done: 1 }],
      list: {
        items: [
          { id: "i1", identifier: "S-1", title: "t", assignee_id: "u1", assignee_type: "weird" },
        ],
        total: 1,
        page: 0,
        page_size: 0,
      },
    });
    expect(parsed?.available).toBe(true);
    if (!parsed || !parsed.available) throw new Error("expected available");
    expect(parsed.metrics.total).toBe(0);
    expect(parsed.projects[0]).toMatchObject({ id: "p1", key: "p1", progress: 0 });
    expect(parsed.list.page).toBe(1);
    expect(parsed.list.page_size).toBe(WORKSPACE_PAGE_SIZE);
    expect(parsed.list.items[0]).toMatchObject({
      status_category: "unstarted",
      assignee_type: "unknown",
      url: "",
    });
    expect(parsed.truncated).toBe(false);
  });

  it("formats status, assignee and project labels without fabricating unknown names", () => {
    const item = ENVELOPE.list.items[0];
    if (!item) throw new Error("fixture item missing");
    expect(workspaceStatusLabel(item)).toBe("进行中");
    expect(workspaceStatusTone("done")).toBe("green");
    expect(workspaceStatusTone("started")).toBe("indigo");
    expect(workspaceAssigneeLabel(item)).toBe("XHB");
    expect(workspaceAssigneeLabel({ assignee_id: "a1", assignee_type: "agent", assignee_name: null })).toBe(
      "Agent",
    );
    expect(workspaceAssigneeLabel({ assignee_id: null, assignee_type: null, assignee_name: null })).toBe(
      "未分配",
    );
    expect(workspaceProjectLabel(item)).toBe("流水线定制");
    expect(
      workspaceProjectLabel({ project_id: "abcdefgh1234", project_title: null }),
    ).toBe("项目 abcdefgh");
    expect(workspaceProjectLabel({ project_id: null, project_title: null })).toBe("未归属项目");
    expect(
      workspaceStatusLabel({ status: "custom_review", status_name: "定制评审", status_category: "started" }),
    ).toBe("定制评审");
  });

  it("round-trips workspace view filters through the URL hash without changing old routes", () => {
    expect(parseConsoleHash("#view=workspace&q=MULT&status=started&project=p1&page=3")).toEqual({
      view: "workspace",
      run: null,
      node: null,
      tab: "dag",
      q: "MULT",
      status: "started",
      project: "p1",
      page: 3,
    });
    expect(
      buildConsoleHash({
        view: "workspace",
        q: "MULT",
        status: "started",
        project: "p1",
        page: 3,
      }),
    ).toBe("#view=workspace&q=MULT&status=started&project=p1&page=3");
    expect(buildConsoleHash({ view: "workspace", status: "all", project: "all", page: 1 })).toBe(
      "#view=workspace",
    );
    // Workspace params do not leak into other views and existing routes parse unchanged.
    expect(buildConsoleHash({ view: "overview", q: "MULT", status: "started" })).toBe(
      "#view=overview",
    );
    expect(parseConsoleHash("#view=run&run=run-m1-196&node=abc&tab=evidence")).toEqual({
      view: "run",
      run: "run-m1-196",
      node: "abc",
      tab: "evidence",
    });
    expect(parseConsoleHash("")).toEqual({
      view: "overview",
      run: null,
      node: null,
      tab: "dag",
    });
  });
});
