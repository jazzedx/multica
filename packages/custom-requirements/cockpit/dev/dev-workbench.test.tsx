// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue, IssueStatusEntry, IssueWorkflow, Project } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";

const mocks = vi.hoisted(() => ({
  projects: [] as Project[],
  workflows: [] as IssueWorkflow[],
  statuses: [] as IssueStatusEntry[],
  childrenByParent: new Map<string, Issue[]>(),
  createIssue: vi.fn(),
}));

vi.mock("@multica/core/issues", () => ({
  childIssuesOptions: () => ({
    queryKey: ["test-child-issues"],
    queryFn: async () => [],
  }),
  issueTimelineOptions: () => ({
    queryKey: ["test-timeline"],
    queryFn: async () => [],
  }),
  useUpdateIssue: () => ({ mutateAsync: vi.fn() }),
  childrenByParentsOptions: (_wsId: string, parentIds: readonly string[]) => ({
    queryKey: ["test-children-by-parents", ...parentIds],
    queryFn: async () => mocks.childrenByParent,
    enabled: parentIds.length > 0,
  }),
  useCreateIssue: () => ({ mutateAsync: mocks.createIssue, isPending: false }),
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

vi.mock("@multica/core/properties/queries", () => ({
  propertyListOptions: () => ({
    queryKey: ["test-properties"],
    queryFn: async () => [],
  }),
}));

const omacMock = vi.hoisted(() => ({
  props: [] as Array<Record<string, unknown>>,
}));

vi.mock("@multica/custom-omac", async () => {
  const { useState } = await import("react");
  return {
    OmacWorkspace: (props: Record<string, unknown>) => {
      const [draft, setDraft] = useState("");
      omacMock.props.push(props);
      const context = props.requirementContext as { id?: string } | null | undefined;
      return (
        <div
          data-testid="omac-workspace"
          data-parent={typeof props.initialParentIssueId === "string" ? props.initialParentIssueId : ""}
          data-project={typeof props.projectId === "string" ? props.projectId : ""}
          data-context={context?.id ?? ""}
          data-linked={typeof props.linkedRequirement === "object" && props.linkedRequirement
            ? (props.linkedRequirement as { id?: string }).id ?? ""
            : ""}
        >
          <textarea
            aria-label="愿望草稿"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
      );
    },
  };
});

const navPush = vi.hoisted(() => vi.fn());
vi.mock("@multica/views/navigation", () => ({
  useOptionalNavigation: () => ({ push: navPush }),
}));

vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({
    queryKey: ["test-agents"],
    queryFn: async () => [{ id: "agent-1", name: "开发助手", archived_at: null }],
  }),
  memberListOptions: () => ({
    queryKey: ["test-members"],
    queryFn: async () => [{ id: "member-1", name: "需求负责人", user_id: "u1" }],
  }),
}));

