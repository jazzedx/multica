/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";

const listIssues = vi.fn();
vi.mock("@multica/core/api", () => ({
  api: { listIssues: (...args: unknown[]) => listIssues(...args) },
}));
vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

import { FeedbackLinkedIssueCell } from "./feedback-linked-issue-cell";

afterEach(() => {
  cleanup();
  listIssues.mockReset();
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
    },
    transitions: [],
    ...overrides,
  };
}

function renderCell(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe("FeedbackLinkedIssueCell", () => {
  it("turns the linked identifier into the trigger", () => {
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } })}
        onLink={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "更换关联任务：VERT-FEAT-6" });
    expect(trigger).toHaveTextContent("VERT-FEAT-6");
  });

  it("shows 未关联 when no task is bound and opens the task list on click", async () => {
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
    expect(trigger).toHaveTextContent("未关联");
    fireEvent.click(trigger);

    const option = await screen.findByRole("button", { name: /VERT-FEAT-6/ });
    expect(screen.getByText("Multica CLI 支持体验反馈")).toBeInTheDocument();
    fireEvent.click(option);

    await waitFor(() =>
      expect(onLink).toHaveBeenCalledWith(expect.objectContaining({ id: "fb-1" }), {
        id: "i-1",
        identifier: "VERT-FEAT-6",
        title: "Multica CLI 支持体验反馈",
      }),
    );
  });

  it("offers 取消关联 when a task is already bound", async () => {
    listIssues.mockResolvedValue({ issues: [], total: 0 });
    const onLink = vi.fn();
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } })}
        onLink={onLink}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "更换关联任务：VERT-FEAT-6" }));
    fireEvent.click(await screen.findByRole("button", { name: /取消关联/ }));
    await waitFor(() => expect(onLink).toHaveBeenCalledWith(expect.objectContaining({ id: "fb-1" }), null));
  });

  it("fills the whole table cell when fullCell is set", () => {
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } })}
        onLink={vi.fn()}
        fullCell
      />,
    );
    const trigger = screen.getByRole("button", { name: "更换关联任务：VERT-FEAT-6" });
    expect(trigger).toHaveClass("absolute", "inset-0", "w-full");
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

  it("falls back to plain text when no handler is provided", () => {
    renderCell(
      <FeedbackLinkedIssueCell
        row={buildRow({ linked_issue: { id: "i-1", identifier: "VERT-FEAT-6" } })}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("VERT-FEAT-6")).toBeInTheDocument();
  });
});
