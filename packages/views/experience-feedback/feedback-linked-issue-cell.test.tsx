/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";

import { renderWithI18n } from "../test/i18n";

vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...await importOriginal<typeof import("@multica/core/paths")>(),
  useWorkspacePaths: () => ({ issueDetail: (ref: string) => "/test/issues/" + ref }),
}));
vi.mock("../navigation", () => ({ AppLink: "a" }));
vi.mock("../issues/utils/status-label", () => ({ useStatusLabel: () => (key: string) => key }));

const listIssues = vi.fn();
const getLinkedIssue = vi.fn();
vi.mock("@multica/core/api", () => ({
  api: {
    listIssues: (...args: unknown[]) => listIssues(...args),
    getExperienceFeedbackLinkedIssue: (...args: unknown[]) => getLinkedIssue(...args),
  },
}));
vi.mock("../common/relative-time", () => ({ RelativeTime: ({ value }: { value: string }) => <span>{value}</span> }));
vi.mock("../editor", () => ({ ReadonlyContent: ({ content }: { content: string }) => <div>{content}</div> }));
vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

import { FeedbackLinkedIssueCell } from "./feedback-linked-issue-cell";

afterEach(() => {
  cleanup();
  listIssues.mockReset();
  getLinkedIssue.mockReset();
});

function buildRow(overrides: Partial<ExperienceFeedbackListItem> = {}): ExperienceFeedbackListItem {
  return {
    id: "fb-1",
    display_id: "VERT-BUG-1",
    type_key: "problem",
    title: "关联任务",
    scene_key: "feedback.hub",
    status: "pending",
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T10:00:00Z",
    reporter: { type: "member", id: "u-1", name: "yangrongfeng" },
    handler: null,
    linked_issue: null,
    permissions: {
      can_accept: false,
      can_assign: true,
      can_handover: false,
      can_verify: false,
      can_edit: true,
      can_delete: true,
      can_link: true,
    },
    transitions: [],
    ...overrides,
  };
}

function renderCell(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    ...renderWithI18n(<QueryClientProvider client={client}>{node}</QueryClientProvider>, {locale: "zh-Hans"}),
  };
}