vi.mock("../research/use-knowledge-base", () => ({
  useProjectKnowledgeBase: () => ({
    catalog: null,
    isLoading: false,
    isError: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("../p3", () => ({
  GatePrecheckPanel: ({ gateId }: { gateId: string }) => (
    <div data-testid="gate-precheck-panel" data-gate={gateId} />
  ),
}));

vi.mock("../../collab", () => ({
  RequirementWorkbench: ({ issueId }: { issueId: string }) => (
    <div data-testid="legacy-collab" data-issue={issueId} />
  ),
}));

import { DEV_COPY } from "./copy";
import { DevWorkbench, type DevWorkbenchProps } from "./dev-workbench";
import { PendingAnalysisGroup } from "./pending-analysis-group";
const PROJECT: Project = {
  id: "p1",
  workspace_id: "ws-1",
  title: "项目一",
  visibility: "workspace",
  description: null,
  icon: null,
  status: "planned",
  priority: "none",
  lead_type: null,
  lead_id: null,
  start_date: null,
  due_date: null,
  created_at: "2026-12-15T00:00:00Z",
  updated_at: "2026-12-15T00:00:00Z",
  issue_count: 0,
  done_count: 0,
  resource_count: 0,
};

function requirement(overrides: Partial<WorkbenchRequirement> = {}): WorkbenchRequirement {
  return {
    id: "REQ-0235",
    issueId: "issue-uuid-5",
    projectId: "p1",
    title: "消息已读同步",
    group: "ai",
    statusKey: "station_7",
    status: "开发",
    priority: "必达",
    specStatus: "finalized",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    requirementType: "标准",
    startPhase: "调研",
    ...overrides,
  } as WorkbenchRequirement;
}

function renderWorkbench(overrides: Partial<DevWorkbenchProps> = {}) {
  const props: DevWorkbenchProps = {
    wsId: "ws-1",
    slug: "acme",
    project: PROJECT,
    requirements: [requirement()],
    selected: requirement(),
    contracts: [],
    prd: null,
    requirementContext: null,
    bridge: {} as DevWorkbenchProps["bridge"],
    omac: {
      state: { contracts: [] },
      setState: vi.fn(),
      connection: "connected",
      connectionError: null,
      reconnect: vi.fn(),
    } as unknown as DevWorkbenchProps["omac"],
    onSelectRequirement: vi.fn(),
    onChanged: vi.fn(),
    onOpenWorkbench: vi.fn(),
    ...overrides,
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DevWorkbench {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  omacMock.props.length = 0;
  navPush.mockClear();
});

describe("DevWorkbench collaboration workbench migration", () => {
  it("mounts the legacy collab workbench by default for the selected requirement", () => {
    renderWorkbench();
    const collab = screen.getByTestId("legacy-collab");
    expect(collab.getAttribute("data-issue")).toBe("issue-uuid-5");
    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.collab }).getAttribute("aria-selected"),
    ).toBe("true");
    const panel = screen.getByRole("tabpanel", { name: DEV_COPY.zoneLabels.collab });
    expect(within(panel).getByTestId("legacy-collab")).toBe(collab);
  });

  it("keeps the collab zone usable without a selected requirement", () => {
    renderWorkbench({ selected: null });
    expect(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.overview }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.collab }));
    const panel = screen.getByRole("tabpanel", { name: DEV_COPY.zoneLabels.collab });
    expect(within(panel).getByText(DEV_COPY.collabNoSelected)).toBeTruthy();
    expect(screen.queryByTestId("legacy-collab")).toBeNull();
  });

  it("switches to the embedded collab workbench from the delivery requirement view", () => {
    renderWorkbench();
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }));
    expect(screen.queryByTestId("legacy-collab")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: DEV_COPY.openDelivery }));
    expect(screen.getByTestId("legacy-collab").getAttribute("data-issue")).toBe("issue-uuid-5");
    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.collab }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("opens the delivery zone with the direct-input form when requested from the shell", () => {
    renderWorkbench({ requirements: [], selected: null, openDirectInput: true });
    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByRole("form", { name: DEV_COPY.directInputTitle })).toBeTruthy();
  });

  it("shows one gate badge and compresses empty delivery sections into single lines", () => {
    renderWorkbench();
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }));
    const detail = screen.getByLabelText(DEV_COPY.selectedTitle);
    expect(within(detail).getByText("当前门禁：粒度确认")).toBeTruthy();
    expect(within(detail).queryByText(/下一门禁/)).toBeNull();
    expect(within(detail).getByText("已通过：无")).toBeTruthy();
    expect(within(detail).getByText("尚未关联蓝图合同。")).toBeTruthy();
    expect(within(detail).queryByText(DEV_COPY.blueprintHint)).toBeNull();
    expect(within(detail).queryByText(DEV_COPY.devLoopHint)).toBeNull();
  });
  it("MULT-237: shows the linear node, owner, next step and sign-off deep link", async () => {
    const row = requirement({
      id: "MULT-237",
      issueId: "issue-237",
      title: "工作台状态投影补齐流水线节点",
      statusKey: "flow_design_review",
      status: "方案确认",
      pipelineOwner: { kind: "member", id: "member-1" },
    });
    renderWorkbench({ requirements: [row], selected: row });
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }));
    fireEvent.click(document.querySelector('[data-bucket="in_dev"]') as HTMLElement);
    const tr = document.querySelector('tr[data-requirement="MULT-237"]') as HTMLElement;
    expect(tr).toBeTruthy();
    expect(tr.getAttribute("data-node-key")).toBe("flow_design_review");
    expect(tr.getAttribute("data-pending-confirmation")).toBe("true");
    // MULT-261: the node column shows only the shared chain stage badge; the
    // underlying node name lives in title/aria and the detail trail.
    expect(within(tr).getByText("研发")).toBeTruthy();
    expect(within(tr).queryByText("方案确认")).toBeNull();
    expect(await within(tr).findByText("需求负责人")).toBeTruthy();
    expect(within(tr).getByText(DEV_COPY.pendingConfirmBadge)).toBeTruthy();
    fireEvent.click(within(tr).getByRole("button", { name: DEV_COPY.goSignoff }));
    expect(navPush).toHaveBeenCalledWith(
      "/acme/cockpit/pipeline#view=inbox&issue=MULT-237&status=flow_design_review",
    );
  });

  it("MULT-237: overview lists the pending manual gate with a sign-off shortcut", async () => {
    const row = requirement({
      id: "MULT-237",
      issueId: "issue-237",
      statusKey: "flow_design_review",
      status: "方案确认",
      pipelineOwner: { kind: "member", id: "member-1" },
    });
    renderWorkbench({ requirements: [row], selected: null });
    const gate = document.querySelector('[data-pending-gate="MULT-237"]') as HTMLElement;
    expect(gate).toBeTruthy();
    expect(document.querySelector('[data-stat="in_dev"]')?.textContent).toContain("1");
    fireEvent.click(document.querySelector('[data-go-signoff="MULT-237"]') as HTMLElement);
    expect(navPush).toHaveBeenCalledWith(
      "/acme/cockpit/pipeline#view=inbox&issue=MULT-237&status=flow_design_review",
    );
  });
});

