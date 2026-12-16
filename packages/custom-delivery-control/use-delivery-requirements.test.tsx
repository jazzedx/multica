// @vitest-environment jsdom

import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue, Label } from "@multica/core/types";

const mocks = vi.hoisted(() => ({
  labels: [] as Label[],
  listIssues: vi.fn(),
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
        title: "跨端消息已读同步",
        group: "human",
        status: "backlog",
        priority: "必达",
        href: "/acme/requirements/collab/issue-1",
      },
      {
        id: "REQ-0235",
        title: "需求池字段与看板筛选对齐",
        group: "ai",
        status: "需求调研",
        priority: "期望",
        href: "/acme/requirements/collab/issue-2",
      },
    ]);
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
});
