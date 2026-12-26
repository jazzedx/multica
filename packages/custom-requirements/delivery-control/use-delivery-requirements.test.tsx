// @vitest-environment jsdom

import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue, IssueWorkflow, Label } from "@multica/core/types";

const mocks = vi.hoisted(() => ({
  labels: [] as Label[],
  properties: [] as import("@multica/core/types").IssueProperty[],
  listIssues: vi.fn(),
  listComments: vi.fn(),
  commentsByIssue: {} as Record<string, { content: string; created_at: string }[]>,
  progressRows: [] as { parent_issue_id: string; total: number; done: number }[],
  statuses: [] as { key: string; name: string }[],
  workflows: [] as IssueWorkflow[],
}));

let queryClient: QueryClient;

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/paths", () => ({
  useRequiredWorkspaceSlug: () => "acme",
  paths: {
    workspace: (slug: string) => ({
      requirementWorkbench: (issueId: string) =>
        `/${slug}/requirements/collab/${issueId}`,
    }),
  },
}));

vi.mock("@multica/core/labels/queries", () => ({
  labelListOptions: () => ({
    queryKey: ["labels", "ws-1"],
    queryFn: () => Promise.resolve(mocks.labels),
  }),
}));

vi.mock("@multica/core/properties", () => ({
  propertyListOptions: () => ({
    queryKey: ["properties", "ws-1"],
    queryFn: () => Promise.resolve(mocks.properties),
  }),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    listIssues: (...args: unknown[]) => mocks.listIssues(...args),
    listComments: (issueId: string) => mocks.listComments(issueId),
    getChildIssueProgress: () =>
      Promise.resolve({ progress: mocks.progressRows }),
    listIssueStatuses: () =>
      Promise.resolve({ statuses: mocks.statuses, total: mocks.statuses.length }),
    listIssueWorkflows: () =>
      Promise.resolve({ workflows: mocks.workflows, total: mocks.workflows.length }),
  },
}));

import { useDeliveryRequirements } from "./use-delivery-requirements";

function issue(overrides: Partial<Issue>): Issue {
  return {
    id: "issue-1",
    workspace_id: "ws-1",
    number: 41,
    identifier: "REQ-41",
    title: "跨端消息已读同步",
    description: null,
    status: "backlog",
    priority: "urgent",
    assignee_type: null,
    assignee_id: null,
    creator_type: "member",
    creator_id: "member-1",
    parent_issue_id: null,
    project_id: null,
    position: 0,
    stage: null,
    start_date: null,
    due_date: null,
    metadata: {},
    properties: {},
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  mocks.labels = [
    { id: "label-req", name: "需求" },
    { id: "label-other", name: "其它" },
  ] as Label[];
  mocks.progressRows = [];
  mocks.statuses = [];
  mocks.workflows = [];
  mocks.properties = [];
  mocks.commentsByIssue = {};
  mocks.listIssues.mockReset();
  mocks.listComments.mockReset();
  mocks.listComments.mockImplementation((issueId: string) =>
    Promise.resolve(mocks.commentsByIssue[issueId] ?? []),
  );
});

afterEach(() => {
  cleanup();
});

