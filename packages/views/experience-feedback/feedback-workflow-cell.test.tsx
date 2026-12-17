/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { FeedbackWorkflowCell } from "./feedback-workflow-cell";

afterEach(cleanup);

function buildRow(overrides: Partial<ExperienceFeedbackListItem> = {}): ExperienceFeedbackListItem {
  return {
    id: "fb-1",
    display_id: "VERT-BUG-1",
    type_key: "problem",
    title: "流程状态",
    scene_key: "boards.collab.task",
    status: "pending",
    updated_at: "2026-12-16T10:00:00Z",
    reporter: { type: "member", id: "u-1", name: "yangrongfeng" },
    handler: null,
    linked_issue: null,
    permissions: {
      can_accept: true,
      can_assign: true,
      can_handover: false,
      can_verify: false,
      can_edit: true,
      can_delete: true,
    },
    transitions: [
      { to_status: "accepted", action: "accept" },
      { to_status: "declined", action: "decline" },
    ],
    ...overrides,
  };
}

describe("FeedbackWorkflowCell", () => {
  it("opens the workflow menu without crashing and lists the reachable states", async () => {
    const onTransitionStatus = vi.fn();
    const onViewWorkflow = vi.fn();
    render(
      <FeedbackWorkflowCell
        row={buildRow()}
        onTransitionStatus={onTransitionStatus}
        onViewWorkflow={onViewWorkflow}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /待处理/ }));

    expect(await screen.findByText("选择流转状态")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "已接纳" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "未接纳" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("menuitem", { name: "查看状态流程图" }));
    expect(onViewWorkflow).toHaveBeenCalledTimes(1);
  });

  it("picks a transition from the menu", async () => {
    const onTransitionStatus = vi.fn();
    render(
      <FeedbackWorkflowCell
        row={buildRow()}
        onTransitionStatus={onTransitionStatus}
        onViewWorkflow={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /待处理/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "已接纳" }));
    expect(onTransitionStatus).toHaveBeenCalledWith(buildRow(), {
      to_status: "accepted",
      action: "accept",
    });
  });

  it("renders a plain pill when the viewer has nothing to pick", () => {
    render(<FeedbackWorkflowCell row={buildRow({ transitions: [] })} />);
    expect(screen.getByText("待处理")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
