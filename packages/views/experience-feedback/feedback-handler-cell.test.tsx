/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { renderWithI18n } from "../test/i18n";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { FeedbackHandlerCell } from "./feedback-handler-cell";

afterEach(cleanup);

const render = (ui: ReactElement) => renderWithI18n(ui, { locale: "zh-Hans" });

function buildRow(overrides: Partial<ExperienceFeedbackListItem> = {}): ExperienceFeedbackListItem {
  return {
    id: "fb-1",
    display_id: "VERT-BUG-1",
    type_key: "problem",
    title: "处理人",
    scene_key: "feedback.hub",
    status: "accepted",
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T10:00:00Z",
    reporter: { type: "member", id: "u-1", name: "yangrongfeng" },
    handler: { type: "member", id: "u-2", name: "liangyuhan" },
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

describe("FeedbackHandlerCell", () => {
  it("turns the handler name itself into the assignment trigger", () => {
    render(<FeedbackHandlerCell row={buildRow()} onAssign={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "改派处理人：liangyuhan" });
    expect(trigger).toBeInTheDocument();
    expect(trigger).toHaveTextContent("liangyuhan");
  });

  it("lets an unassigned row be clicked to pick a handler", () => {
    render(
      <FeedbackHandlerCell
        row={buildRow({ handler: null, status: "pending" })}
        onAssign={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "指派处理人" })).toHaveTextContent("未指派");
  });

  it("still offers assignment on closed and declined feedback", () => {
    for (const status of ["closed", "declined"]) {
      render(
        <FeedbackHandlerCell
          row={buildRow({ status })}
          onAssign={vi.fn()}
        />,
      );
      expect(screen.getByRole("button", { name: "改派处理人：liangyuhan" })).toBeInTheDocument();
      cleanup();
    }
  });

  it("fills the whole table cell when fullCell is set", () => {
    render(<FeedbackHandlerCell row={buildRow()} onAssign={vi.fn()} fullCell />);
    const trigger = screen.getByRole("button", { name: "改派处理人：liangyuhan" });
    expect(trigger).toHaveClass("absolute", "inset-0", "w-full");
  });

  it("falls back to plain text when the viewer cannot assign", () => {
    render(
      <FeedbackHandlerCell
        row={buildRow({
          permissions: {
            can_accept: false,
            can_assign: false,
            can_handover: false,
            can_verify: false,
            can_edit: true,
            can_delete: true,
            can_link: true,
          },
        })}
        onAssign={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("liangyuhan")).toBeInTheDocument();
  });
});
