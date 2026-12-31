// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readOutcome, runReason, reviewState, deliverySchema } from "./model";

describe("run decisions", () => {
  it.each([
    ["agent_error.provider_quota_limit", "quota"],
    ["agent_error.provider_capacity_or_rate_limit", "rate"],
    ["agent_error.context_overflow", "context"],
    ["runtime_access_denied", "auth"],
    ["environment_prepare_failed", "startup"],
    ["manual", "stopped"],
    ["unrecognized", "unknown"],
  ])("distinguishes %s without inspecting raw error text", (failure_reason, expected) => {
    expect(runReason({ status: "failed", failure_reason }, null)).toBe(expected);
  });

  it("favors explicit stop and live states over a late output-limit frame", () => {
    const result = readOutcome({ outcome: { stop_reason_class: "output_limit" } });
    expect(runReason({ status: "cancelled" }, result)).toBe("stopped");
    expect(runReason({ status: "running" }, result)).toBe("active");
    expect(runReason({ status: "failed" }, result)).toBe("output");
    expect(runReason({ status: "completed" }, null)).toBe("unreported");
    expect(runReason({ status: "failed", stop_reason_class: "interrupted" }, null)).toBe("interrupted");
  });

  it.each(["not_requested", "resumed", "rejected", "new_session", "unknown"])("keeps session outcome %s separate from usage", (resume_status) => {
    const result = readOutcome({ outcome: { resume_status, resume_rejected: true, last_turn_output_tokens: 0, run_output_tokens: -1 } });
    expect(result).toMatchObject({
      resume_status, resumed: null, resume_rejected: true, work_dir_matches: null,
      last_turn_output_tokens: 0, run_output_tokens: null, effective_max_output_tokens: null,
    });
  });

  it("does not carry arbitrary diagnostics, session tokens, or paths from older clients", () => {
    const result = readOutcome({ outcome: {
      requested_session_id: "sensitive", actual_session_id: "sensitive", resume_reason: "sensitive",
      diagnostics: { step: "launch", path: "/private/sensitive", system_error: "sensitive", process_identity: "sensitive" },
    } });
    expect(JSON.stringify(result)).not.toContain("sensitive");
    expect(result?.diagnostics?.step).toBe("launch");
    expect(result?.diagnostics?.path).toBeNull();
    expect(result?.resume_status).toBe("unknown");
  });

  it("separates read and write access failures", () => {
    for (const [system_error_code, reason] of [
      ["REPOSITORY_READ_DENIED", "repository"], ["REPOSITORY_WRITE_DENIED", "repositoryWrite"],
      ["WINERROR_5", "access"], ["SEC_E_UNTRUSTED_ROOT", "certificate"], ["EXECUTABLE_NOT_FOUND", "tool"],
    ]) {
      const diagnostics = { step: "environment", system_error_code };
      expect(runReason({ status: "failed" }, readOutcome({ outcome: { diagnostics } }))).toBe(reason);
    }
  });

  it("never treats a previous receipt as acceptance for a new revision", () => {
    const data = deliverySchema.parse({
      run_id: "run", issue_revision: 4, revision: 2, delivery: { delivered_scope: "Output" },
      receipt: { revision: 1, decision: "received" }, acceptance: "accepted", can_review: true,
    });
    expect(reviewState(data)).toMatchObject({ receipt: null, review: false, acceptance: "pending" });
    const current = { ...data, receipt: { ...data.receipt!, revision: 2 }, acceptance: "pending" as const };
    expect(reviewState(current).review).toBe(true);
    expect(reviewState({ ...current, can_review: false }).review).toBe(false);
    expect(reviewState({ ...current, issue_revision: 0 }).review).toBe(false);
    expect(reviewState({ ...current, receipt: null }).review).toBe(false);
    expect(reviewState({ ...current, scope_changed: true, can_receive: true })).toMatchObject({
      review: false, receive: false, receipt: null, acceptance: "pending",
    });
  });

  it("fails closed on unknown roles, missing records and unknown results", () => {
    const data = deliverySchema.parse({
      run_id: "run", issue_revision: 2, revision: 0, delivery: null,
      acceptance: "future-decision", can_receive: true, can_edit: "1",
    });
    expect(reviewState(data)).toMatchObject({ edit: false, receive: false, review: false });
    expect(deliverySchema.safeParse({ revision: 0, can_edit: true }).success).toBe(false);
  });
});
