/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { renderWithI18n } from "../test/i18n";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { FeedbackWorkflowCell } from "./feedback-workflow-cell";

afterEach(cleanup);

const render = (ui: ReactElement) => renderWithI18n(ui, { locale: "zh-Hans" });

function buildRow(overrides: Partial<ExperienceFeedbackListItem> = {}): ExperienceFeedbackListItem {
  return {
    id: "fb-1",
    display_id: "VERT-BUG-1",
    type_key: "problem",
    title: "状态下拉",
    scene_key: "feedback.hub",
    status: "pending",
    created_at: "2026-12-16T09:00:00Z",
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
      can_link: true,
    },
    transitions: [
      { to_status: "accepted", action: "accept" },
      { to_status: "declined", action: "decline" },
    ],
    ...overrides,
  };
}

describe("FeedbackWorkflowCell", () => {
  // Regression: `DropdownMenuLabel` is Base UI's Menu.GroupLabel and throws
  // (invariant #31, blanking the whole page through the error boundary) unless
  // a Menu.Group wraps it.
  it("opens the status menu without throwing and lists the transitions", async () => {
    const thrown: unknown[] = [];
    const onCaught = vi.fn((event: ErrorEvent) => thrown.push(event.error));
    window.addEventListener("error", onCaught);
    try {
      render(<FeedbackWorkflowCell row={buildRow()} />);
      fireEvent.click(screen.getByRole("button", { name: /待处理/ }));
      await waitFor(() => expect(screen.getByText("选择流转状态")).toBeInTheDocument());
      expect(screen.getByRole("menuitem", { name: "已接纳" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "未接纳" })).toBeInTheDocument();
      expect(thrown).toEqual([]);
    } finally {
      window.removeEventListener("error", onCaught);
    }
  });

  it("hands the picked transition back to the row", async () => {
    const onTransitionStatus = vi.fn();
    render(<FeedbackWorkflowCell row={buildRow()} onTransitionStatus={onTransitionStatus} />);
    fireEvent.click(screen.getByRole("button", { name: /待处理/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "已接纳" }));
    expect(onTransitionStatus).toHaveBeenCalledWith(
      expect.objectContaining({ display_id: "VERT-BUG-1" }),
      { to_status: "accepted", action: "accept" },
    );
  });

  it("offers admin rollback options on a terminal feedback", async () => {
    const onTransitionStatus = vi.fn();
    render(
      <FeedbackWorkflowCell
        row={buildRow({
          status: "closed",
          transitions: [
            { to_status: "awaiting_verification", action: "rollback" },
            { to_status: "pending", action: "rollback" },
          ],
        })}
        onTransitionStatus={onTransitionStatus}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /已闭环/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "待处理" }));
    expect(onTransitionStatus).toHaveBeenCalledWith(
      expect.objectContaining({ display_id: "VERT-BUG-1" }),
      { to_status: "pending", action: "rollback" },
    );
  });

  it("shows the 待验证 status without the extra yellow verify tag", () => {
    render(
      <FeedbackWorkflowCell
        row={buildRow({
          status: "awaiting_verification",
          permissions: {
            can_accept: false,
            can_assign: true,
            can_handover: false,
            can_verify: true,
            can_edit: true,
            can_delete: true,
            can_link: true,
          },
          transitions: [{ to_status: "closed", action: "verify_pass" }],
        })}
      />,
    );
    expect(screen.getByText("待验证")).toBeInTheDocument();
    expect(screen.queryByText("需你验证")).toBeNull();
    expect(screen.queryByText("待我验证")).toBeNull();
  });

  it("renders a plain pill for a terminal feedback, with no menu", () => {
    render(<FeedbackWorkflowCell row={buildRow({ status: "closed", transitions: [] })} />);
    expect(screen.getByText("已闭环")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /已闭环/ })).toBeNull();
  });
});