describe("FeedbackLinkedIssueCell", () => {
  it("keeps navigation separate from editing", () => {
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } })}
        onLink={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "管理关联" });
    expect(trigger).toBeVisible();
    expect(screen.getByRole("link", { name: "VERT-FEAT-6" })).toHaveAttribute("href", "/test/issues/VERT-FEAT-6");
  });

  it("offers no picker without can_link, even when a handler is passed", () => {
    const row = buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } });
    renderCell(
      <FeedbackLinkedIssueCell row={{ ...row, permissions: { ...row.permissions, can_link: false } }} onLink={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: "管理关联" })).toBeNull();
    expect(screen.getByRole("link", { name: "VERT-FEAT-6" })).toBeInTheDocument();
    expect(listIssues).not.toHaveBeenCalled();
  });

  it("opens the task list and adds a link", async () => {
    listIssues.mockResolvedValue({
      issues: [
        { id: "i-1", identifier: "VERT-FEAT-6", title: "Multica CLI 支持体验反馈" },
        { id: "i-2", identifier: "VERT-BUG-16", title: "运维看板采集失败" },
      ],
      total: 2,
    });
    const onLink = vi.fn();
    renderCell(<FeedbackLinkedIssueCell row={buildRow()} onLink={onLink} />);

    const trigger = screen.getByRole("button", { name: "关联任务" });
    fireEvent.click(trigger);

    const option = await screen.findByRole("button", { name: /VERT-FEAT-6/ });
    expect(screen.getByText("Multica CLI 支持体验反馈")).toBeInTheDocument();
    fireEvent.click(option);

    await waitFor(() =>
      expect(onLink).toHaveBeenCalledWith(expect.objectContaining({ id: "fb-1" }), {
        id: "i-1",
        identifier: "VERT-FEAT-6",
        title: "Multica CLI 支持体验反馈",
        action: "add_issue",
      }),
    );
  });

  it("mounts the picker and its issue search only once the trigger is used", async () => {
    listIssues.mockResolvedValue({ issues: [], total: 0 });
    const { client } = renderCell(<FeedbackLinkedIssueCell row={buildRow()} onLink={vi.fn()} />);
    expect(client.getQueryCache().getAll()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "关联任务" }));
    await waitFor(() => expect(listIssues).toHaveBeenCalled());
    // Issue search results live in the issue cache, not the feedback one.
    expect(client.getQueryCache().getAll().map((q) => q.queryKey.slice(0, 3))).toEqual([
      ["issues", "ws-1", "feedback-link-picker"],
    ]);
  });

  it("removes a specific link", async () => {
    listIssues.mockResolvedValue({ issues: [], total: 0 });
    const onLink = vi.fn();
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } })}
        onLink={onLink}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "管理关联" }));
    fireEvent.click(await screen.findByRole("button", { name: /取消关联/ }));
    await waitFor(() => expect(onLink).toHaveBeenCalledWith(expect.objectContaining({ id: "fb-1" }), expect.objectContaining({ id: "i-1", action: "remove_issue" })));
  });

  it("warns only for concurrent work, including custom statuses", () => {
    const first = { id: "a", identifier: "TEST-1", status: "review", status_category: "in_progress" };
    const second = { ...first, id: "b", identifier: "TEST-2" };
    const done = { ...first, id: "c", identifier: "TEST-3", status: "done", status_category: "done" };
    const { unmount } = renderCell(
      <FeedbackLinkedIssueCell row={buildRow({ linked_issues: [first, second, done] })} fullCell />,
    );
    expect(screen.getByText(/2 个任务同时进行中/)).toBeVisible();
    unmount();
    renderCell(<FeedbackLinkedIssueCell row={buildRow({ linked_issues: [first, done] })} />);
    expect(screen.queryByText(/同时进行中/)).toBeNull();
  });

  it("does not bubble picker clicks to a clickable row", async () => {
    listIssues.mockResolvedValue({
      issues: [{ id: "i-1", identifier: "VERT-FEAT-6", title: "任务" }],
      total: 1,
    });
    const onRowClick = vi.fn();
    renderCell(
      <div onClick={onRowClick}>
        <FeedbackLinkedIssueCell row={buildRow()} onLink={vi.fn()} />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "关联任务" }));
    fireEvent.click(await screen.findByRole("button", { name: /VERT-FEAT-6/ }));
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("shows the linked task's assignee beside its status", () => {
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({
          linked_issue: {
            id: "i-1",
            identifier: "VERT-FEAT-6",
            status: "in_progress",
            status_category: "in_progress",
            assignee_name: "zhangwei",
          },
        })}
      />,
    );
    expect(screen.getByRole("link", { name: "VERT-FEAT-6" })).toBeInTheDocument();
    expect(screen.getByText("in_progress")).toBeInTheDocument();
    expect(screen.getByText("zhangwei")).toBeInTheDocument();
  });

  it("names an unassigned linked task instead of leaving it blank", () => {
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } })}
      />,
    );
    expect(screen.getByText("未指派")).toBeInTheDocument();
  });

  it("disables editing without a handler", () => {
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } })}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("VERT-FEAT-6")).toBeInTheDocument();
  });

  it("opens a task of another workspace read-only in place", async () => {
    getLinkedIssue.mockResolvedValue({
      id: "i-9",
      identifier: "HUB-12",
      title: "远端任务标题",
      description: "任务详情内容",
      status: "in_progress",
      status_category: "in_progress",
      priority: "high",
      assignee_name: "张三",
      creator_name: "李四",
      created_at: "2026-12-16T09:00:00Z",
      updated_at: "2026-12-16T10:00:00Z",
      labels: [],
      activity: [
        {
          type: "activity",
          id: "ev-1",
          actor_type: "member",
          actor_id: "u-1",
          actor_name: "张三",
          action: "created",
          details: {},
          created_at: "2026-12-16T09:00:00Z",
        },
        {
          type: "comment",
          id: "c-1",
          actor_type: "agent",
          actor_id: "a-1",
          actor_name: "流水线开发智能体",
          content: "已修复问题并合并部署",
          created_at: "2026-12-16T09:30:00Z",
        },
      ],
      actor_names: {},
      status_names: {},
      read_only: true,
    });
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({
          linked_issue: {
            id: "i-9",
            identifier: "HUB-12",
            status: "in_progress",
            status_category: "in_progress",
            read_only: true,
          },
        })}
      />,
    );
    expect(screen.queryByRole("link", { name: "HUB-12" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "HUB-12" }));

    expect(await screen.findByText("远端任务标题")).toBeInTheDocument();
    expect(screen.getByText("任务详情内容")).toBeInTheDocument();
    expect(screen.getByText("只读")).toBeInTheDocument();
    expect(screen.getByText("动态")).toBeInTheDocument();
    expect(screen.getByText("已修复问题并合并部署")).toBeInTheDocument();
    expect(screen.getByText("流水线开发智能体")).toBeInTheDocument();
    expect(getLinkedIssue).toHaveBeenCalledWith("ws-1", "VERT-BUG-1", "i-9");
  });
});
