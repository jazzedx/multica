// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TimelineEntry } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import type { Requirement } from "../delivery-control/model";
import { dualConfirmationComment } from "../pipeline/archive-model";
import { RetroArchivePanel } from "./retro-archive";

const mocks = vi.hoisted(() => ({
  timeline: [] as TimelineEntry[],
  createComment: {
    mutateAsync: vi.fn(),
    isPending: false,
  },
}));

vi.mock("@multica/core/issues", () => ({
  issueTimelineOptions: (issueId: string) => ({
    queryKey: ["test-retro-timeline", issueId],
    queryFn: () => Promise.resolve(mocks.timeline),
  }),
  useCreateComment: () => mocks.createComment,
}));

const requirement: Requirement = {
  id: "REQ-0241",
  issueId: "issue-uuid-1",
  title: "跨端消息已读同步",
  group: "human",
  statusKey: "archived",
  status: "已归档",
  priority: "必达",
  specStatus: "finalized",
  openQuestions: 0,
  slices: { done: 2, total: 2 },
  todos: [],
};

const contract: ContractRecord = {
  id: "contract-1",
  version: 3,
  wish: "实现需求",
  parentIssueId: "REQ-0241",
  attachments: [],
  createdAt: 20,
  contractPath: "/tmp/contract-1.json",
  execution: "not_configured",
  sync: "synced",
  tasks: [],
};

function timelineComment(overrides: Partial<TimelineEntry>): TimelineEntry {
  return {
    type: "comment",
    id: "comment-1",
    actor_type: "member",
    actor_id: "member-1",
    actor_name: "张三",
    created_at: "2026-12-16T08:00:00Z",
    content: "归档确认",
    ...overrides,
  };
}

async function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={client}>
      <RetroArchivePanel
        requirement={requirement}
        contracts={[contract]}
        prd={{ id: "doc-1", title: "已读同步 PRD", content: "# PRD" }}
      />
    </QueryClientProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  mocks.timeline = [];
  mocks.createComment = { mutateAsync: vi.fn(), isPending: false };
});

afterEach(() => {
  cleanup();
});

describe("RetroArchivePanel", () => {
  it("shows both archive panels and confirms each side by posting its gate marker", async () => {
    mocks.createComment.mutateAsync.mockImplementation((input: { content: string }) => {
      const gate = input.content.includes("business")
        ? "archive_confirm_business"
        : "archive_confirm_engineering";
      mocks.timeline = [
        ...mocks.timeline,
        timelineComment({
          id: `comment-${gate}`,
          content: `/note\n<!-- pipeline:gate gate=${gate} -->\n\n已确认`,
        }),
      ];
      return Promise.resolve({});
    });
    await renderPanel();

    expect(screen.getByText("复盘双签归档")).toBeTruthy();
    expect(screen.getByText("等待双方确认")).toBeTruthy();
    expect(screen.getAllByText("未签")).toHaveLength(2);

    const business = within(screen.getByRole("article", { name: "业务知识归档" }));
    const engineering = within(screen.getByRole("article", { name: "工程实践归档" }));
    expect(business.getByText("PRD 已关联")).toBeTruthy();
    expect(business.getByText("Spec 已定稿")).toBeTruthy();
    expect(engineering.getByText("蓝图 v3")).toBeTruthy();
    expect(screen.getAllByText("关联蓝图 1 份")).toHaveLength(2);

    fireEvent.click(business.getByRole("button", { name: "业务确认入库" }));
    await waitFor(() =>
      expect(mocks.createComment.mutateAsync).toHaveBeenCalledWith({
        content: dualConfirmationComment("business"),
      }),
    );
    expect(await business.findByText("已签")).toBeTruthy();
    expect((business.getByRole("button", { name: "业务确认入库" }) as HTMLButtonElement).disabled)
      .toBe(true);
    expect(screen.getByText("等待双方确认")).toBeTruthy();

    fireEvent.click(engineering.getByRole("button", { name: "工程确认入库" }));
    await waitFor(() =>
      expect(mocks.createComment.mutateAsync).toHaveBeenCalledWith({
        content: dualConfirmationComment("engineering"),
      }),
    );
    expect(await screen.findByText("双签已完成，归档将生成两份产物")).toBeTruthy();
    expect((engineering.getByRole("button", { name: "工程确认入库" }) as HTMLButtonElement).disabled)
      .toBe(true);
  });

  it("recognizes compatible gate markers already on the root timeline", async () => {
    mocks.timeline = [
      timelineComment({ id: "comment-g8", content: "<!-- pipeline:gate gate=gate_8 -->" }),
    ];
    await renderPanel();

    const business = within(screen.getByRole("article", { name: "业务知识归档" }));
    const engineering = within(screen.getByRole("article", { name: "工程实践归档" }));
    expect(await business.findByText("已签")).toBeTruthy();
    expect(engineering.getByText("未签")).toBeTruthy();
    expect((business.getByRole("button", { name: "业务确认入库" }) as HTMLButtonElement).disabled)
      .toBe(true);
    expect((engineering.getByRole("button", { name: "工程确认入库" }) as HTMLButtonElement).disabled)
      .toBe(false);
  });

  it("reports confirmation failures and keeps the action available to retry", async () => {
    mocks.createComment.mutateAsync.mockRejectedValueOnce(new Error("offline"));
    await renderPanel();

    const business = within(screen.getByRole("article", { name: "业务知识归档" }));
    fireEvent.click(business.getByRole("button", { name: "业务确认入库" }));
    expect(await screen.findByText("确认失败：offline")).toBeTruthy();
    expect((business.getByRole("button", { name: "业务确认入库" }) as HTMLButtonElement).disabled)
      .toBe(false);
    expect(business.getByText("未签")).toBeTruthy();
  });
});
