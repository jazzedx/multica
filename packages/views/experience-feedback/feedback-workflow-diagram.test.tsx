/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { renderWithI18n } from "../test/i18n";
import { FeedbackWorkflowDiagram } from "./feedback-workflow-diagram";

afterEach(cleanup);

function buildRow(overrides: Partial<ExperienceFeedbackListItem> = {}): ExperienceFeedbackListItem {
  return {
    id: "fb-1",
    display_id: "VERT-BUG-1",
    type_key: "problem",
    title: "状态流程图",
    scene_key: "boards.collab.task",
    status: "pending",
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T10:00:00Z",
    reporter: { type: "member", id: "u-1", name: "Reporter" },
    handler: null,
    linked_issue: null,
    permissions: {
      can_accept: true,
      can_assign: true,
      can_handover: false,
      can_verify: false,
      can_edit: true,
      can_delete: true,
      can_link: true,
    },
    transitions: [
      { to_status: "accepted", action: "accept" },
      { to_status: "declined", action: "decline" },
    ],
    ...overrides,
  };
}

describe("FeedbackWorkflowDiagram", () => {
  it("draws every workflow state, with the current one marked and the edges labelled", () => {
    renderWithI18n(<FeedbackWorkflowDiagram row={buildRow()} />, { locale: "zh-Hans" });

    for (const label of ["待处理", "已接纳", "开发中", "待验证", "已闭环", "未接纳"]) {
      // 未接纳 is drawn twice on purpose: once as the state, once as the edge
      // label that leads to it.
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.getByText("接纳")).toBeInTheDocument();
    expect(screen.getByText("仍未解决")).toBeInTheDocument();
    expect(screen.getByText("回到待处理")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "反馈状态流程图" })).toBeInTheDocument();
  });

  it("only makes the reachable states clickable, and reports the picked transition", () => {
    const onTransitionStatus = vi.fn();
    renderWithI18n(
      <FeedbackWorkflowDiagram row={buildRow()} onTransitionStatus={onTransitionStatus} />,
      { locale: "zh-Hans" },
    );

    const accepted = screen.getByRole("button", { name: "流转到已接纳" });
    const closed = screen.queryByRole("button", { name: "流转到已闭环" });
    expect(closed).toBeNull();

    fireEvent.click(accepted);
    expect(onTransitionStatus).toHaveBeenCalledWith({ to_status: "accepted", action: "accept" });
  });

  it("renders no footer copy under the diagram when the viewer has nothing to move", () => {
    renderWithI18n(<FeedbackWorkflowDiagram row={buildRow({ transitions: [] })} />, { locale: "zh-Hans" });
    expect(screen.queryByText(/你当前没有可流转的状态/)).toBeNull();
    expect(screen.queryByText(/点击可流转的状态节点/)).toBeNull();
    expect(screen.queryByRole("button", { name: /流转到/ })).toBeNull();
  });

  it("lets an admin roll a closed feedback back from the diagram", () => {
    const onTransitionStatus = vi.fn();
    renderWithI18n(
      <FeedbackWorkflowDiagram
        row={buildRow({
          status: "closed",
          transitions: [{ to_status: "pending", action: "rollback" }],
        })}
        onTransitionStatus={onTransitionStatus}
      />,
      { locale: "zh-Hans" },
    );
    fireEvent.click(screen.getByRole("button", { name: "流转到待处理" }));
    expect(onTransitionStatus).toHaveBeenCalledWith({ to_status: "pending", action: "rollback" });
  });

  it("lets an admin move a declined feedback back to pending from the diagram", () => {
    const onTransitionStatus = vi.fn();
    renderWithI18n(
      <FeedbackWorkflowDiagram
        row={buildRow({
          status: "declined",
          transitions: [{ to_status: "pending", action: "rollback" }],
        })}
        onTransitionStatus={onTransitionStatus}
      />,
      { locale: "zh-Hans" },
    );
    fireEvent.click(screen.getByRole("button", { name: "流转到待处理" }));
    expect(onTransitionStatus).toHaveBeenCalledWith({ to_status: "pending", action: "rollback" });
  });

  it("renders no footer copy under the diagram for a closed feedback", () => {
    renderWithI18n(
      <FeedbackWorkflowDiagram
        row={buildRow({ status: "closed", transitions: [] })}
      />,
      { locale: "zh-Hans" },
    );
    expect(screen.queryByText("该反馈已结束流转。")).toBeNull();
  });
});
