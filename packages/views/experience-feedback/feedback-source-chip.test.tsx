/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { FeedbackSourceChip } from "./feedback-list";

afterEach(cleanup);

function buildRow(overrides: Partial<ExperienceFeedbackListItem> = {}): ExperienceFeedbackListItem {
  return {
    id: "fb-1",
    display_id: "VERT-BUG-1",
    type_key: "problem",
    title: "来源",
    scene_key: "feedback.hub",
    status: "pending",
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T10:00:00Z",
    reporter: { type: "member", id: "u-1", name: "xiaomw" },
    handler: null,
    linked_issue: null,
    permissions: {
      can_accept: false,
      can_assign: false,
      can_handover: false,
      can_verify: false,
      can_edit: true,
      can_delete: true,
    },
    transitions: [],
    ...overrides,
  };
}

describe("FeedbackSourceChip", () => {
  it("shows the source workspace for feedback submitted from another workspace", () => {
    render(
      <FeedbackSourceChip
        row={buildRow({
          source_workspace: { id: "ws-2", name: "inteplm-v20", slug: "inteplm-v20" },
        })}
      />,
    );
    expect(screen.getByText("来源：inteplm-v20")).toBeInTheDocument();
  });

  it("renders nothing when the feedback was submitted in the hub itself", () => {
    const { container } = render(
      <FeedbackSourceChip row={buildRow({ source_workspace: null })} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