describe("DevWorkbench wish studio", () => {
  const context = {
    id: "REQ-0235",
    issueId: "issue-uuid-5",
    title: "消息已读同步",
    issueContent: "需求正文",
    prdContent: "",
    openQuestions: [],
  };

  it("labels the zone 许愿台 and opens directly without a selected requirement", () => {
    renderWorkbench({ selected: null, requirementContext: null });
    expect(DEV_COPY.zoneLabels.blueprint).toBe("许愿台");
    fireEvent.click(screen.getByRole("tab", { name: "许愿台" }));
    const workspace = screen.getByTestId("omac-workspace");
    expect(workspace.getAttribute("data-parent")).toBe("");
    expect(workspace.getAttribute("data-context")).toBe("");
    expect(workspace.getAttribute("data-project")).toBe("p1");
    expect(screen.getByRole("heading", { name: "许愿台" })).toBeTruthy();
    expect(screen.getByText(DEV_COPY.directWishHint)).toBeTruthy();
    expect(screen.queryByText(/^关联需求 /)).toBeNull();
    expect(screen.getByLabelText(DEV_COPY.wishRequirementLabel)).toHaveProperty("value", "");
    const props = omacMock.props.at(-1)!;
    expect(props.initialParentIssueId).toBeUndefined();
    expect(props.requirementContext).toBeNull();
    expect(props.linkedRequirement).toBeUndefined();
    expect(props.projectId).toBe("p1");
  });

  it("prefills the parent Epic, context and linked chip when entered from a requirement", () => {
    renderWorkbench({ requirementContext: context });
    fireEvent.click(screen.getByRole("tab", { name: "许愿台" }));
    const workspace = screen.getByTestId("omac-workspace");
    expect(workspace.getAttribute("data-parent")).toBe("issue-uuid-5");
    expect(workspace.getAttribute("data-context")).toBe("REQ-0235");
    expect(screen.getAllByText("关联需求 REQ-0235")).toHaveLength(1);
    const props = omacMock.props.at(-1)!;
    expect(props.initialParentIssueId).toBe("issue-uuid-5");
    expect(props.requirementContext).toEqual(context);
    expect(props.linkedRequirement).toBeUndefined();
  });

  it("jumps directly from the delivery requirement detail to the wish studio", () => {
    renderWorkbench({ requirementContext: context });
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }));
    fireEvent.click(screen.getByRole("button", { name: DEV_COPY.openWish }));
    expect(
      screen.getByRole("tab", { name: "许愿台" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("omac-workspace").getAttribute("data-parent")).toBe("issue-uuid-5");
  });

  it("shows a weak reconnecting notice and disables server actions while keeping the draft editable", () => {
    const reconnect = vi.fn();
    renderWorkbench({
      omac: {
        state: { contracts: [] },
        setState: vi.fn(),
        connection: "reconnecting",
        connectionError: "实时连接已断开，页面不会用本地数据代替服务端状态。（目标地址：http://bridge.test）",
        polling: true,
        reconnect,
      } as unknown as DevWorkbenchProps["omac"],
    });
    fireEvent.click(screen.getByRole("tab", { name: "许愿台" }));
    expect(screen.getByText(DEV_COPY.bridgeReconnecting)).toBeTruthy();
    const notice = screen.getByText(DEV_COPY.bridgeReconnectingNotice);
    expect(notice.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(omacMock.props.at(-1)?.serverAvailable).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: DEV_COPY.reconnect }));
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("shows the diagnostic error banner with a retry action", () => {
    const reconnect = vi.fn();
    renderWorkbench({
      omac: {
        state: { contracts: [] },
        setState: vi.fn(),
        connection: "error",
        connectionError: "Bridge 鉴权失败（HTTP 401）：请检查 token 配置（目标地址：http://bridge.test）",
        polling: false,
        reconnect,
      } as unknown as DevWorkbenchProps["omac"],
    });
    fireEvent.click(screen.getByRole("tab", { name: "许愿台" }));
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("HTTP 401");
    expect(alert.textContent).toContain("http://bridge.test");
    fireEvent.click(screen.getByRole("button", { name: DEV_COPY.reconnect }));
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("resets the draft and association when switching linked requirements or unlinking", () => {
    const rowA = requirement();
    const rowB = requirement({
      id: "REQ-0236",
      issueId: "issue-uuid-6",
      title: "离线草稿同步",
    });
    const onSelectRequirement = vi.fn();
    renderWorkbench({
      requirements: [rowA, rowB],
      onSelectRequirement,
    });
    fireEvent.click(screen.getByRole("tab", { name: "许愿台" }));
    fireEvent.change(screen.getByLabelText("愿望草稿"), { target: { value: "草稿 A" } });
    expect(screen.getByLabelText("愿望草稿")).toHaveProperty("value", "草稿 A");

    const selector = screen.getByLabelText(DEV_COPY.wishRequirementLabel);
    fireEvent.change(selector, { target: { value: "REQ-0236" } });
    expect(onSelectRequirement).toHaveBeenLastCalledWith("REQ-0236");
    expect(screen.getByLabelText("愿望草稿")).toHaveProperty("value", "");
    expect(screen.getByTestId("omac-workspace").getAttribute("data-parent")).toBe("issue-uuid-6");
    expect(screen.getAllByText("关联需求 REQ-0236")).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("愿望草稿"), { target: { value: "草稿 B" } });
    fireEvent.change(selector, { target: { value: "" } });
    expect(onSelectRequirement).toHaveBeenLastCalledWith("");
    expect(screen.getByLabelText("愿望草稿")).toHaveProperty("value", "");
    const workspace = screen.getByTestId("omac-workspace");
    expect(workspace.getAttribute("data-parent")).toBe("");
    expect(workspace.getAttribute("data-context")).toBe("");
    expect(screen.queryByText(/^关联需求 /)).toBeNull();
  });
});

