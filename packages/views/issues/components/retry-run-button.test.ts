// @vitest-environment node
import { expect, it } from "vitest";
import type { AgentTask } from "@multica/core/types";
import { canRetryRun } from "./retry-run-button";

const cancelled: AgentTask = {
  id: "run", agent_id: "agent", runtime_id: "runtime", issue_id: "issue", status: "cancelled", priority: 0,
  created_at: "2026-01-01T00:00:00Z", dispatched_at: null, started_at: null,
  completed_at: "2026-01-01T00:01:00Z", result: null, error: null,
};

it("offers no retry for a wakeup run withdrawn before it started", () => {
  expect(canRetryRun({ ...cancelled, wakeup_id: "wakeup" })).toBe(false);
  expect(canRetryRun({ ...cancelled, wakeup_id: "wakeup", status: "failed" })).toBe(true);
});

it.each(["local_directory_error", "runtime_access_revoked"])("keeps retry for a waiting wakeup run refused with %s", (failure_reason) => {
  expect(canRetryRun({ ...cancelled, wakeup_id: "wakeup", cancelled_by: { type: "system" }, failure_reason })).toBe(true);
});

it.each(["member", "agent"])("keeps retry for a run a %s cancelled", (type) => {
  expect(canRetryRun({ ...cancelled, cancelled_by: { type } })).toBe(true);
  expect(canRetryRun({ ...cancelled, wakeup_id: "wakeup", cancelled_by: { type } })).toBe(true);
});
