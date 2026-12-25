/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { renderWithI18n } from "../test/i18n";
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
      can_link: true,
    },
    transitions: [],
    ...overrides,
  };
}

describe("FeedbackSourceChip", () => {
  it.each([
    ["zh-Hans", "工作区：Design"],
    ["zh-Hant", "工作區：Design"],
    ["en", "Workspace: Design"],
    ["ja", "ワークスペース：Design"],
    ["ko", "워크스페이스: Design"],
    ["es", "Espacio de trabajo: Design"],
    ["fr", "Espace de travail : Design"],
    ["pt-BR", "Espaço de trabalho: Design"],
    ["ru", "Рабочее пространство: Design"],
  ] as const)("shows the source workspace in %s", (locale, expected) => {
    renderWithI18n(
      <FeedbackSourceChip
        row={buildRow({
          source_workspace: { id: "ws-2", name: "Design", slug: "design" },
        })}
      />,
      { locale },
    );
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("renders nothing when the feedback was submitted in the hub itself", () => {
    const { container } = renderWithI18n(
      <FeedbackSourceChip row={buildRow({ source_workspace: null })} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
