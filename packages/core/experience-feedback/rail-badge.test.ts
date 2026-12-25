import { describe, expect, it } from "vitest";
import { experienceFeedbackRailBadgeCount, experienceFeedbackRailView } from "./rail-badge";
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

describe("experienceFeedbackRailView", () => {
  it("opens the queue the badge counts", () => {
    expect(experienceFeedbackRailView(summary(true))).toBe("pending_admin");
    expect(experienceFeedbackRailView(summary(false))).toBe("needs_verify");
    expect(experienceFeedbackRailView({ ...summary(true), pending_for_admin: 0 })).toBe("needs_verify");
    expect(
      experienceFeedbackRailView({ ...summary(true), pending_for_admin: 0, needs_verify_for_reporter: 0 }),
    ).toBeNull();
    expect(experienceFeedbackRailView(undefined)).toBeNull();
  });
});
