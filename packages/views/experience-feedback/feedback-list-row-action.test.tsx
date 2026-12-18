/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { renderWithI18n } from "../test/i18n";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { FeedbackListRowAction } from "./feedback-list-row-action";

afterEach(cleanup);

const render = (ui: ReactElement) => renderWithI18n(ui, { locale: "zh-Hans" });

function buildRow(overrides: Partial<ExperienceFeedbackListItem> = {}): ExperienceFeedbackListItem {
  return {
    id: "fb-1",
    display_id: "VERT-BUG-1",
    type_key: "problem",
    title: "操作列",
    scene_key: "feedback.hub",
    status: "accepted",
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T10:00:00Z",
    reporter: { type: "member", id: "u-1", name: "yangrongfeng" },
    handler: null,
    linked_issue: null,
    permissions: {
      can_accept: false,
      can_assign: false,
      can_handover: true,
      can_verify: false,
      can_edit: true,
      can_delete: true,
      can_link: true,
    },
    transitions: [],
    ...overrides,
  };
}

describe("FeedbackListRowAction", () => {
  it("does not render a 查看详情 button", () => {
    render(<FeedbackListRowAction row={buildRow()} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "查看详情" })).toBeNull();
    expect(screen.getByRole("button", { name: "编辑" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除" })).toBeInTheDocument();
  });

  it("folds actions beyond two into a 更多 menu, keeping status-flow actions inline", async () => {
    const onHandover = vi.fn();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <FeedbackListRowAction
        row={buildRow()}
        onHandover={onHandover}
        onEdit={onEdit}
        onDelete={onDelete}
      />,
    );

    expect(screen.getByRole("button", { name: "交接任务" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();

    const moreTrigger = screen.getByRole("button", { name: "更多操作" });
    expect(moreTrigger).toHaveTextContent("更多");
    expect(moreTrigger.querySelector("svg")).not.toBeNull();
    fireEvent.click(moreTrigger);
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "删除" })).toBeInTheDocument());
  });

  it("shows both actions inline when there are only two", () => {
    render(<FeedbackListRowAction row={buildRow()} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "更多操作" })).toBeNull();
  });

  it("has no 指派处理人 button — assignment lives on the handler cell", () => {
    render(
      <FeedbackListRowAction
        row={buildRow({
          permissions: {
            can_accept: false,
            can_assign: true,
            can_handover: false,
            can_verify: false,
            can_edit: true,
            can_delete: true,
            can_link: true,
          },
        })}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /指派处理人|改派处理人/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "指派处理人" })).toBeNull();
  });

  it("keeps 编辑 available on closed and declined feedback", () => {
    for (const status of ["closed", "declined"]) {
      render(<FeedbackListRowAction row={buildRow({ status })} onEdit={vi.fn()} onDelete={vi.fn()} />);
      expect(screen.getByRole("button", { name: "编辑" })).toBeInTheDocument();
      cleanup();
    }
  });
});