const ISSUE_COPY = DEV_COPY.issueZone;

const DEFAULT_WORKFLOW: IssueWorkflow = {
  id: "wf-default",
  workspace_id: "ws-1",
  name: "默认工作流",
  description: "",
  is_default: true,
  owner_id: null,
  steps: [
    { status_key: "todo", handler: { type: "none" }, instructions: "" },
    { status_key: "done", handler: { type: "none" }, instructions: "" },
  ],
  project_ids: [],
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const LINEAR_WORKFLOW: IssueWorkflow = {
  id: "wf-linear",
  workspace_id: "ws-1",
  name: "线性研发流水线",
  description: "",
  is_default: false,
  owner_id: null,
  steps: [
    { status_key: "flow_design", handler: { type: "none" }, instructions: "" },
    { status_key: "flow_dev", handler: { type: "none" }, instructions: "" },
    { status_key: "blocked", handler: { type: "none" }, instructions: "" },
    { status_key: "done", handler: { type: "none" }, instructions: "" },
  ],
  project_ids: ["p1"],
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

function statusEntry(
  key: string,
  name: string,
  category: IssueStatusEntry["category"],
): IssueStatusEntry {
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

function issueFixture(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "issue-dev-1",
    workspace_id: "ws-1",
    number: 301,
    identifier: "MULT-301",
    title: "导出任务创建",
    description: "",
    status: "flow_design",
    status_category: "started",
    status_name: "方案设计",
    priority: "medium",
    assignee_type: null,
    assignee_id: null,
    creator_type: "member",
    creator_id: "m-1",
    parent_issue_id: "issue-104",
    project_id: "p1",
    position: 0,
    stage: null,
    start_date: null,
    due_date: null,
    metadata: {},
    properties: {},
    labels: [],
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-11T00:00:00Z",
    ...overrides,
  };
}

function epicRequirement(overrides: Partial<WorkbenchRequirement> = {}) {
  return requirement({
    id: "REQ-101",
    issueId: "issue-101",
    title: "订单导出",
    level: "L0",
    parentIssueId: null,
    lifecycle: "candidate",
    specStatus: "missing",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
    ...overrides,
  });
}

function featureRequirement(overrides: Partial<WorkbenchRequirement> = {}) {
  return requirement({
    id: "REQ-104",
    issueId: "issue-104",
    title: "导出任务创建",
    level: "L1",
    parentIssueId: "issue-101",
    lifecycle: "ready_for_dev",
    specStatus: "finalized",
    createdAt: "2026-12-02T00:00:00Z",
    updatedAt: "2026-12-03T00:00:00Z",
    ...overrides,
  });
}

describe("DevWorkbench Feature/Story dev issue creation", () => {
  beforeEach(() => {
    mocks.projects = [{ ...PROJECT, workflow_id: "wf-linear" } as Project];
    mocks.workflows = [DEFAULT_WORKFLOW, LINEAR_WORKFLOW];
    mocks.statuses = [
      statusEntry("todo", "待办", "unstarted"),
      statusEntry("flow_design", "方案设计", "started"),
      statusEntry("flow_dev", "开发中", "started"),
      statusEntry("blocked", "阻塞/需介入", "started"),
      statusEntry("done", "已完成", "done"),
    ];
    mocks.childrenByParent = new Map();
    mocks.createIssue = vi.fn();
  });

  function renderIssues(overrides: Partial<DevWorkbenchProps> = {}) {
    const epic = epicRequirement();
    const feature = featureRequirement();
    return renderWorkbench({
      requirements: [epic, feature],
      projectRequirements: [epic, feature],
      selected: null,
      openIssues: true,
      ...overrides,
    });
  }

  it("lists only Feature/Story items and prefills the create form from the selected Feature", async () => {
    const feature = featureRequirement();
    renderIssues({ selected: feature });

    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.issues }).getAttribute("aria-selected"),
    ).toBe("true");

    const form = await screen.findByRole("form", { name: ISSUE_COPY.createTitle });
    expect(document.querySelector('[data-feature="REQ-104"]')).not.toBeNull();
    expect(document.querySelector('[data-feature="REQ-101"]')).toBeNull();
    expect(
      (screen.getByLabelText(ISSUE_COPY.fieldTitle) as HTMLInputElement).value,
    ).toBe("导出任务创建");
    const description = screen.getByLabelText(ISSUE_COPY.fieldDescription) as HTMLTextAreaElement;
    expect(description.value).toContain("来源：Feature/Story REQ-104 导出任务创建");
    expect(description.value).toContain("父 Epic：REQ-101 订单导出");

    await waitFor(() => {
      expect(form.querySelector("[data-bound-workflow]")?.getAttribute("data-bound-workflow")).toBe(
        "wf-linear",
      );
    });
    expect(form.querySelector("[data-bound-workflow]")?.textContent).toBe("线性研发流水线");
    const startBadge = form.querySelector("[data-start-status]")!;
    expect(startBadge.getAttribute("data-start-status")).toBe("flow_design");
    expect(startBadge.textContent).toBe("方案设计");
  });

  it("follows the target project's bound workflow and start status", async () => {
    mocks.projects = [
      { ...PROJECT, workflow_id: "wf-linear" } as Project,
      { ...PROJECT, id: "p2", title: "会员中心" } as Project,
    ];
    renderIssues({ selected: featureRequirement() });

    const form = await screen.findByRole("form", { name: ISSUE_COPY.createTitle });
    await screen.findByText("线性研发流水线");
    fireEvent.change(screen.getByLabelText(ISSUE_COPY.fieldProject), {
      target: { value: "p2" },
    });
    expect(form.querySelector("[data-bound-workflow]")?.textContent).toBe("默认工作流");
    expect(form.querySelector("[data-start-status]")?.getAttribute("data-start-status")).toBe(
      "todo",
    );
    expect(form.querySelector("[data-start-status]")?.textContent).toBe("待办");
  });

  it("creates the Multica Issue under the Feature on the workflow's first column", async () => {
    const created = issueFixture();
    mocks.createIssue.mockImplementation(async () => {
      mocks.childrenByParent = new Map([["issue-104", [created]]]);
      return created;
    });
    const onChanged = vi.fn();
    renderIssues({ selected: featureRequirement(), onChanged });

    await screen.findByRole("form", { name: ISSUE_COPY.createTitle });
    await waitFor(() =>
      expect(document.querySelector("[data-bound-workflow]")?.getAttribute("data-bound-workflow")).toBe(
        "wf-linear",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: ISSUE_COPY.submit }));

    await waitFor(() => expect(mocks.createIssue).toHaveBeenCalledTimes(1));
    const payload = mocks.createIssue.mock.calls[0]![0];
    expect(payload).toEqual({
      title: "导出任务创建",
      description: "来源：Feature/Story REQ-104 导出任务创建\n父 Epic：REQ-101 订单导出",
      project_id: "p1",
      parent_issue_id: "issue-104",
      status: "flow_design",
      priority: "medium",
    });
    expect(payload).not.toHaveProperty("label_ids");

    expect(await screen.findByText(ISSUE_COPY.created("MULT-301"))).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(document.querySelector('[data-linked-issue="MULT-301"]')).not.toBeNull();
    });
    expect(document.querySelectorAll('[data-linked-issue="MULT-301"]')).toHaveLength(1);
    const track = screen.getByLabelText(ISSUE_COPY.stageTrackLabel("MULT-301"));
    expect(screen.getAllByLabelText(ISSUE_COPY.stageTrackLabel("MULT-301"))).toHaveLength(1);
    const states = [...track.querySelectorAll("[data-stage-state]")].map((item) =>
      item.getAttribute("data-stage-state"),
    );
    expect(states).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
    expect(screen.queryByRole("form", { name: ISSUE_COPY.createTitle })).toBeNull();
  });

  it("shows the linked issue detail first and opens the create form on demand", async () => {
    mocks.childrenByParent = new Map([["issue-104", [issueFixture()]]]);
    renderIssues({ selected: featureRequirement() });

    await waitFor(() => {
      expect(document.querySelector('[data-linked-issue="MULT-301"]')).not.toBeNull();
    });
    expect(screen.queryByRole("form", { name: ISSUE_COPY.createTitle })).toBeNull();
    expect(screen.getAllByLabelText(ISSUE_COPY.stageTrackLabel("MULT-301"))).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: ISSUE_COPY.createAnother }));
    expect(await screen.findByRole("form", { name: ISSUE_COPY.createTitle })).toBeTruthy();
    expect(screen.getByRole("button", { name: ISSUE_COPY.cancelCreate })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: ISSUE_COPY.cancelCreate }));
    expect(screen.queryByRole("form", { name: ISSUE_COPY.createTitle })).toBeNull();
    expect(document.querySelector('[data-linked-issue="MULT-301"]')).not.toBeNull();
  });

  it("creates another issue under a Feature that already has one", async () => {
    mocks.childrenByParent = new Map([["issue-104", [issueFixture()]]]);
    const second = issueFixture({ id: "issue-dev-2", identifier: "MULT-302", title: "导出任务重试" });
    mocks.createIssue.mockImplementation(async () => {
      mocks.childrenByParent = new Map([["issue-104", [issueFixture(), second]]]);
      return second;
    });
    renderIssues({ selected: featureRequirement() });

    await waitFor(() => {
      expect(document.querySelector('[data-linked-issue="MULT-301"]')).not.toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: ISSUE_COPY.createAnother }));
    const form = await screen.findByRole("form", { name: ISSUE_COPY.createTitle });
    expect(form).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: ISSUE_COPY.submit }));

    await waitFor(() => expect(mocks.createIssue).toHaveBeenCalledTimes(1));
    const payload = mocks.createIssue.mock.calls[0]![0];
    expect(payload.parent_issue_id).toBe("issue-104");
    expect(payload).not.toHaveProperty("label_ids");
    expect(await screen.findByText(ISSUE_COPY.created("MULT-302"))).toBeTruthy();
    await waitFor(() => {
      expect(document.querySelector('[data-linked-issue="MULT-302"]')).not.toBeNull();
    });
    expect(document.querySelectorAll('[data-linked-issue="MULT-301"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-linked-issue="MULT-302"]')).toHaveLength(1);
  });

  it("keeps the initial stage and workflow read-only with an explanation", async () => {
    renderIssues({ selected: featureRequirement() });

    const form = await screen.findByRole("form", { name: ISSUE_COPY.createTitle });
    expect(form.querySelector("[data-start-status]")).not.toBeNull();
    expect(
      form.querySelector(
        "[data-workflow-preview] input, [data-workflow-preview] select, [data-workflow-preview] textarea",
      ),
    ).toBeNull();
    expect(screen.getByText(ISSUE_COPY.fieldStartHint)).toBeTruthy();
    expect(screen.getByText(ISSUE_COPY.fieldWorkflowHint)).toBeTruthy();
  });

  it("uses a two-column container-query layout and a narrow-container queue drawer", async () => {
    mocks.childrenByParent = new Map([["issue-104", [issueFixture()]]]);
    renderIssues({ selected: featureRequirement() });

    const panel = document.querySelector("[data-issue-panel]") as HTMLElement;
    expect(panel.className).toContain("@container/wb");
    const grid = panel.querySelector(".grid") as HTMLElement;
    expect(grid.className).toContain("@min-[812px]/wb:grid-cols-[240px_minmax(0,1fr)]");
    expect(grid.className).not.toContain("xl:grid-cols-[320px_minmax(0,1fr)]");
    expect(grid.className).not.toContain("xl:grid-cols-[320px_minmax(0,1fr)_340px]");
    expect(panel.querySelector('[role="tablist"]')).toBeNull();
    expect(panel.querySelector('aside[aria-label="已关联研发 Issue 与流水线"]')).toBeNull();

    const queue = panel.querySelector("section[aria-label]") as HTMLElement;
    expect(queue.className).toContain("@min-[812px]/wb:flex");
    expect(queue.className).toContain("hidden");

    await waitFor(() =>
      expect(document.querySelector('[data-linked-issue="MULT-301"]')).not.toBeNull(),
    );
    expect(document.querySelectorAll('[data-linked-issue="MULT-301"]')).toHaveLength(1);

    fireEvent.click(document.querySelector("[data-queue-toggle]") as HTMLElement);
    const dialog = await screen.findByRole("dialog", { name: ISSUE_COPY.queueSheetTitle });
    expect(within(dialog).getByText(ISSUE_COPY.queueTitle)).toBeTruthy();
    expect(dialog.querySelector('[data-issue-state-filter]')).not.toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: ISSUE_COPY.queueSheetTitle })).toBeNull(),
    );
    expect(document.querySelector('[data-linked-issue="MULT-301"]')).not.toBeNull();
  });

  it("keeps the form open with an alert and does not notify when creation fails", async () => {
    mocks.createIssue.mockRejectedValue(new Error("boom"));
    const onChanged = vi.fn();
    renderIssues({ selected: featureRequirement(), onChanged });

    await screen.findByRole("form", { name: ISSUE_COPY.createTitle });
    await waitFor(() =>
      expect(document.querySelector("[data-bound-workflow]")?.getAttribute("data-bound-workflow")).toBe(
        "wf-linear",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: ISSUE_COPY.submit }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(`${ISSUE_COPY.createFailed}boom`);
    expect(screen.getByRole("form", { name: ISSUE_COPY.createTitle })).toBeTruthy();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("blocks creation until PRD/UED are confirmed", async () => {
    const needsDocs = featureRequirement({
      lifecycle: "candidate",
      specStatus: "draft",
      sourceTrace: undefined,
    });
    const epic = epicRequirement();
    renderWorkbench({
      requirements: [epic, needsDocs],
      projectRequirements: [epic, needsDocs],
      selected: needsDocs,
      openIssues: true,
    });

    expect(await screen.findByText(ISSUE_COPY.needsDocsNotice)).toBeTruthy();
    expect(screen.queryByRole("form", { name: ISSUE_COPY.createTitle })).toBeNull();
    expect(screen.queryByRole("button", { name: ISSUE_COPY.submit })).toBeNull();
    expect(document.querySelector('[data-feature="REQ-104"]')?.textContent).toContain(
      ISSUE_COPY.needsDocs,
    );
  });

  it("lists every Feature/Story in one queue and filters by dev progress state", async () => {
    mocks.childrenByParent = new Map([["issue-104", [issueFixture()]]]);
    const epic = epicRequirement();
    const linkedFeature = featureRequirement();
    const pendingFeature = featureRequirement({
      id: "REQ-105",
      issueId: "issue-105",
      title: "导出进度查询",
      createdAt: "2026-12-03T00:00:00Z",
    });
    renderWorkbench({
      requirements: [epic, linkedFeature, pendingFeature],
      projectRequirements: [epic, linkedFeature, pendingFeature],
      selected: null,
      openIssues: true,
    });

    await waitFor(() => {
      expect(document.querySelector('[data-feature="REQ-104"]')?.textContent).toContain(
        ISSUE_COPY.linkedIssueCount(1),
      );
    });
    expect(document.querySelector("[data-issue-tab]")).toBeNull();
    expect(document.querySelector('[data-feature="REQ-104"]')).not.toBeNull();
    expect(document.querySelector('[data-feature="REQ-105"]')).not.toBeNull();

    const filter = screen.getByLabelText(ISSUE_COPY.stateFilterLabel);
    fireEvent.change(filter, { target: { value: "no_issue" } });
    expect(document.querySelector('[data-feature="REQ-104"]')).toBeNull();
    expect(document.querySelector('[data-feature="REQ-105"]')).not.toBeNull();

    fireEvent.change(filter, { target: { value: "in_dev" } });
    expect(document.querySelector('[data-feature="REQ-104"]')).not.toBeNull();
    expect(document.querySelector('[data-feature="REQ-105"]')).toBeNull();

    fireEvent.change(filter, { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText(ISSUE_COPY.searchLabel), {
      target: { value: "进度" },
    });
    expect(document.querySelector('[data-feature="REQ-104"]')).toBeNull();
    expect(document.querySelector('[data-feature="REQ-105"]')).not.toBeNull();
  });

  it("filters blocked and done Features in the single queue", async () => {
    mocks.childrenByParent = new Map([
      [
        "issue-104",
        [issueFixture({ status: "blocked", status_name: "阻塞/需介入", status_category: "started" })],
      ],
      ["issue-105", [issueFixture({ id: "issue-dev-2", identifier: "MULT-302", status: "done", status_name: "已完成", status_category: "done" })]],
    ]);
    const epic = epicRequirement();
    const blockedFeature = featureRequirement();
    const doneFeature = featureRequirement({
      id: "REQ-105",
      issueId: "issue-105",
      title: "导出进度查询",
      createdAt: "2026-12-03T00:00:00Z",
    });
    renderWorkbench({
      requirements: [epic, blockedFeature, doneFeature],
      projectRequirements: [epic, blockedFeature, doneFeature],
      selected: null,
      openIssues: true,
    });

    await waitFor(() => {
      expect(document.querySelector('[data-feature="REQ-104"]')).not.toBeNull();
    });
    const filter = screen.getByLabelText(ISSUE_COPY.stateFilterLabel);
    fireEvent.change(filter, { target: { value: "blocked" } });
    expect(document.querySelector('[data-feature="REQ-104"]')).not.toBeNull();
    expect(document.querySelector('[data-feature="REQ-105"]')).toBeNull();
    fireEvent.change(filter, { target: { value: "done" } });
    expect(document.querySelector('[data-feature="REQ-104"]')).toBeNull();
    expect(document.querySelector('[data-feature="REQ-105"]')).not.toBeNull();
  });
});

describe("MULT-256 pending analysis placeholder", () => {
  const pendingRow = (overrides: Partial<WorkbenchRequirement> = {}) =>
    requirement({
      id: "REQ-PENDING",
      issueId: "issue-pending",
      title: "待分析需求",
      statusKey: "backlog",
      status: "待办",
      lifecycle: "candidate",
      ...overrides,
    });

  it("renders nothing when there are no pending analysis rows", () => {
    const { container } = render(
      <PendingAnalysisGroup
        slug="acme"
        projectId="p1"
        rows={[]}
        onOpenHref={vi.fn()}
      />,
    );
    expect(container.querySelector("[data-pending-analysis-group]")).toBeNull();
  });

  it("shows the count, item stage and docs deep links", () => {
    const onOpenHref = vi.fn();
    render(
      <PendingAnalysisGroup
        slug="acme"
        projectId="p1"
        rows={[
          pendingRow({ id: "REQ-0241", title: "跨端消息已读同步" }),
          pendingRow({ id: "REQ-0242", title: "规则矩阵", statusKey: "design_spec", status: "分析中", lifecycle: "analyzing" }),
          pendingRow({ id: "REQ-0243", title: "待办需求", statusKey: "todo", status: "待办" }),
        ]}
        onOpenHref={onOpenHref}
      />,
    );
    const group = document.querySelector("[data-pending-analysis-group]") as HTMLElement;
    expect(group.getAttribute("data-pending-analysis-count")).toBe("3");
    expect(group.getAttribute("data-variant")).toBe("delivery");
    expect(screen.getByText("待分析通过（文档工作台 3 条）")).toBeTruthy();
    expect(document.querySelectorAll("[data-pending-analysis-item]")).toHaveLength(3);

    fireEvent.click(document.querySelector('[data-pending-analysis-item="REQ-0242"]') as HTMLElement);
    expect(onOpenHref).toHaveBeenLastCalledWith("/acme/cockpit/docs?project=p1&req=REQ-0242");
    fireEvent.click(screen.getByRole("button", { name: DEV_COPY.pendingAnalysisGoDocs }));
    expect(onOpenHref).toHaveBeenLastCalledWith("/acme/cockpit/docs?project=p1&req=REQ-0241");
  });

  it("caps visible items at five and reports the remainder", () => {
    const rows = Array.from({ length: 7 }, (_, index) =>
      pendingRow({ id: `REQ-030${index}`, issueId: `issue-30${index}`, title: `需求 ${index}` }),
    );
    render(
      <PendingAnalysisGroup slug="acme" projectId="p1" rows={rows} onOpenHref={vi.fn()} />,
    );
    expect(document.querySelectorAll("[data-pending-analysis-item]")).toHaveLength(5);
    expect(screen.getByText("另有 2 条，请在文档工作台查看")).toBeTruthy();
  });

  it("shows the group in the delivery zone without entering the four buckets", () => {
    const devRow = requirement({ id: "REQ-DEV", issueId: "issue-dev", statusKey: "station_7" });
    const pending = pendingRow();
    const onSelectRequirement = vi.fn();
    renderWorkbench({
      requirements: [devRow],
      selected: null,
      pendingAnalysis: [pending],
      onSelectRequirement,
    });
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }));
    const group = document.querySelector('[data-pending-analysis-group][data-variant="delivery"]') as HTMLElement;
    expect(group).toBeTruthy();
    expect(group.getAttribute("data-pending-analysis-count")).toBe("1");
    expect(document.querySelector('tr[data-requirement="REQ-PENDING"]')).toBeNull();
    fireEvent.click(document.querySelector('[data-pending-analysis-item="REQ-PENDING"]') as HTMLElement);
    expect(navPush).toHaveBeenCalledWith("/acme/cockpit/docs?project=p1&req=REQ-PENDING");
    expect(onSelectRequirement).not.toHaveBeenCalled();
  });

  it("defaults to the delivery zone when only pending analysis rows exist", () => {
    const pending = pendingRow();
    renderWorkbench({ requirements: [], selected: null, pendingAnalysis: [pending] });
    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(document.querySelector("[data-pending-analysis-group]")?.getAttribute("data-pending-analysis-count")).toBe("1");
  });

  it("reuses the placeholder in the overview zone", () => {
    renderWorkbench({
      requirements: [requirement()],
      selected: null,
      pendingAnalysis: [pendingRow()],
    });
    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.overview }).getAttribute("aria-selected"),
    ).toBe("true");
    const group = document.querySelector('[data-pending-analysis-group][data-variant="overview"]');
    expect(group?.getAttribute("data-pending-analysis-count")).toBe("1");
  });
});
