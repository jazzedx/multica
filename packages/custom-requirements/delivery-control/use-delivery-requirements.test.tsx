// @vitest-environment jsdom

import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue, IssueWorkflow, Label } from "@multica/core/types";

const mocks = vi.hoisted(() => ({
  labels: [] as Label[],
  listIssues: vi.fn(),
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

vi.mock("@multica/core/api", () => ({
  api: {
    listIssues: (...args: unknown[]) => mocks.listIssues(...args),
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
  mocks.listIssues.mockReset();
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
    expect(result.current.requirements).toEqual([
      {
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
      },
      {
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
      },
    ]);
  });

  it("projects spec status, questions, slices and collab gate todos onto requirement rows", async () => {
    mocks.statuses = [
      { key: "station_1", name: "需求调研" },
      { key: "gate_1", name: "G1 材料确认" },
      { key: "station_2", name: "产品分析" },
    ];
    mocks.workflows = [
      {
        id: "wf-1",
        workspace_id: "ws-1",
        name: "人机协作研发流水线",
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
          status_name: "G1 材料确认",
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
          { kind: "gate", text: "G1 材料确认" },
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
  });

  it("does not query issues while no project is selected", async () => {
    const { result } = renderHook(() => useDeliveryRequirements(null), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mocks.listIssues).not.toHaveBeenCalled();
    expect(result.current.requirements).toEqual([]);
    expect(result.current.isError).toBe(false);
  });
});
