import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";

const calls = vi.hoisted(() => ({ current: [] as unknown[] }));
vi.mock("./app-call-chips", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./app-call-chips")>();
  return {
    ...actual,
    useIssueAppCalls: () => ({ calls: calls.current, appName: (slug: string) => (slug === "welink" ? "WeLink" : slug) }),
  };
});

import { IssueAppsSection } from "./issue-apps-section";

afterEach(cleanup);

it("counts calls one by one and deduplicates deliveries by delivery_id", () => {
  calls.current = [
    { id: "c1", task_id: "t1", agent_id: "a1", account_scope: "personal", account_owner_user_id: "u1", toolkit_slug: "welink", tool_slug: "welink_send_notification", action_class: "send", outcome: "ok", request_id: null, error: null, delivery_id: "d1", delivery_status: "simulated", created_at: "2026-12-31T00:00:00Z" },
    { id: "c2", task_id: "t1", agent_id: "a1", account_scope: "personal", account_owner_user_id: "u1", toolkit_slug: "welink", tool_slug: "welink_send_notification", action_class: "send", outcome: "ok", request_id: null, error: null, delivery_id: "d1", delivery_status: "simulated", created_at: "2026-12-31T00:00:01Z" },
    { id: "c3", task_id: "t1", agent_id: "a1", account_scope: "personal", account_owner_user_id: "u1", toolkit_slug: "welink", tool_slug: "welink_send_notification", action_class: "send", outcome: "ok", request_id: null, error: null, delivery_id: "d1", delivery_status: "simulated", created_at: "2026-12-31T00:00:02Z" },
    { id: "c4", task_id: "t1", agent_id: "a1", account_scope: "personal", account_owner_user_id: "u1", toolkit_slug: "welink", tool_slug: "welink_get_delivery", action_class: "read", outcome: "ok", request_id: null, error: null, delivery_id: null, delivery_status: undefined, created_at: "2026-12-31T00:00:03Z" },
  ];
  renderWithI18n(<IssueAppsSection issueId="i1" />);
  const section = screen.getByText("WeLink").closest("div.flex")!;
  expect(section.textContent).toContain("4 calls");
  expect(section.textContent).toContain("4 Ran");
  expect(section.textContent).toContain("1 Simulated");
  expect(section.textContent).not.toContain("3 Simulated");
  expect(section.querySelector("[data-delivery-ids]")?.getAttribute("data-delivery-ids")).toBe("d1");
});

it("keeps the short accepted label and explains it in a focusable tooltip", async () => {
  calls.current = [
    { id: "c1", task_id: "t1", agent_id: "a1", account_scope: "personal", account_owner_user_id: "u1", toolkit_slug: "welink", tool_slug: "welink_send_notification", action_class: "send", outcome: "ok", request_id: null, error: null, delivery_id: "d1", delivery_status: "accepted", created_at: "2026-12-31T00:00:00Z" },
  ];
  renderWithI18n(<IssueAppsSection issueId="i1" />);
  const accepted = screen.getByTestId("welink-delivery-accepted");
  expect(accepted.textContent).toBe("1 Accepted");
  const hint = "WeLink has received the notification; whether the user has read it cannot be determined.";
  expect(screen.queryByText(hint)).toBeNull();
  accepted.focus();
  fireEvent.focus(accepted);
  await waitFor(() => expect(screen.getByText(hint)).toBeTruthy(), { timeout: 2000 });
});
