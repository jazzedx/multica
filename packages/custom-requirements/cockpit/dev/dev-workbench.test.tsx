// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";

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
}));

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
      status: "方案设计确认",
      pipelineOwner: { kind: "member", id: "member-1" },
    });
    renderWorkbench({ requirements: [row], selected: row });
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }));
    fireEvent.click(document.querySelector('[data-bucket="in_dev"]') as HTMLElement);
    const tr = document.querySelector('tr[data-requirement="MULT-237"]') as HTMLElement;
    expect(tr).toBeTruthy();
    expect(tr.getAttribute("data-node-key")).toBe("flow_design_review");
    expect(tr.getAttribute("data-pending-confirmation")).toBe("true");
    expect(within(tr).getByText("方案设计确认")).toBeTruthy();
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
      status: "方案设计确认",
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
