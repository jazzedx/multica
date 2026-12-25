// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { InboxItem } from "../types";
import { inAppNoticeKind } from "./eligibility";

function item(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "item-1",
    workspace_id: "ws-a",
    recipient_type: "member",
    recipient_id: "member-1",
    actor_type: "agent",
    actor_id: "agent-1",
    type: "new_comment",
    severity: "info",
    issue_id: "issue-1",
    title: "Agent replied",
    body: "Done",
    issue_status: null,
    read: false,
    archived: false,
    created_at: "2026-05-18T00:00:00Z",
    details: null,
    ...overrides,
  };
}

describe("inAppNoticeKind", () => {
  it.each([
    ["new_comment from an agent", { type: "new_comment" as const }, "agent_reply"],
    ["mentioned", { type: "mentioned" as const }, "mentioned"],
    ["task_failed", { type: "task_failed" as const }, "task_failed"],
    ["agent_question", { type: "agent_question" as const }, "agent_question"],
  ])("maps %s to its kind", (_label, overrides, expected) => {
    expect(inAppNoticeKind(item(overrides))).toBe(expected);
  });

  it.each([
    ["a member's new_comment", { type: "new_comment" as const, actor_type: "member" as const }],
    ["an intermediate hand-off comment", { type: "new_comment" as const, details: { squad_handoff: "true" } }],
    ["an intermediate hand-off failure", { type: "task_failed" as const, details: { squad_handoff: "true" } }],
    ["status_changed", { type: "status_changed" as const }],
    ["assignee_changed", { type: "assignee_changed" as const }],
    ["reaction_added", { type: "reaction_added" as const }],
    ["a read item", { read: true }],
    ["an archived item", { archived: true }],
    ["an item without an issue", { issue_id: null }],
  ])("returns null for %s", (_label, overrides) => {
    expect(inAppNoticeKind(item(overrides))).toBeNull();
  });
});
