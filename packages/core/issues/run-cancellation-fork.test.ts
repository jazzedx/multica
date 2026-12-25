// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AgentTask } from "../types";
import { isIntentionalCancellation, isWithdrawnWakeupRun } from "./run-cancellation-fork";

function run(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "run", agent_id: "agent", runtime_id: "runtime", issue_id: "issue", status: "cancelled", priority: 0,
    created_at: "2026-01-01T00:00:00Z", dispatched_at: null, started_at: null,
    completed_at: "2026-01-01T00:01:00Z", result: null, error: null, wakeup_id: "wakeup", ...overrides,
  };
}

describe("isWithdrawnWakeupRun", () => {
  it("matches a wakeup run cancelled before it started", () => {
    expect(isWithdrawnWakeupRun(run())).toBe(true);
    expect(isWithdrawnWakeupRun(run({ cancelled_by: { type: "system" } }))).toBe(true);
  });

  it.each<[string, Partial<AgentTask>]>([
    ["started", { started_at: "2026-01-01T00:00:30Z" }],
    ["failed", { status: "failed" }],
    ["not from a wakeup", { wakeup_id: undefined }],
    ["stopped by a member", { cancelled_by: { type: "member", id: "user" } }],
    ["stopped by an agent", { cancelled_by: { type: "agent", id: "agent" } }],
    ["refused for its local directory", { cancelled_by: { type: "system" }, dispatched_at: "2026-01-01T00:00:10Z", failure_reason: "local_directory_error" }],
    ["cut off from its runtime", { cancelled_by: { type: "system" }, failure_reason: "runtime_access_revoked" }],
  ])("does not match a run that is %s", (_name, overrides) => {
    expect(isWithdrawnWakeupRun(run(overrides))).toBe(false);
  });
});

describe("isIntentionalCancellation", () => {
  it.each<[string, Partial<AgentTask>]>([
    ["member", { cancelled_by: { type: "member" } }],
    ["agent", { cancelled_by: { type: "agent" } }],
    ["comment change", { cancelled_by_comment_change: true }],
    ["reassignment", { reassigned_to_task_id: "next" }],
  ])("covers a cancellation by %s", (_name, overrides) => {
    expect(isIntentionalCancellation(run({ wakeup_id: undefined, ...overrides }))).toBe(true);
  });

  it("covers a withdrawn wakeup run but not an unexplained cancellation", () => {
    expect(isIntentionalCancellation(run())).toBe(true);
    expect(isIntentionalCancellation(run({ wakeup_id: undefined }))).toBe(false);
    expect(isIntentionalCancellation(run({ started_at: "2026-01-01T00:00:30Z" }))).toBe(false);
  });

  it.each(["local_directory_error", "runtime_access_revoked"])("keeps the failure hint for a waiting run refused with %s", (failure_reason) => {
    expect(isIntentionalCancellation(run({ cancelled_by: { type: "system" }, failure_reason }))).toBe(false);
  });
});
