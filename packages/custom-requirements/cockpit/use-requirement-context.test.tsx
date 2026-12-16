// @vitest-environment jsdom

import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Requirement } from "../delivery-control/model";

const mocks = vi.hoisted(() => ({
  getIssue: vi.fn(),
  getDoc: vi.fn(),
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/issues", () => ({
  issueDetailOptions: (_wsId: string, id: string) => ({
    queryKey: ["test-issue", id],
    queryFn: () => mocks.getIssue(id),
  }),
}));

vi.mock("@multica/core/docs", () => ({
  docDetailOptions: (_wsId: string, id: string) => ({
    queryKey: ["test-doc", id],
    queryFn: () => mocks.getDoc(id),
  }),
}));

import { useRequirementContext } from "./use-requirement-context";

const requirement: Requirement = {
  id: "REQ-0241",
  issueId: "issue-1",
  title: "跨端消息已读同步",
  group: "human",
  statusKey: "station_1",
  status: "需求调研",
  priority: "必达",
  specStatus: "clarifying",
  openQuestions: 1,
  slices: { done: 0, total: 0 },
  todos: [{ kind: "question", text: "支付方式？", blocking: true }],
};

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  mocks.getIssue.mockReset();
  mocks.getDoc.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("useRequirementContext", () => {
  it("loads the requirement issue and its first mentioned PRD document", async () => {
    mocks.getIssue.mockResolvedValue({
      id: "issue-1",
      description: [
        "## 需求背景",
        "详见 [已读同步 PRD](mention://doc/doc-1)。",
        "## 开放问题",
        "- [阻塞] 支付方式？",
      ].join("\n"),
    });
    mocks.getDoc.mockResolvedValue({
      id: "doc-1",
      title: "已读同步 PRD",
      content: "PRD 正文",
    });

    const { result } = renderHook(() => useRequirementContext(requirement), { wrapper });
    await waitFor(() => expect(result.current.prd).not.toBeNull());

    expect(mocks.getIssue).toHaveBeenCalledWith("issue-1");
    expect(mocks.getDoc).toHaveBeenCalledWith("doc-1");
    expect(result.current.prd).toEqual({
      id: "doc-1",
      title: "已读同步 PRD",
      content: "PRD 正文",
    });
    expect(result.current.context).toMatchObject({
      id: "REQ-0241",
      issueId: "issue-1",
      prdDocId: "doc-1",
      prdTitle: "已读同步 PRD",
      prdContent: "PRD 正文",
      openQuestions: [{ question: "支付方式？", blocking: true }],
    });
    expect(result.current.loading).toBe(false);
  });

  it("skips document loading without a mention and does not query without a requirement", async () => {
    mocks.getIssue.mockResolvedValue({ id: "issue-1", description: "仅需求正文" });
    const first = renderHook(() => useRequirementContext(requirement), { wrapper });
    await waitFor(() => expect(first.result.current.context?.issueContent).toBe("仅需求正文"));

    expect(mocks.getDoc).not.toHaveBeenCalled();
    expect(first.result.current.prd).toBeNull();
    expect(first.result.current.context?.openQuestions).toEqual([]);
    cleanup();

    const second = renderHook(() => useRequirementContext(null), { wrapper });
    expect(second.result.current).toMatchObject({ context: null, prd: null, loading: false });
    expect(mocks.getIssue).toHaveBeenCalledTimes(1);
  });
});
