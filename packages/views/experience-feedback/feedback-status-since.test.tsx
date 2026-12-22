import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { renderWithI18n } from "../test/i18n";
import { ExperienceFeedbackList } from "./feedback-list";

vi.mock("../common/use-viewing-timezone", () => ({ useViewingTimezone: () => "Asia/Shanghai" }));
vi.mock("./feedback-linked-issue-cell", () => ({ FeedbackLinkedIssueCell: () => null }));
vi.mock("./feedback-handler-cell", () => ({ FeedbackHandlerCell: () => null }));

const initialWidth = window.innerWidth;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.innerWidth = initialWidth;
});

function renderRow(overrides: Partial<ExperienceFeedbackListItem>, locale: "en" | "zh-Hans" = "zh-Hans") {
  const row: ExperienceFeedbackListItem = {
    id: "fb-1", display_id: "TEST-BUG-42", title: "Sample feedback",
    type_key: "problem", scene_key: "feedback.hub", status: "awaiting_verification",
    created_at: "2026-12-01T09:00:00Z", updated_at: "2026-12-22T08:00:00Z",
    reporter: { type: "member", id: "u1", name: "Ash" },
    handler: null, linked_issue: null, transitions: [],
    permissions: {
      can_accept: false, can_assign: false, can_handover: false,
      can_verify: false, can_edit: false, can_delete: false, can_link: false,
    },
    ...overrides,
  };
  renderWithI18n(
    <ExperienceFeedbackList
      rows={[row]} totalInWorkspace={1} filtered={false} hasSearch={false}
      onClearFilters={vi.fn()} onCreate={vi.fn()}
    />,
    { locale },
  );
}

it.each([1024, 375])("shows how long an item has waited for verification at width %ipx", (width) => {
  window.innerWidth = width;
  renderRow({ status_changed_at: "2026-12-19T08:59:00Z" });
  expect(screen.getByText("已等待 3 天")).toBeInTheDocument();
});

it.each([
  ["2026-12-22T01:00:00Z", "Less than a day in this status"],
  ["2026-12-21T08:00:00Z", "1 day in this status"],
  ["2026-12-19T09:30:00Z", "2 days in this status"],
])("counts whole days since %s", (since, text) => {
  window.innerWidth = 1024;
  renderRow({ status_changed_at: since }, "en");
  expect(screen.getByText(text)).toBeInTheDocument();
});

it.each([
  { status_changed_at: undefined },
  { status_changed_at: "not a date" },
  { status: "accepted", status_changed_at: "2026-12-01T09:00:00Z" },
])("shows no waiting time for %o", (overrides) => {
  window.innerWidth = 1024;
  renderRow(overrides);
  expect(screen.getByText("Sample feedback")).toBeInTheDocument();
  expect(screen.queryByText(/已等待/)).toBeNull();
});
