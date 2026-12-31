// @vitest-environment node
import { describe, expect, it } from "vitest";
import { nextStep, readEvidence, stepCopy as c, type Evidence, type StepIssue } from "./next-step";

const issue: StepIssue = { status: "in_review", description: "## 验收标准\n- Font size", revision: 4 };
const material = { handoff_owner: "Author", blocking_reason: "", remaining_scope: "", next_action: "Review" };
const evidence: Evidence = {
  issue_revision: 4, revision: 2, can_accept: false, can_check: false, delivery: material, scope_changed: false, can_edit: false, can_receive: false, can_review: false,
  receipt: { revision: 2, decision: "received", reason: "Evidence present" }, acceptance: "pending",
};
const base = { issue, owner: "Author", reviewer: "Reader", evidence, candidate: false, mine: false };

describe("workbench next step", () => {
  it("reads criteria from issue detail and distinguishes waiting from an authorized action", () => {
    expect(nextStep(base)).toMatchObject({ next: c.waiting, criteria: "Font size", owner: "Reader", action: c.detail });
    expect(nextStep({ ...base, evidence: { ...evidence, can_accept: true } })).toMatchObject({ next: c.review, action: c.reviewOpen });
    expect(nextStep({ ...base, evidence: { ...evidence, can_review: true } })).toMatchObject({ next: c.review, action: c.reviewOpen });
    expect(nextStep({ ...base, evidence: { ...evidence, receipt: null, can_receive: true } }).next).toBe(c.receipt);
    expect(nextStep({ ...base, evidence: { ...evidence, receipt: null } }).next).toBe(c.waitingReceipt);
  });
  it("never infers acceptance from missing, malformed or stale information", () => {
    const done = { ...base, issue: { ...issue, status: "done" } };
    expect(nextStep(done).next).toBe(c.waiting);
    for (const value of [null, { ...evidence, issue_revision: 3 }, { ...evidence, revision: 3 }, { ...evidence, receipt: null, acceptance: "accepted" as const }]) {
      expect(nextStep({ ...done, evidence: value }).action).toBe(c.refresh);
    }
    expect(readEvidence({ ...evidence, acceptance: "unexpected" })).toBeNull();
    expect(nextStep({ ...done, evidence: { ...evidence, acceptance: "accepted" } }).next).toBe(c.accepted);
    expect(nextStep({ ...done, evidence: { ...evidence, acceptance: "accepted", scope_changed: true } }).blocker).toBe(c.changed);
  });
  it("keeps a missing owner distinct from blocked, returned and terminated", () => {
    const empty = { ...evidence, revision: 0, delivery: null, receipt: null };
    expect(nextStep({ ...base, issue: { ...issue, status: "todo" }, owner: null, evidence: empty, candidate: true }))
      .toMatchObject({ next: c.candidate, owner: c.assign });
    expect(nextStep({ ...base, issue: { ...issue, status: "blocked" }, evidence: { ...evidence, delivery: { ...material, blocking_reason: "Need samples" } } }))
      .toMatchObject({ next: c.blocked, blocker: "Need samples" });
    expect(nextStep({ ...base, evidence: { ...evidence, receipt: { decision: "returned", reason: "Missing sample", revision: 2 } } }))
      .toMatchObject({ next: c.returned, blocker: "Missing sample" });
    expect(nextStep({ ...base, issue: { ...issue, status: "cancelled" } }).next).toBe(c.ended);
  });
});
