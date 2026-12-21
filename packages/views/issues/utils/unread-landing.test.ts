// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { IssueUnread, TimelineEntry } from "@multica/core/types";
import { resolveUnreadLanding, unreadCountdownSeconds, UNREAD_HIGHLIGHT_MS } from "./unread-landing";

const comment = (overrides: Partial<TimelineEntry>): TimelineEntry => ({
  type: "comment",
  id: "comment-1",
  actor_type: "agent",
  actor_id: "agent-1",
  content: "hello",
  parent_id: null,
  created_at: "2026-01-01T00:00:00Z",
  comment_type: "comment",
  ...overrides,
});

const unread = (overrides: Partial<IssueUnread>): IssueUnread => ({
  issue_id: "issue-1",
  outcome: "completed",
  agent_id: "agent-1",
  task_id: "task-1",
  comment_id: "comment-last",
  created_at: "2026-01-02T00:00:00Z",
  ...overrides,
});

describe("resolveUnreadLanding", () => {
  it("lands on the first comment its run left, not the last result", () => {
    const timeline = [
      comment({ id: "member-root", actor_type: "member", parent_id: null }),
      comment({ id: "comment-last", source_task_id: "task-1", parent_id: "member-root", created_at: "2026-01-01T00:02:00Z" }),
      comment({ id: "comment-first", source_task_id: "task-1", parent_id: "member-root", created_at: "2026-01-01T00:01:00Z" }),
      comment({ id: "other-agent", source_task_id: "task-2", parent_id: "member-root" }),
    ];
    const landing = resolveUnreadLanding(timeline, unread({}));
    expect(landing).not.toBeNull();
    expect(landing!.targetId).toBe("comment-first");
    expect(landing!.targetIsComment).toBe(true);
    expect(landing!.count).toBe(2);
    expect([...landing!.highlightIds].sort()).toEqual(["comment-first", "comment-last"]);
    expect(landing!.taskId).toBe("task-1");
  });

  it("ignores deleted comments and comments from other runs", () => {
    const timeline = [
      comment({ id: "deleted", source_task_id: "task-1", deleted_at: "2026-01-01T00:05:00Z" }),
      comment({ id: "live", source_task_id: "task-1" }),
      comment({ id: "other", source_task_id: "task-2" }),
    ];
    const landing = resolveUnreadLanding(timeline, unread({ comment_id: "other" }));
    expect(landing!.targetId).toBe("live");
    expect(landing!.count).toBe(1);
  });

  it("opens on the run block when the run left no comment", () => {
    const landing = resolveUnreadLanding([comment({ id: "member-root", actor_type: "member" })], unread({ comment_id: null }));
    expect(landing).toEqual({
      targetId: "task-1",
      targetIsComment: false,
      highlightIds: new Set(["task-1"]),
      count: 1,
      taskId: "task-1",
    });
  });

  it("has no landing for a manual mark or no mark", () => {
    expect(resolveUnreadLanding([comment({ id: "member-root" })], unread({ outcome: "manual", agent_id: null, task_id: null, comment_id: null }))).toBeNull();
    expect(resolveUnreadLanding([comment({ id: "member-root" })], null)).toBeNull();
  });

  it("falls back to the comment_id when a non-manual mark has no task id", () => {
    const landing = resolveUnreadLanding(
      [comment({ id: "c1", source_task_id: null }), comment({ id: "c2", source_task_id: null })],
      unread({ task_id: null, comment_id: "c2" }),
    );
    expect(landing!.targetId).toBe("c2");
    expect(landing!.count).toBe(1);
  });

  it("returns null when the fallback comment is missing or deleted", () => {
    expect(resolveUnreadLanding([], unread({ task_id: null, comment_id: "gone" }))).toBeNull();
    expect(resolveUnreadLanding([comment({ id: "c2", deleted_at: "2026-01-01T01:00:00Z" })], unread({ task_id: null, comment_id: "c2" }))).toBeNull();
  });
});

describe("unreadCountdownSeconds", () => {
  it("rounds up to whole seconds and never goes below zero", () => {
    expect(UNREAD_HIGHLIGHT_MS).toBe(60_000);
    expect(unreadCountdownSeconds(60_000)).toBe(60);
    expect(unreadCountdownSeconds(59_001)).toBe(60);
    expect(unreadCountdownSeconds(59_000)).toBe(59);
    expect(unreadCountdownSeconds(1)).toBe(1);
    expect(unreadCountdownSeconds(0)).toBe(0);
    expect(unreadCountdownSeconds(-500)).toBe(0);
  });
});
