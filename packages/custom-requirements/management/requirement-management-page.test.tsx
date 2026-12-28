// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  Issue,
  IssueProperty,
  IssueStatusEntry,
  IssueWorkflow,
  Label,
  Project,
} from "@multica/core/types";

const mocks = vi.hoisted(() => ({
  issues: [] as Issue[],
  total: 0,
  listError: false,
  projects: [] as Project[],
  workflows: [] as IssueWorkflow[],
  statuses: [] as IssueStatusEntry[],
  properties: [] as IssueProperty[],
  labels: [] as Label[],
  childrenByParent: new Map<string, Issue[]>(),
  createPayloads: [] as Record<string, unknown>[],
  navUrl: "/acme/cockpit/requirements",
  listeners: new Set<() => void>(),
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/paths", () => ({
  useRequiredWorkspaceSlug: () => "acme",
  paths: {
    workspace: (slug: string) => ({
      cockpitRequirements: () => `/${slug}/cockpit/requirements`,
      cockpitWorkbench: (workbench: string) => `/${slug}/cockpit/${workbench}`,
      requirementWorkbench: (issueId: string) => `/${slug}/requirements/collab/${issueId}`,
    }),
  },
}));

vi.mock("@multica/views/navigation", async () => {
  const React = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => {
      mocks.listeners.delete(listener);
    };
  };
  const navigate = (url: string) => {
    mocks.navUrl = url;
    for (const listener of mocks.listeners) listener();
  };
  return {
    useOptionalNavigation: () => {
      const url = React.useSyncExternalStore(
        subscribe,
        () => mocks.navUrl,
        () => mocks.navUrl,
      );
      const parsed = new URL(url, "http://local");
      return {
        pathname: parsed.pathname,
        searchParams: parsed.searchParams,
        push: navigate,
        replace: navigate,
        back: () => undefined,
        hash: "",
        getShareableUrl: (path: string) => path,
      };
    },
  };
});

vi.mock("@multica/core/labels/queries", () => ({
  labelListOptions: () => ({
    queryKey: ["test-labels"],
    queryFn: async () => mocks.labels,
  }),
}));

vi.mock("@multica/core/properties", () => ({
  propertyListOptions: () => ({
    queryKey: ["test-properties"],
    queryFn: async () => mocks.properties,
  }),
}));

vi.mock("@multica/core/projects/queries", () => ({
  projectListOptions: () => ({
    queryKey: ["test-projects"],
    queryFn: async () => mocks.projects,
  }),
}));

vi.mock("@multica/core/issue-statuses", () => ({
  issueStatusListOptions: () => ({
    queryKey: ["test-statuses"],
    queryFn: async () => mocks.statuses,
  }),
}));

vi.mock("@multica/core/issue-workflows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/issue-workflows")>();
  return {
    ...actual,
    issueWorkflowListOptions: () => ({
      queryKey: ["test-workflows"],
      queryFn: async () => mocks.workflows,
    }),
  };
});

vi.mock("@multica/core/issues", () => ({
  childIssueProgressOptions: () => ({
    queryKey: ["test-progress"],
    queryFn: async () => new Map(),
  }),
  childrenByParentsOptions: (_wsId: string, parentIds: readonly string[]) => ({
    queryKey: ["test-children", ...parentIds],
    queryFn: async () => mocks.childrenByParent,
  }),
  useCreateIssue: () => ({
    mutateAsync: async (payload: Record<string, unknown>) => {
      mocks.createPayloads.push(payload);
      return { id: "issue-new", identifier: "REQ-200", title: String(payload.title ?? "") };
    },
  }),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    listIssues: async () => {
      if (mocks.listError) throw new Error("boom");
      return { issues: mocks.issues, total: mocks.total };
    },
    listComments: async () => [],
    getChildIssueProgress: async () => ({ progress: [] }),
    listIssueStatuses: async () => ({ statuses: mocks.statuses, total: mocks.statuses.length }),
    listIssueWorkflows: async () => ({ workflows: mocks.workflows, total: mocks.workflows.length }),
  },
}));

import { MANAGEMENT_COPY as COPY } from "./copy";
import { RequirementManagementPage } from "./requirement-management-page";

