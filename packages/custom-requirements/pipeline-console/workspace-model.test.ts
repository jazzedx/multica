// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildConsoleHash, parseConsoleHash } from "./model";
import {
  buildWorkspaceRunIndex,
  lookupWorkspaceRun,
  normalizeWorkspaceFilters,
  parseWorkspaceEnvelope,
  WORKSPACE_ENDPOINT,
  WORKSPACE_PAGE_SIZE,
  workspaceAssigneeLabel,
  workspaceChainStageOf,
  workspaceProjectLabel,
  workspaceStatusLabel,
  workspaceStatusTone,
  type WorkspaceEnvelopeAvailable,
  type WorkspaceNodeRef,
  type WorkspaceRunRef,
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
        is_requirement: false,
        has_description: false,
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
      is_requirement: false,
      has_description: false,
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
    expect(
      workspaceStatusLabel({ status: "backlog", status_name: "", status_category: "unstarted" }),
    ).toBe("需求池");
    expect(
      workspaceStatusLabel({ status: "flow_self_review", status_name: "", status_category: "started" }),
    ).toBe("AI 代码自审");
  });

  it("derives the shared chain stage for requirement rows only", () => {
    const item = ENVELOPE.list.items[0]!;
    expect(workspaceChainStageOf(item)).toBeNull();
    const requirementWithBody = {
      ...item,
      status: "backlog",
      is_requirement: true,
      has_description: true,
    };
    expect(workspaceChainStageOf(requirementWithBody)).toMatchObject({
      key: "scope",
      label: "范围确认",
      traceHint: "底层门禁：G2「范围确认」（未读取门禁记录）",
    });
    expect(
      workspaceChainStageOf({ ...item, status: "backlog", is_requirement: true, has_description: false }),
    ).toMatchObject({ key: "research", label: "调研" });
    expect(
      workspaceChainStageOf({
        ...item,
        status: "flow_dev",
        is_requirement: true,
        has_description: true,
      }),
    ).toMatchObject({ key: "develop", label: "研发" });
  });

  it("normalizes the derived is_requirement/has_description flags from the server", () => {
    const parsed = parseWorkspaceEnvelope({
      ...ENVELOPE,
      list: {
        ...ENVELOPE.list,
        items: [
          {
            ...ENVELOPE.list.items[0],
            is_requirement: true,
            has_description: true,
          },
          {
            ...ENVELOPE.list.items[0],
            id: "i2",
            identifier: "MULT-2",
            is_requirement: "yes",
            has_description: 1,
          },
        ],
      },
    });
    if (!parsed || !parsed.available) throw new Error("expected available");
    expect(parsed.list.items[0]).toMatchObject({ is_requirement: true, has_description: true });
    expect(parsed.list.items[1]).toMatchObject({ is_requirement: false, has_description: false });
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
    expect(parseConsoleHash("#view=run&run=run-m1-196&node=abc&tab=timeline")).toEqual({
      view: "run",
      run: "run-m1-196",
      node: "abc",
      tab: "timeline",
    });
    expect(parseConsoleHash("")).toEqual({
      view: "overview",
      run: null,
      node: null,
      tab: "dag",
    });
  });

  it("matches work items to their pipeline run by root issue or dispatched node", () => {
    const nodes: WorkspaceNodeRef[] = [{ id: "n-child", identifier: "MULT-3" }];
    const run = (
      overrides: Partial<WorkspaceRunRef> & Pick<WorkspaceRunRef, "id">,
    ): WorkspaceRunRef => ({
      title: "运行",
      status: "in_progress",
      updated_at: "2026-12-21T10:00:00.000Z",
      root_issue: { id: "issue-root", identifier: "MULT-100" },
      node_ids: [],
      ...overrides,
    });
    const runs: WorkspaceRunRef[] = [
      run({
        id: "run-old",
        updated_at: "2026-12-20T10:00:00.000Z",
        root_issue: { id: "i1", identifier: "MULT-1" },
      }),
      run({
        id: "run-new",
        status: "waiting_confirmation",
        updated_at: "2026-12-21T10:00:00.000Z",
        root_issue: { id: "i1", identifier: "MULT-1" },
      }),
      run({
        id: "run-node",
        status: "delivered",
        updated_at: "2026-12-21T11:00:00.000Z",
        root_issue: { id: "root-other", identifier: "MULT-999" },
        node_ids: ["n-child"],
      }),
    ];
    const index = buildWorkspaceRunIndex(runs, nodes);
    expect(lookupWorkspaceRun(index, { id: "i1", identifier: "MULT-1" })).toMatchObject({
      runId: "run-new",
      status: "waiting_confirmation",
      nodeId: null,
    });
    expect(lookupWorkspaceRun(index, { id: "i1", identifier: "MULT-OLD" })?.runId).toBe("run-new");
    expect(lookupWorkspaceRun(index, { id: "other-id", identifier: " mult-1 " })?.runId).toBe(
      "run-new",
    );
    expect(lookupWorkspaceRun(index, { id: "i3", identifier: "MULT-3" })).toMatchObject({
      runId: "run-node",
      status: "delivered",
      nodeId: "n-child",
    });
    expect(lookupWorkspaceRun(index, { id: "i9", identifier: "MULT-9" })).toBeNull();
  });

  it("prefers the root issue link over a node link when runs share the same update time", () => {
    const nodes: WorkspaceNodeRef[] = [{ id: "n-child", identifier: "MULT-1" }];
    const runs: WorkspaceRunRef[] = [
      {
        id: "run-node",
        title: "子节点运行",
        status: "in_progress",
        updated_at: "2026-12-21T10:00:00.000Z",
        root_issue: { id: "root-other", identifier: "MULT-999" },
        node_ids: ["n-child"],
      },
      {
        id: "run-root",
        title: "入口运行",
        status: "in_progress",
        updated_at: "2026-12-21T10:00:00.000Z",
        root_issue: { id: "i1", identifier: "MULT-1" },
        node_ids: [],
      },
    ];
    const index = buildWorkspaceRunIndex(runs, nodes);
    expect(lookupWorkspaceRun(index, { id: "other-id", identifier: "MULT-1" })).toMatchObject({
      runId: "run-root",
      nodeId: null,
    });
  });
});
