import { describe, expect, it } from "vitest";
import { experienceFeedbackRailBadgeCount } from "./rail-badge";
import type { ExperienceFeedbackSummary } from "./types";

const summary = (can_manage: boolean): ExperienceFeedbackSummary => ({
  all: 10,
  accepted_bucket: 0,
  closed_bucket: 0,
  pending_for_admin: 3,
  needs_verify_for_reporter: 2,
  sources: [],
  can_manage,
  poll_changes: false,
});

describe("experienceFeedbackRailBadgeCount", () => {
  it("adds the intake queue only when the server allows triage", () => {
    expect(experienceFeedbackRailBadgeCount(summary(true))).toBe(5);
    expect(experienceFeedbackRailBadgeCount(summary(false))).toBe(2);
  });

  it("is zero before the summary loads", () => {
    expect(experienceFeedbackRailBadgeCount(undefined)).toBe(0);
  });
});