const REQ_LABEL = { id: "l-req", name: "需求", color: "#000" } as Label;
const SOURCE_LABEL = { id: "l-src-customer", name: "来源:客户", color: "#000" } as Label;

function issue(overrides: Partial<Issue>): Issue {
  return {
    id: "issue-1",
    workspace_id: "ws-1",
    number: 101,
    identifier: "REQ-101",
    title: "订单导出与批量对账",
    description: "## 来源追溯\n\n- 来源：客户\n- 素材：MAT-001",
    status: "backlog",
    status_category: "unstarted",
    status_name: "待办",
    priority: "high",
    assignee_type: null,
    assignee_id: null,
    creator_type: "member",
    creator_id: "m-1",
    parent_issue_id: null,
    project_id: "p1",
    position: 0,
    stage: null,
    start_date: null,
    due_date: null,
    metadata: {},
    properties: {},
    labels: [REQ_LABEL],
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

function project(id: string, title: string, workflowId?: string): Project {
  return {
    id,
    workspace_id: "ws-1",
    title,
    visibility: "workspace",
    description: null,
    icon: null,
    status: "planned",
    priority: "none",
    lead_type: null,
    lead_id: null,
    start_date: null,
    due_date: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    issue_count: 0,
    done_count: 0,
    resource_count: 0,
    ...(workflowId ? { workflow_id: workflowId } : {}),
  };
}

function status(key: string, name: string, category: IssueStatusEntry["category"]): IssueStatusEntry {
  return {
    id: `status-${key}`,
    workspace_id: "ws-1",
    key,
    name,
    description: "",
    category,
    color: "#000",
    is_system: true,
    position: 0,
    archived_at: null,
  } as IssueStatusEntry;
}

function setupFixtures() {
  mocks.labels = [REQ_LABEL, SOURCE_LABEL];
  mocks.properties = [
    {
      id: "prop-level",
      workspace_id: "ws-1",
      name: "需求层级",
      type: "select",
      config: {
        options: [
          { id: "opt-l0", name: "L0 包需求", color: "#000" },
          { id: "opt-l1", name: "L1 Feature/Story", color: "#000" },
          { id: "opt-l2", name: "L2 Task", color: "#000" },
        ],
      },
    } as IssueProperty,
    {
      id: "prop-req-type",
      workspace_id: "ws-1",
      name: "需求类型",
      type: "select",
      config: { options: [{ id: "opt-standard", name: "标准", color: "#000" }] },
    } as IssueProperty,
    {
      id: "prop-start",
      workspace_id: "ws-1",
      name: "起始阶段",
      type: "select",
      config: { options: [{ id: "opt-research", name: "调研", color: "#000" }] },
    } as IssueProperty,
  ];
  mocks.projects = [
    project("p1", "订单中台", "wf-linear"),
    project("p2", "会员中心"),
  ];
  mocks.statuses = [
    status("backlog", "待办", "unstarted"),
    status("design_spec", "方案设计", "started"),
    status("ready", "待交付", "started"),
    status("flow_design", "方案设计", "started"),
    status("flow_dev", "开发中", "started"),
    status("flow_review", "人工验收", "started"),
    status("blocked", "阻塞/需介入", "started"),
    status("done", "已完成", "done"),
  ];
  mocks.workflows = [
    {
      id: "wf-default",
      workspace_id: "ws-1",
      name: "默认工作流",
      description: "",
      is_default: true,
      owner_id: null,
      steps: [{ status_key: "todo", handler: { type: "none" }, instructions: "" }],
      project_ids: [],
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    },
    {
      id: "wf-linear",
      workspace_id: "ws-1",
      name: "线性研发流水线",
      description: "",
      is_default: false,
      owner_id: null,
      steps: [
        { status_key: "flow_design", handler: { type: "none" }, instructions: "" },
        { status_key: "flow_dev", handler: { type: "none" }, instructions: "" },
        { status_key: "done", handler: { type: "none" }, instructions: "" },
      ],
      project_ids: ["p1"],
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    },
  ];
  mocks.issues = [
    issue({ id: "issue-101", properties: { "prop-level": "opt-l0" } }),
    issue({
      id: "issue-104",
      number: 104,
      identifier: "REQ-104",
      title: "导出任务中心",
      description: "Feature 描述",
      status: "ready",
      status_name: "待交付",
      priority: "medium",
      parent_issue_id: "issue-101",
      properties: {
        "prop-level": "opt-l1",
        "prop-req-type": "opt-standard",
        "prop-start": "opt-research",
      },
      created_at: "2026-12-05T00:00:00Z",
      updated_at: "2026-12-09T00:00:00Z",
    }),
    issue({
      id: "issue-098",
      number: 98,
      identifier: "REQ-098",
      title: "会员积分互通",
      description: "## 来源追溯\n\n- 来源：内部",
      status: "flow_review",
      status_name: "人工验收",
      priority: "low",
      properties: { "prop-level": "opt-l0" },
      created_at: "2026-12-02T00:00:00Z",
      updated_at: "2026-12-08T00:00:00Z",
    }),
  ];
  mocks.total = 3;
  mocks.childrenByParent = new Map([
    [
      "issue-104",
      [
        issue({
          id: "dev-uuid-1",
          number: 238,
          identifier: "MULT-238",
          title: "实现订单导出接口",
          description: null,
          status: "flow_dev",
          status_name: "开发中",
          parent_issue_id: "issue-104",
          labels: [],
          created_at: "2026-12-11T00:00:00Z",
          updated_at: "2026-12-12T00:00:00Z",
        }),
      ],
    ],
  ]);
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RequirementManagementPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.navUrl = "/acme/cockpit/requirements";
  mocks.listError = false;
  mocks.listeners.clear();
  mocks.createPayloads = [];
  setupFixtures();
});

afterEach(() => {
  cleanup();
});

describe("RequirementManagementPage", () => {
  it("renders the Epic ledger with compact stats, tabs, child rows and chain detail", async () => {
    renderPage();
    expect(await screen.findByText("订单导出与批量对账")).toBeTruthy();
    expect((await screen.findAllByText(/MULT-238/)).length).toBeGreaterThan(0);
    expect(screen.getByText("会员积分互通")).toBeTruthy();

    expect(screen.getByRole("heading", { name: COPY.pageTitle })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /全部/ }).textContent).toContain("2");
    expect(screen.getByRole("tab", { name: /范围确认/ }).textContent).toContain("1");
    expect(screen.getByRole("tab", { name: /发布/ }).textContent).toContain("1");
    expect(screen.getByRole("tab", { name: /调研/ }).textContent).toContain("0");
    const stageBadge = document.querySelector(
      '[data-requirement="REQ-101"] [data-chain-stage="scope"]',
    );
    expect(stageBadge?.textContent).toBe("范围确认");

    const stats = screen.getByLabelText(COPY.statsLabel);
    expect(stats.textContent).toContain("待创建 Issue 0");
    expect(stats.textContent).toContain("研发 Issue 1");
    expect(stats.textContent).toContain("进行中 1 · 已完成 0");
    expect(stats.textContent).toContain("阻塞 0");
    expect(screen.queryByText("需关注")).toBeNull();
    expect(screen.queryByText(/当前筛选共/)).toBeNull();

    const epicRow = document.querySelector('[data-requirement="REQ-101"]');
    const childRow = document.querySelector('[data-requirement="REQ-104"]');
    expect(epicRow).toBeTruthy();
    expect(childRow).toBeTruthy();
    expect(childRow?.getAttribute("data-parent")).toBe("REQ-101");

    fireEvent.click(childRow as HTMLElement);
    await waitFor(() => expect(mocks.navUrl).toContain("req=REQ-104"));
    const detail = await screen.findByRole("dialog", { name: COPY.detail.title });
    expect(within(detail).getByRole("heading", { name: "导出任务中心" })).toBeTruthy();
    expect(within(detail).getByText("MULT-238")).toBeTruthy();
    expect(within(detail).getByText("实现订单导出接口")).toBeTruthy();
    expect(within(detail).getByText("线性研发流水线")).toBeTruthy();
    for (const section of [
      COPY.detail.chainTitle,
      COPY.detail.traceTitle,
      COPY.detail.docsTitle,
      COPY.detail.devIssueTitle,
      COPY.detail.timelineTitle,
    ]) {
      expect(within(detail).getByRole("region", { name: section })).toBeTruthy();
    }
  });

  it("renders four table columns without source or docs columns", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    await screen.findAllByText(/MULT-238/);

    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(4);
    expect(headers.map((header) => header.textContent)).toEqual([
      COPY.columns.requirement,
      COPY.columns.progress,
      COPY.columns.devIssues,
      COPY.columns.updated,
    ]);
    expect(screen.queryByRole("columnheader", { name: "来源" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "文档 / 拆分" })).toBeNull();

    const table = screen.getByRole("table");
    expect(table.className).toContain("table-fixed");
    expect(table.className).not.toContain("min-w-[1120px]");

    const epicRow = document.querySelector('[data-requirement="REQ-101"]') as HTMLElement;
    const requirementCell = within(epicRow).getAllByRole("cell")[0] as HTMLElement;
    expect(
      within(requirementCell).getByRole("button", { name: COPY.collapseEpic("REQ-101") }),
    ).toBeTruthy();

    const chip = document.querySelector('[data-dev-issue="MULT-238"]') as HTMLElement;
    expect(chip.className).toContain("whitespace-nowrap");
    expect(screen.queryByText(COPY.phaseHints.develop)).toBeNull();
  });

  it("keeps the table full width and shows no placeholder until a row is selected", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");

    expect(document.querySelector("[data-requirement-table]")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(COPY.detail.title)).toBeNull();
    expect(document.querySelector("[data-detail-requirement]")).toBeNull();
    expect(document.querySelector(".xl\\:w-\\[372px\\]")).toBeNull();

    fireEvent.click(document.querySelector('[data-requirement="REQ-104"]') as HTMLElement);
    const detail = await screen.findByRole("dialog", { name: COPY.detail.title });
    expect(detail.querySelector("[data-detail-requirement]")).toBeTruthy();
  });

  it("renders the detail only inside the sheet dialog, with no stacked detail pane", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    fireEvent.click(document.querySelector('[data-requirement="REQ-104"]') as HTMLElement);
    const detail = await screen.findByRole("dialog", { name: COPY.detail.title });

    const rendered = document.querySelectorAll("[data-detail-requirement]");
    expect(rendered).toHaveLength(1);
    expect(detail.contains(rendered[0] as HTMLElement)).toBe(true);
    expect(document.querySelector("[data-requirement-table] [data-detail-requirement]")).toBeNull();
  });

  it("closes the sheet and removes req from the URL while keeping other filters", async () => {
    mocks.navUrl = "/acme/cockpit/requirements?phase=scope&req=REQ-104";
    renderPage();
    const detail = await screen.findByRole("dialog", { name: COPY.detail.title });

    fireEvent.click(within(detail).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(mocks.navUrl).toBe("/acme/cockpit/requirements?phase=scope"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.querySelector('[data-requirement="REQ-104"]')?.getAttribute("data-selected")).toBe(
      "false",
    );
  });

  it("returns focus to the triggering row after closing and ignores the expand button", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");

    fireEvent.click(screen.getByRole("button", { name: COPY.collapseEpic("REQ-101") }));
    expect(mocks.navUrl).not.toContain("req=");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: COPY.expandEpic("REQ-101") }));

    const row = document.querySelector('[data-requirement="REQ-104"]') as HTMLElement;
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    await waitFor(() => expect(mocks.navUrl).toContain("req=REQ-104"));
    const detail = await screen.findByRole("dialog", { name: COPY.detail.title });

    fireEvent.keyDown(detail, { key: "Escape" });
    await waitFor(() => expect(mocks.navUrl).toBe("/acme/cockpit/requirements"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));

    fireEvent.keyDown(row, { key: " " });
    await waitFor(() => expect(mocks.navUrl).toContain("req=REQ-104"));
    await screen.findByRole("dialog", { name: COPY.detail.title });
  });

  it("falls back to the table container when the closed row is hidden by filters", async () => {
    mocks.navUrl = "/acme/cockpit/requirements?req=REQ-104&phase=done";
    renderPage();
    const detail = await screen.findByRole("dialog", { name: COPY.detail.title });
    expect(within(detail).getByText(COPY.hiddenNotice)).toBeTruthy();

    fireEvent.keyDown(detail, { key: "Escape" });
    await waitFor(() => expect(mocks.navUrl).toBe("/acme/cockpit/requirements?phase=done"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector("[data-requirement-table]")),
    );
  });

  it("keeps the compact stats in sync with phase tabs and filters", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    const stats = () => screen.getByLabelText(COPY.statsLabel).textContent ?? "";

    fireEvent.change(screen.getByLabelText(COPY.searchLabel), { target: { value: "会员" } });
    await waitFor(() => expect(mocks.navUrl).toContain("q="));
    expect(await screen.findByText("会员积分互通")).toBeTruthy();
    await waitFor(() => expect(stats()).toContain("研发 Issue 0"));
    expect(stats()).toContain("待创建 Issue 0");
    expect(stats()).toContain("阻塞 0");

    fireEvent.click(screen.getByRole("button", { name: COPY.clearFilters }));
    await waitFor(() => expect(mocks.navUrl).toBe("/acme/cockpit/requirements"));
    expect(stats()).toContain("研发 Issue 1");

    fireEvent.click(screen.getByRole("tab", { name: /已交付/ }));
    await waitFor(() => expect(mocks.navUrl).toContain("phase=done"));
    expect(await screen.findByText(COPY.noMatch)).toBeTruthy();
    expect(stats()).toContain("研发 Issue 0");
  });

  it("uses the same blocked rule for the compact stat and the blocked filter", async () => {
    mocks.childrenByParent = new Map([
      [
        "issue-104",
        [
          issue({
            id: "dev-uuid-1",
            number: 238,
            identifier: "MULT-238",
            title: "实现订单导出接口",
            description: null,
            status: "blocked",
            status_name: "阻塞/需介入",
            parent_issue_id: "issue-104",
            labels: [],
            created_at: "2026-12-11T00:00:00Z",
            updated_at: "2026-12-12T00:00:00Z",
          }),
        ],
      ],
    ]);
    renderPage();
    await screen.findByText("订单导出与批量对账");
    await waitFor(() =>
      expect(screen.getByLabelText(COPY.statsLabel).textContent).toContain("阻塞 1"),
    );

    fireEvent.click(screen.getByLabelText(COPY.blockedLabel));
    await waitFor(() => expect(mocks.navUrl).toContain("blocked=1"));
    await waitFor(() => expect(screen.getByLabelText(COPY.statsLabel).textContent).toContain("阻塞 1"));
    expect(document.querySelector('[data-requirement="REQ-101"]')).toBeTruthy();
    expect(document.querySelector('[data-requirement="REQ-098"]')).toBeNull();
  });

  it("collapses and expands an Epic's Feature/Story children", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    expect(document.querySelector('[data-requirement="REQ-104"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: COPY.collapseEpic("REQ-101") }));
    expect(document.querySelector('[data-requirement="REQ-104"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: COPY.expandEpic("REQ-101") }));
    expect(document.querySelector('[data-requirement="REQ-104"]')).toBeTruthy();
  });

  it("filters by phase tab, search text and the blocked switch through the URL", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");

    fireEvent.click(screen.getByRole("tab", { name: /发布/ }));
    await waitFor(() => expect(mocks.navUrl).toContain("phase=release"));
    expect(document.querySelector('[data-requirement="REQ-101"]')).toBeNull();
    expect(document.querySelector('[data-requirement="REQ-098"]')).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /全部/ }));
    await waitFor(() => expect(mocks.navUrl).not.toContain("phase="));

    fireEvent.change(screen.getByLabelText(COPY.searchLabel), { target: { value: "MULT-238" } });
    await waitFor(() => expect(mocks.navUrl).toContain("q=MULT-238"));
    expect(document.querySelector('[data-requirement="REQ-101"]')).toBeTruthy();
    expect(document.querySelector('[data-requirement="REQ-098"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: COPY.clearFilters }));
    await waitFor(() => expect(mocks.navUrl).toBe("/acme/cockpit/requirements"));

    fireEvent.click(screen.getByLabelText(COPY.blockedLabel));
    await waitFor(() => expect(mocks.navUrl).toContain("blocked=1"));
    expect(await screen.findByText(COPY.noMatch)).toBeTruthy();
  });

  it("keeps the detail open with a notice when filters hide the selected node", async () => {
    mocks.navUrl = "/acme/cockpit/requirements?req=REQ-104&phase=done";
    renderPage();
    const detail = await screen.findByRole("dialog", { name: COPY.detail.title });
    expect(await within(detail).findByRole("heading", { name: "导出任务中心" })).toBeTruthy();
    expect(within(detail).getByText(COPY.hiddenNotice)).toBeTruthy();
    expect(document.querySelector('[data-requirement="REQ-104"]')).toBeNull();

    fireEvent.click(within(detail).getByRole("button", { name: COPY.clearFilters }));
    await waitFor(() => expect(mocks.navUrl).toBe("/acme/cockpit/requirements?req=REQ-104"));
    expect(document.querySelector('[data-requirement="REQ-104"]')).toBeTruthy();
    expect(screen.getByRole("dialog", { name: COPY.detail.title })).toBeTruthy();
  });

  it("keeps one primary create action in the header and opens the manual dialog from the secondary button", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    const header = screen.getByRole("heading", { name: COPY.pageTitle }).closest("header")!;
    const primary = within(header).getByRole("button", { name: COPY.createEpic });
    const secondary = within(header).getByRole("button", { name: COPY.manualOpen });
    expect(primary.className).toContain("bg-primary");
    expect(secondary.className).not.toContain("bg-primary");
    expect(within(header).getAllByRole("button").filter((b) => b.className.includes("bg-primary"))).toEqual([
      primary,
    ]);

    fireEvent.click(primary);
    await waitFor(() => expect(mocks.navUrl).toContain("/acme/cockpit/research"));
    expect(mocks.navUrl).toContain("zone=output");

    fireEvent.click(secondary);
    expect(await screen.findByRole("dialog", { name: COPY.manualTitle })).toBeTruthy();
  });

  it("offers the docs workbench entry only in the selected Epic's detail panel", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    expect(screen.queryByRole("button", { name: COPY.detail.openDocs })).toBeNull();

    fireEvent.click(document.querySelector('[data-requirement="REQ-101"]') as HTMLElement);
    await waitFor(() => expect(mocks.navUrl).toContain("req=REQ-101"));
    const detail = await screen.findByLabelText(COPY.detail.title);
    fireEvent.click(within(detail).getByRole("button", { name: COPY.detail.openDocs }));
    await waitFor(() => expect(mocks.navUrl).toContain("/acme/cockpit/docs"));
    expect(mocks.navUrl).toContain("req=REQ-101");
    expect(mocks.navUrl).toContain("docsView=review");
  });

  it("shows the empty state with the same two create paths and hierarchy", async () => {
    mocks.issues = [];
    mocks.total = 0;
    renderPage();
    const empty = (await screen.findByText(COPY.emptyTitle)).closest("div")!;
    expect(screen.getByText(COPY.emptyHint)).toBeTruthy();
    const manual = within(empty).getByRole("button", { name: COPY.manualOpen });
    const create = within(empty).getByRole("button", { name: COPY.createEpic });
    expect(manual.className).not.toContain("bg-primary");
    expect(create.className).toContain("bg-primary");
    fireEvent.click(manual);
    expect(await screen.findByRole("dialog", { name: COPY.manualTitle })).toBeTruthy();
    fireEvent.click(create);
    await waitFor(() => expect(mocks.navUrl).toContain("/acme/cockpit/research"));
    expect(mocks.navUrl).toContain("zone=output");
  });

  it("explains an uninitialized workspace when the 需求 label is missing", async () => {
    mocks.labels = [];
    renderPage();
    expect(await screen.findByText(COPY.notSeededTitle)).toBeTruthy();
    expect(screen.getByText(COPY.notSeededHint)).toBeTruthy();
  });

  it("shows an error with retry instead of demo data when loading fails", async () => {
    mocks.listError = true;
    renderPage();
    expect(await screen.findByText(COPY.loadFailed)).toBeTruthy();
    const retry = screen.getByRole("button", { name: COPY.retry });
    mocks.listError = false;
    fireEvent.click(retry);
    expect(await screen.findByText("订单导出与批量对账")).toBeTruthy();
  });

  it("manually enters an Epic from the ledger with labels, L0 properties and source trace", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    fireEvent.click(screen.getByRole("button", { name: COPY.manualOpen }));
    const dialog = await screen.findByRole("dialog", { name: COPY.manualTitle });
    fireEvent.change(within(dialog).getByLabelText(COPY.manualTitleLabel), {
      target: { value: "手动录入的 Epic" },
    });
    fireEvent.change(within(dialog).getByLabelText(COPY.manualDescriptionLabel), {
      target: { value: "补充目标范围" },
    });
    fireEvent.change(within(dialog).getByLabelText(COPY.manualProjectLabel), {
      target: { value: "p1" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: COPY.manualCreate }));

    await waitFor(() => expect(mocks.createPayloads).toHaveLength(1));
    const payload = mocks.createPayloads[0] as {
      title: string;
      description: string;
      status: string;
      priority: string;
      project_id: string;
      label_ids: string[];
      properties: Record<string, string>;
    };
    expect(payload.title).toBe("手动录入的 Epic");
    expect(payload.description).toContain("补充目标范围");
    expect(payload.description).toContain("## 来源追溯");
    expect(payload.description).toContain("- 来源：客户");
    expect(payload.status).toBe("todo");
    expect(payload.priority).toBe("medium");
    expect(payload.project_id).toBe("p1");
    expect(payload.label_ids).toEqual(["l-req", "l-src-customer"]);
    expect(payload.properties).toEqual({
      "prop-level": "opt-l0",
      "prop-req-type": "opt-standard",
      "prop-start": "opt-research",
    });
    expect(await screen.findByText(COPY.manualCreated("REQ-200"))).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: COPY.manualTitle })).toBeNull(),
    );
  });

  it("validates a manual Epic title before creating", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    fireEvent.click(screen.getByRole("button", { name: COPY.manualOpen }));
    const dialog = await screen.findByRole("dialog", { name: COPY.manualTitle });
    fireEvent.click(within(dialog).getByRole("button", { name: COPY.manualCreate }));
    expect(await within(dialog).findByText(COPY.manualTitleRequired)).toBeTruthy();
    expect(mocks.createPayloads).toHaveLength(0);
  });

  it("requires a project for a manual Epic so the workbenches can display it", async () => {
    renderPage();
    await screen.findByText("订单导出与批量对账");
    fireEvent.click(screen.getByRole("button", { name: COPY.manualOpen }));
    const dialog = await screen.findByRole("dialog", { name: COPY.manualTitle });
    fireEvent.change(within(dialog).getByLabelText(COPY.manualTitleLabel), {
      target: { value: "无项目 Epic" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: COPY.manualCreate }));
    expect(await within(dialog).findByText(COPY.manualProjectRequired)).toBeTruthy();
    expect(mocks.createPayloads).toHaveLength(0);
  });

  it("opens the workbenches on the selected Epic's project", async () => {
    mocks.issues = mocks.issues.map((row) =>
      row.id === "issue-098" ? { ...row, project_id: "p2" } : row,
    );
    renderPage();
    await screen.findByText("会员积分互通");
    const row = document.querySelector('[data-requirement="REQ-098"]') as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: COPY.viewDocs }));
    await waitFor(() => expect(mocks.navUrl).toContain("/acme/cockpit/docs"));
    expect(mocks.navUrl).toContain("project=p2");
    expect(mocks.navUrl).toContain("req=REQ-098");
    expect(mocks.navUrl).toContain("docsView=review");

    const detail = await screen.findByRole("dialog", { name: COPY.detail.title });
    fireEvent.click(within(detail).getByRole("button", { name: COPY.detail.openResearch }));
    await waitFor(() => expect(mocks.navUrl).toContain("/acme/cockpit/research"));
    expect(mocks.navUrl).toContain("project=p2");
    expect(mocks.navUrl).toContain("req=REQ-098");
  });
});
