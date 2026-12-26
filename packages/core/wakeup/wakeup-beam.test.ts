// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AgentTask, ChatWakeup } from "../types";
import { beamKey, latestChatWakeupFireId, latestIssueWakeupFireId } from "./wakeup-beam";

function task(overrides: Partial<AgentTask> & { id: string }): AgentTask {
  return {
    agent_id: "agent-1",
    runtime_id: "runtime-1",
    issue_id: "issue-1",
    status: "completed",
    priority: 0,
    dispatched_at: null,
    started_at: null,
    completed_at: null,
    result: null,
    error: null,
    created_at: "2026-12-26T00:00:00Z",
    ...overrides,
  } as AgentTask;
}

function wakeup(overrides: Partial<ChatWakeup> & { id: string }): ChatWakeup {
  return {
    chat_session_id: "session-1",
    agent_id: "agent-1",
    title: "Wakeup",
    instruction: "Check",
    kind: "at",
    interval_seconds: null,
    fire_at: null,
    next_eval_at: "2026-12-26T00:00:00Z",
    expires_at: "2026-12-27T00:00:00Z",
    status: "fired",
    end_reason: null,
    ended_at: null,
    check_count: 0,
    last_check_note: null,
    last_checked_at: null,
    last_task_id: null,
    last_fired_at: null,
    last_error: null,
    source_message_id: null,
    source_task_id: null,
    created_at: "2026-12-26T00:00:00Z",
    updated_at: "2026-12-26T00:00:00Z",
    ...overrides,
  } as ChatWakeup;
}

describe("beamKey", () => {
  it("namespaces the object id by scope", () => {
    expect(beamKey("issue", "issue-1")).toBe("issue:issue-1");
    expect(beamKey("chat", "session-1")).toBe("chat:session-1");
  });
});

describe("latestIssueWakeupFireId", () => {
  it("picks the newest run started by a member wakeup", () => {
    const tasks = [
      task({ id: "plain", created_at: "2026-12-26T03:00:00Z" }),
      task({ id: "old-wakeup", wakeup_id: "w1", created_at: "2026-12-26T01:00:00Z" }),
      task({ id: "new-wakeup", wakeup_id: "w1", created_at: "2026-12-26T02:00:00Z" }),
    ];
    expect(latestIssueWakeupFireId(tasks)).toBe("new-wakeup");
  });

  it("ignores platform system-rule runs", () => {
    const tasks = [
      task({ id: "member-wakeup", wakeup_id: "w1", created_at: "2026-12-26T01:00:00Z" }),
      task({
        id: "system-wakeup",
        wakeup_id: "w2",
        wakeup_system_rule: "child_done",
        created_at: "2026-12-26T02:00:00Z",
      }),
    ];
    expect(latestIssueWakeupFireId(tasks)).toBe("member-wakeup");
  });

  it("returns null for empty, missing, or wakeup-free task lists", () => {
    expect(latestIssueWakeupFireId(undefined)).toBeNull();
    expect(latestIssueWakeupFireId([])).toBeNull();
    expect(latestIssueWakeupFireId([task({ id: "plain" })])).toBeNull();
  });

  it("treats a missing created_at as the oldest", () => {
    const tasks = [
      task({ id: "no-date", wakeup_id: "w1", created_at: "" }),
      task({ id: "dated", wakeup_id: "w1", created_at: "2026-12-26T01:00:00Z" }),
    ];
    expect(latestIssueWakeupFireId(tasks)).toBe("dated");
  });
});

describe("latestChatWakeupFireId", () => {
  it("picks the most recently fired wakeup and its run id", () => {
    const wakeups = [
      wakeup({ id: "w1", last_fired_at: "2026-12-26T01:00:00Z", last_task_id: "t1" }),
      wakeup({ id: "w2", last_fired_at: "2026-12-26T03:00:00Z", last_task_id: "t2" }),
      wakeup({ id: "w3", last_fired_at: "2026-12-26T02:00:00Z", last_task_id: "t3" }),
    ];
    expect(latestChatWakeupFireId(wakeups)).toBe("t2");
  });

  it("falls back to wakeup id and fire time when the run id is missing", () => {
    const wakeups = [
      wakeup({ id: "w1", last_fired_at: "2026-12-26T01:00:00Z", last_task_id: null }),
    ];
    expect(latestChatWakeupFireId(wakeups)).toBe("w1:2026-12-26T01:00:00Z");
  });

  it("returns null when no wakeup has fired", () => {
    expect(latestChatWakeupFireId(undefined)).toBeNull();
    expect(latestChatWakeupFireId([])).toBeNull();
    expect(latestChatWakeupFireId([wakeup({ id: "w1", last_fired_at: null })])).toBeNull();
  });
});
