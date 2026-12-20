import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { FeedbackEventTimeline } from "./feedback-event-timeline";

vi.mock("../common/relative-time", () => ({ RelativeTime: () => null }));

afterEach(cleanup);

const base = { actor_type: "member", actor_id: "u1", actor_name: "Ada", created_at: "2026-01-01T00:00:00Z" };

const events = [
  { ...base, id: "e1", kind: "system", to_status: "pending", action: "created" },
  { ...base, id: "e2", kind: "assignment", action: "set_handler" },
  { ...base, id: "e3", kind: "status_change", action: "add_issue" },
  { ...base, id: "e4", kind: "system", action: "updated" },
  { ...base, id: "e5", kind: "system", action: "attachment_added" },
  { ...base, id: "e6", kind: "status_change", from_status: "pending", to_status: "accepted", action: "accept" },
  { ...base, id: "e7", kind: "status_change" },
];

it("describes each event in words instead of its raw kind", () => {
  renderWithI18n(<FeedbackEventTimeline events={events} typeKey="problem" />, { locale: "en" });
  for (const text of [
    "Ada submitted the feedback",
    "Ada changed the handler",
    "Ada added a linked task",
    "Ada edited the feedback",
    "Ada added an attachment",
    "Ada updated the feedback",
  ]) {
    expect(screen.getByText(text)).toBeInTheDocument();
  }
  expect(document.body.textContent).not.toMatch(/assignment|status_change|· system/);
});

it("uses the zh-Hans phrases", () => {
  renderWithI18n(<FeedbackEventTimeline events={events.slice(1, 2)} />, { locale: "zh-Hans" });
  expect(screen.getByText("Ada 更改了处理人")).toBeInTheDocument();
});
