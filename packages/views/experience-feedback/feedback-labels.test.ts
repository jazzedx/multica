// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  EXPERIENCE_FEEDBACK_STATUS_ORDER,
  EXPERIENCE_FEEDBACK_WORKFLOW_CHOICES,
  experienceFeedbackDeclineConfirmMessage,
  experienceFeedbackStatusDotVariant,
  experienceFeedbackStatusLabel,
  experienceFeedbackTypeDocumentLabel,
  experienceFeedbackTypeLabel,
  experienceFeedbackTypeTextClass,
  experienceFeedbackTypeTone,
  experienceFeedbackVerifyPassConfirmMessage,
  isExperienceFeedbackTerminalStatus,
} from "./feedback-labels";

describe("experienceFeedbackStatusLabel", () => {
  it("names every workflow state", () => {
    expect(experienceFeedbackStatusLabel("pending")).toBe("待处理");
    expect(experienceFeedbackStatusLabel("accepted")).toBe("已接纳");
    expect(experienceFeedbackStatusLabel("in_progress")).toBe("开发中");
    expect(experienceFeedbackStatusLabel("awaiting_verification")).toBe("待验证");
    expect(experienceFeedbackStatusLabel("closed")).toBe("已闭环");
    expect(experienceFeedbackStatusLabel("declined")).toBe("未接纳");
  });

  it("calls an accepted requirement 设计中 and nothing else", () => {
    expect(experienceFeedbackStatusLabel("accepted", "requirement")).toBe("设计中");
    expect(experienceFeedbackStatusLabel("accepted", "problem")).toBe("已接纳");
    expect(experienceFeedbackStatusLabel("accepted", "optimization")).toBe("已接纳");
  });

  it("falls back to the raw key for an unknown state", () => {
    expect(experienceFeedbackStatusLabel("archived")).toBe("archived");
  });
});

describe("experienceFeedbackTypeTone", () => {
  it("gives each type its own hue", () => {
    expect(experienceFeedbackTypeTone("problem")).toBe("problem");
    expect(experienceFeedbackTypeTone("optimization")).toBe("optimization");
    expect(experienceFeedbackTypeTone("requirement")).toBe("requirement");
    expect(experienceFeedbackTypeTone("mystery")).toBe("unknown");
  });

  it("maps each type to a distinct text colour", () => {
    const problem = experienceFeedbackTypeTextClass("problem");
    const optimization = experienceFeedbackTypeTextClass("optimization");
    const requirement = experienceFeedbackTypeTextClass("requirement");
    expect(new Set([problem, optimization, requirement]).size).toBe(3);
    expect(experienceFeedbackTypeTextClass("mystery")).toBe("text-muted-foreground");
  });

  it("keeps requirement apart from optimization's blue and problem's red", () => {
    const requirement = experienceFeedbackTypeTextClass("requirement");
    expect(requirement).toBe("text-warning");
    expect(requirement).not.toBe("text-brand");
    expect(requirement).not.toBe("text-info");
    expect(requirement).not.toBe("text-destructive");
  });

  it("still names types and their document forms", () => {
    expect(experienceFeedbackTypeLabel("problem")).toBe("问题");
    expect(experienceFeedbackTypeDocumentLabel("problem")).toBe("问题单");
    expect(experienceFeedbackTypeDocumentLabel("requirement")).toBe("需求单");
  });
});

describe("workflow order and terminal states", () => {
  it("orders the main line before the declined branch", () => {
    expect(EXPERIENCE_FEEDBACK_STATUS_ORDER).toEqual([
      "pending",
      "accepted",
      "in_progress",
      "awaiting_verification",
      "closed",
      "declined",
    ]);
  });

  it("treats closed and declined as terminal, everything else as live", () => {
    expect(isExperienceFeedbackTerminalStatus("closed")).toBe(true);
    expect(isExperienceFeedbackTerminalStatus("declined")).toBe(true);
    expect(isExperienceFeedbackTerminalStatus("pending")).toBe(false);
    expect(isExperienceFeedbackTerminalStatus("awaiting_verification")).toBe(false);
  });

  it("terminal rows offer admin rollback transitions", () => {
    expect(EXPERIENCE_FEEDBACK_WORKFLOW_CHOICES.closed).toContainEqual({
      to_status: "awaiting_verification",
      action: "rollback",
    });
    expect(EXPERIENCE_FEEDBACK_WORKFLOW_CHOICES.declined).toEqual([
      { to_status: "pending", action: "rollback" },
    ]);
  });
});

describe("status dots", () => {
  it("rings pending, pulses work in flight and settles terminals", () => {
    expect(experienceFeedbackStatusDotVariant("pending")).toBe("ring");
    expect(experienceFeedbackStatusDotVariant("in_progress")).toBe("pulse");
    expect(experienceFeedbackStatusDotVariant("accepted", "requirement")).toBe("pulse");
    expect(experienceFeedbackStatusDotVariant("accepted", "problem")).toBe("brand");
    expect(experienceFeedbackStatusDotVariant("closed")).toBe("success");
    expect(experienceFeedbackStatusDotVariant("declined")).toBe("solid");
  });
});

describe("decline confirm copy", () => {
  it("names the exact status change it confirms", () => {
    expect(experienceFeedbackDeclineConfirmMessage("VERT-BUG-3", "problem")).toBe(
      "VERT-BUG-3流程状态将由待处理流转到未接纳，是否继续？",
    );
  });
});

describe("verify-pass copy", () => {
  it("names the exact status change it confirms", () => {
    expect(experienceFeedbackVerifyPassConfirmMessage("VERT-BUG-3", "problem")).toBe(
      "VERT-BUG-3流程状态将由待验证流转到已闭环，是否继续？",
    );
  });
});
