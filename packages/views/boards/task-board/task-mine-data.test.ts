// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { InboxItem } from "@multica/core/types";
import { buildMineRows, mineKindForEntry, unreadIssueMentions } from "./task-mine-data";
import type { TaskBoardEntry } from "./task-board-data";
import { indexCollaboration } from "../boards-model";

function inbox(partial: Partial<InboxItem> & Pick<InboxItem, "id" | "issue_id">): InboxItem {
  return {
    workspace_id: "ws",
    recipient_type: "member",
    recipient_id: "u1",
    actor_type: "member",
    actor_id: "u2",
    type: "mentioned",
    severity: "attention",
    title: "Mention",
    body: "hello",
    issue_status: "in_progress",
    read: false,
    archived: false,
    created_at: "2026-12-14T08:00:00Z",
    details: null,
    ...partial,
  };
}

describe("unreadIssueMentions", () => {
  it("keeps newest unread mention per issue", () => {
    const map = unreadIssueMentions([
      inbox({ id: "a", issue_id: "i1", created_at: "2026-12-14T08:00:00Z" }),
      inbox({ id: "b", issue_id: "i1", created_at: "2026-12-14T09:00:00Z" }),
      inbox({ id: "c", issue_id: "i2", read: true }),
    ]);
    expect(map.size).toBe(1);
    expect(map.get("i1")?.id).toBe("b");
  });
});

describe("mineKindForEntry", () => {
  const index = indexCollaboration({
    window_hours: 24,
    generated_at: "2026-12-14T10:00:00Z",
    issues: [
      {
        id: "i1",
        identifier: "MUL-1",
        title: "One",
        status: "in_review",
        status_category: "started",
        requester_id: "u1",
        creator_type: "member",
        creator_id: "u1",
        root_issue_id: "i1",
        blocked_by: [],
        blocked_count: 0,
        created_at: "",
        updated_at: "",
        assignee_type: null,
        assignee_id: null,
        parent_issue_id: null,
      },
    ],
    runs: [],
    unattached: [],
    truncated: false,
    issue_durations: {},
  });

  it("prefers confirm over mention on the same issue", () => {
    const entry: TaskBoardEntry = {
      issueId: "i1",
      identifier: "MUL-1",
      title: "One",
      status: "in_review",
      columnId: "confirm",
      row: null,
    };
    const mentions = new Map([["i1", inbox({ id: "m", issue_id: "i1" })]]);
    expect(mineKindForEntry(entry, "u1", index, mentions)).toBe("confirm");
  });
});

describe("buildMineRows", () => {
  it("includes mention-only issues not on the collaboration board", () => {
    const index = indexCollaboration({
      window_hours: 24,
      generated_at: "2026-12-14T10:00:00Z",
      issues: [],
      runs: [],
      unattached: [],
      truncated: false,
      issue_durations: {},
    });
    const rows = buildMineRows(
      index,
      [],
      [inbox({ id: "m", issue_id: "off-window", issue_identifier: "MUL-9", title: "Off window" })],
      "u1",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("mention");
    expect(rows[0]!.entry.identifier).toBe("MUL-9");
  });
});