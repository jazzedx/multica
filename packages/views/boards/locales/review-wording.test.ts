// @vitest-environment node
import { describe, expect, it } from "vitest";
import { RESOURCES } from "../../locales";
import zhHansBoards from "./zh-Hans.json";

function leaves(obj: unknown, prefix = "", out: [string, string][] = []): [string, string][] {
  if (typeof obj === "string") out.push([prefix, obj]);
  else if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) leaves(v, prefix ? `${prefix}.${k}` : k, out);
  }
  return out;
}

// The in_review status is called 审核中 in zh-Hans, and acting on it is 审核.
// A second word for the same step (验收) made the board, the inbox and the
// status chip read as three different states.
describe("zh-Hans review wording", () => {
  const statusName = (RESOURCES["zh-Hans"] as { issues: { status: { in_review: string } } }).issues.status
    .in_review;

  it("names the board's review state after the status", () => {
    expect(statusName).toBe("审核中");
    expect(zhHansBoards.task.columns.confirm).toBe(statusName);
    expect(zhHansBoards.task.filter.confirm).toBe(statusName);
    expect(zhHansBoards.task.summary.confirm).toBe(statusName);
  });

  it("uses 审核 for the review step and reserves 验收 for acceptance criteria", () => {
    const acceptanceCriteriaCopy = new Set([
      "requirements.coverage.acceptance",
      "requirements.coverage.no_criteria",
    ]);
    const offenders = [
      ...leaves(zhHansBoards, "boards"),
      ...leaves(RESOURCES["zh-Hans"]),
    ].filter(([key, value]) => value.includes("验收") && !acceptanceCriteriaCopy.has(key));
    expect(offenders).toEqual([]);
  });
});