describe("useDeliveryRequirements", () => {
  it("loads issues carrying the 需求 label and maps them to requirement rows", async () => {
    mocks.listIssues.mockResolvedValue({
      issues: [
        issue({ id: "issue-1", identifier: "REQ-0241", title: "跨端消息已读同步" }),
        issue({
          id: "issue-2",
          identifier: "REQ-0235",
          title: "需求池字段与看板筛选对齐",
          status: "station_1",
          status_category: "started",
          status_name: "需求调研",
          priority: "medium",
        }),
      ],
      total: 2,
    });

    const { result } = renderHook(() => useDeliveryRequirements(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(mocks.listIssues).toHaveBeenCalledWith({
      label_ids: ["label-req"],
      limit: 100,
      sort_by: "updated_at",
      sort_direction: "desc",
    });
    expect(result.current.isError).toBe(false);
    expect(result.current.requirements).toHaveLength(2);
    expect(result.current.requirements[0]).toMatchObject({
      id: "REQ-0241",
      issueId: "issue-1",
      title: "跨端消息已读同步",
      group: "human",
      statusKey: "backlog",
      status: "backlog",
      priority: "必达",
      specStatus: "missing",
      openQuestions: 0,
      slices: { done: 0, total: 0 },
      todos: [],
      href: "/acme/requirements/collab/issue-1",
      projectId: null,
      requirementType: "标准",
      startPhase: "调研",
      lifecycle: "candidate",
      lifecycleLabel: "候选",
      progressDenominator: 5,
      origin: "pool",
      workbenchSlices: ["research", "docs"],
    });
    expect(result.current.requirements[1]).toMatchObject({
      id: "REQ-0235",
      issueId: "issue-2",
      title: "需求池字段与看板筛选对齐",
      group: "ai",
      statusKey: "station_1",
      status: "需求调研",
      priority: "期望",
      specStatus: "missing",
      openQuestions: 0,
      slices: { done: 0, total: 0 },
      todos: [],
      href: "/acme/requirements/collab/issue-2",
      lifecycle: "candidate",
      workbenchSlices: ["research", "docs"],
    });
    expect(result.current.slices.research.map((row) => row.id)).toEqual(["REQ-0241", "REQ-0235"]);
    expect(result.current.slices.docs.map((row) => row.id)).toEqual(["REQ-0241", "REQ-0235"]);
    expect(result.current.slices.dev).toEqual([]);
  });

  it("projects spec status, questions, slices and collab gate todos onto requirement rows", async () => {
    mocks.statuses = [
      { key: "station_1", name: "需求调研" },
      { key: "gate_1", name: "材料确认" },
      { key: "station_2", name: "产品分析" },
    ];
    mocks.workflows = [
      {
        id: "wf-1",
        workspace_id: "ws-1",
        name: "线性研发流水线",
        description: "",
        is_default: false,
        owner_id: null,
        project_ids: [],
        created_at: "",
        updated_at: "",
        steps: [
          { status_key: "station_1", handler: { type: "agent", id: "agent-1" }, instructions: "" },
          { status_key: "gate_1", handler: { type: "member", id: "member-1" }, instructions: "" },
          { status_key: "station_2", handler: { type: "agent", id: "agent-2" }, instructions: "" },
        ],
      },
    ];
    mocks.progressRows = [{ parent_issue_id: "issue-1", total: 3, done: 1 }];
    mocks.listIssues.mockResolvedValue({
      issues: [
        issue({
          id: "issue-1",
          identifier: "REQ-0241",
          description: "## 开放问题（交给需求澄清）\n- [阻塞] 支付方式？",
          status: "gate_1",
          status_category: "started",
          status_name: "材料确认",
          labels: [
            { id: "label-req", name: "需求" },
            { id: "label-info", name: "needs-info" },
          ] as Label[],
        }),
      ],
      total: 1,
    });

    const { result } = renderHook(() => useDeliveryRequirements(), { wrapper });
    await waitFor(() =>
      expect(result.current.requirements[0]).toMatchObject({
        id: "REQ-0241",
        specStatus: "clarifying",
        openQuestions: 1,
        slices: { done: 1, total: 3 },
        todos: [
          { kind: "gate", text: "材料确认" },
          { kind: "clarification", text: "等待补充信息" },
          { kind: "question", text: "支付方式？", blocking: true },
        ],
      }),
    );
  });

  it("does not query issues when the workspace has no 需求 label", async () => {
    mocks.labels = [{ id: "label-other", name: "其它" }] as Label[];
    const { result } = renderHook(() => useDeliveryRequirements(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(mocks.listIssues).not.toHaveBeenCalled();
    expect(result.current.requirements).toEqual([]);
    expect(result.current.isError).toBe(false);
  });

  it("surfaces list failures and refetches on retry", async () => {
    mocks.listIssues
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({
        issues: [issue({ id: "issue-1", identifier: "REQ-0241" })],
        total: 1,
      });

    const { result } = renderHook(() => useDeliveryRequirements(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));

    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.requirements).toHaveLength(1));
    expect(result.current.isError).toBe(false);
    expect(mocks.listIssues).toHaveBeenCalledTimes(2);
  });

  it("scopes and filters requirements to the selected project", async () => {
    mocks.listIssues.mockResolvedValue({
      issues: [
        issue({ id: "issue-1", identifier: "REQ-1", project_id: "p1" }),
        issue({ id: "issue-2", identifier: "REQ-2", project_id: "p2" }),
      ],
      total: 2,
    });
    const { result } = renderHook(() => useDeliveryRequirements("p1"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(result.current.requirements).toHaveLength(1));

    expect(mocks.listIssues).toHaveBeenCalledWith({
      project_id: "p1",
      label_ids: ["label-req"],
      limit: 100,
      sort_by: "updated_at",
      sort_direction: "desc",
    });
    expect(result.current.requirements[0]).toMatchObject({ id: "REQ-1", projectId: "p1" });
    expect(result.current.slices.research.map((row) => row.id)).toEqual(["REQ-1"]);
    expect(result.current.slices.docs.map((row) => row.id)).toEqual(["REQ-1"]);
    expect(result.current.slices.dev).toEqual([]);
    // MULT-261: backlog evidence is fetched to derive the shared chain stage.
    expect(mocks.listComments).toHaveBeenCalledWith("issue-1");
    expect(mocks.listComments).not.toHaveBeenCalledWith("issue-2");
  });

  it("does not query issues while no project is selected", async () => {
    const { result } = renderHook(() => useDeliveryRequirements(null), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mocks.listIssues).not.toHaveBeenCalled();
    expect(result.current.requirements).toEqual([]);
    expect(result.current.slices).toEqual({ research: [], docs: [], dev: [] });
    expect(result.current.isError).toBe(false);
  });

  it("projects a lightweight direct input into the dev slice and skips front stages", async () => {
    mocks.properties = [
      {
        id: "prop-type",
        name: "需求类型",
        type: "select",
        config: {
          options: [
            { id: "opt-standard", name: "标准", color: "#0" },
            { id: "opt-light", name: "轻量", color: "#0" },
          ],
        },
      },
      {
        id: "prop-phase",
        name: "起始阶段",
        type: "select",
        config: {
          options: [
            { id: "opt-research", name: "调研", color: "#0" },
            { id: "opt-analysis", name: "分析", color: "#0" },
            { id: "opt-dev", name: "研发", color: "#0" },
          ],
        },
      },
    ] as import("@multica/core/types").IssueProperty[];
    mocks.listIssues.mockResolvedValue({
      issues: [
        issue({
          id: "issue-9",
          identifier: "REQ-9",
          project_id: "proj-1",
          status: "station_6",
          status_category: "started",
          status_name: "需求拆分",
          description: "## 来源追溯\n\n- 来源：内部\n- 工程师直接输入：alice",
          properties: { "prop-type": "opt-light", "prop-phase": "opt-dev" },
        }),
      ],
      total: 1,
    });

    const { result } = renderHook(() => useDeliveryRequirements("proj-1"), { wrapper });
    await waitFor(() => expect(result.current.requirements).toHaveLength(1));
    expect(result.current.requirements[0]).toMatchObject({
      requirementType: "轻量",
      startPhase: "研发",
      lifecycle: "in_dev",
      lifecycleLabel: "研发中",
      progressDenominator: 3,
      origin: "direct_input",
      workbenchSlices: ["dev"],
    });
    expect(
      result.current.requirements[0]?.lifecycleStages?.slice(0, 2).map((stage) => stage.displayNote),
    ).toEqual(["不适用", "不适用"]);
    expect(result.current.slices.dev.map((row) => row.id)).toEqual(["REQ-9"]);
    expect(result.current.slices.docs).toEqual([]);
    expect(result.current.slices.research).toEqual([]);
    expect(mocks.listComments).not.toHaveBeenCalled();
  });

  it("moves a G5-approved standard requirement into the dev slice once its artifacts are registered", async () => {
    mocks.listIssues.mockResolvedValue({
      issues: [
        issue({
          id: "issue-5",
          identifier: "REQ-5",
          project_id: "proj-1",
          status: "gate_5",
        }),
      ],
      total: 1,
    });
    mocks.commentsByIssue = {
      "issue-5": [
        { content: "<!-- pipeline:gate gate=gate_5 -->", created_at: "2026-12-16T00:00:00Z" },
        {
          content: "<!-- pipeline:artifact stage=station_3 kind=prd -->\nPRD：[导出](mention://doc/doc-prd)",
          created_at: "2026-12-16T00:01:00Z",
        },
        {
          content: "<!-- pipeline:artifact stage=station_4 kind=ued -->\nUED：[交互](mention://doc/doc-ued)",
          created_at: "2026-12-16T00:02:00Z",
        },
        {
          content: "<!-- pipeline:artifact stage=station_5 kind=contract -->\n契约：[API](mention://doc/doc-contract)",
          created_at: "2026-12-16T00:03:00Z",
        },
      ],
    };

    const { result } = renderHook(() => useDeliveryRequirements("proj-1"), { wrapper });
    await waitFor(() => expect(result.current.requirements[0]?.lifecycle).toBe("ready_for_dev"));
    expect(result.current.requirements[0]).toMatchObject({
      lifecycleLabel: "可研发",
      origin: "analysis_passed",
      workbenchSlices: ["dev"],
    });
    expect(result.current.slices.dev.map((row) => row.id)).toEqual(["REQ-5"]);
    expect(mocks.listComments).toHaveBeenCalledWith("issue-5");
  });

  it("keeps a standard requirement dragged into a dev column in analysis without G5 evidence", async () => {
    mocks.listIssues.mockResolvedValue({
      issues: [
        issue({
          id: "issue-7",
          identifier: "REQ-7",
          project_id: "proj-1",
          status: "station_6",
        }),
      ],
      total: 1,
    });
    mocks.commentsByIssue = { "issue-7": [] };

    const { result } = renderHook(() => useDeliveryRequirements("proj-1"), { wrapper });
    await waitFor(() => expect(result.current.requirements[0]?.lifecycle).toBe("analyzing"));
    expect(result.current.slices.dev).toEqual([]);
    expect(result.current.slices.docs.map((row) => row.id)).toEqual(["REQ-7"]);
  });
});
