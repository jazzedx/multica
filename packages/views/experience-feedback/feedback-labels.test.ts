// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createI18n } from "@multica/core/i18n/react";
import enIssues from "../locales/en/issues.json";
import zhIssues from "../locales/zh-Hans/issues.json";
import {
  EXPERIENCE_FEEDBACK_STATUS_ORDER,
  experienceFeedbackStatusOptions,
  experienceFeedbackDeclineConfirmMessage,
  experienceFeedbackStatusDotVariant,
  experienceFeedbackStatusLabel,
  experienceFeedbackTypeDocumentLabel,
  experienceFeedbackTypeLabel,
  experienceFeedbackTypeOptions,
  experienceFeedbackTypeTone,
  experienceFeedbackVerifyPassConfirmMessage,
  type FeedbackT,
} from "./feedback-labels";

const zh = createI18n("zh-Hans", { "zh-Hans": { issues: zhIssues } }).getFixedT("zh-Hans", "issues") as FeedbackT;
const en = createI18n("en", { en: { issues: enIssues } }).getFixedT("en", "issues") as FeedbackT;

describe("experienceFeedbackStatusLabel", () => {
  it("names every workflow state", () => {
    expect(experienceFeedbackStatusLabel(zh, "pending")).toBe("待处理");
    expect(experienceFeedbackStatusLabel(zh, "accepted")).toBe("已接纳");
    expect(experienceFeedbackStatusLabel(zh, "in_progress")).toBe("开发中");
    expect(experienceFeedbackStatusLabel(zh, "awaiting_verification")).toBe("待验证");
    expect(experienceFeedbackStatusLabel(zh, "closed")).toBe("已闭环");
    expect(experienceFeedbackStatusLabel(zh, "declined")).toBe("未接纳");
  });

  it("speaks the viewer's language", () => {
    expect(experienceFeedbackStatusLabel(en, "pending")).toBe("Pending");
    expect(experienceFeedbackStatusLabel(en, "closed")).toBe("Closed");
    expect(experienceFeedbackTypeDocumentLabel(en, "problem")).toBe("Bug report");
  });

  it("calls an accepted requirement 设计中 and nothing else", () => {
    expect(experienceFeedbackStatusLabel(zh, "accepted", "requirement")).toBe("设计中");
    expect(experienceFeedbackStatusLabel(zh, "accepted", "problem")).toBe("已接纳");
    expect(experienceFeedbackStatusLabel(zh, "accepted", "optimization")).toBe("已接纳");
  });

  it("falls back to the raw key for an unknown state", () => {
    expect(experienceFeedbackStatusLabel(zh, "archived")).toBe("archived");
  });
});

describe("experienceFeedbackTypeTone", () => {
  it("gives each type its own hue", () => {
    expect(experienceFeedbackTypeTone("problem")).toBe("problem");
    expect(experienceFeedbackTypeTone("optimization")).toBe("optimization");
    expect(experienceFeedbackTypeTone("requirement")).toBe("requirement");
    expect(experienceFeedbackTypeTone("mystery")).toBe("unknown");
  });

  it("still names types and their document forms", () => {
    expect(experienceFeedbackTypeLabel(zh, "problem")).toBe("问题");
    expect(experienceFeedbackTypeDocumentLabel(zh, "problem")).toBe("问题单");
    expect(experienceFeedbackTypeDocumentLabel(zh, "requirement")).toBe("需求单");
    expect(experienceFeedbackTypeLabel(zh, "mystery")).toBe("mystery");
  });
});

describe("workflow order", () => {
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
});

describe("filter options", () => {
  it("label statuses and types like the rows they select", () => {
    expect(experienceFeedbackStatusOptions(zh)).toEqual(
      EXPERIENCE_FEEDBACK_STATUS_ORDER.map((value) => ({
        value,
        label: experienceFeedbackStatusLabel(zh, value),
      })),
    );
    expect(experienceFeedbackTypeOptions(zh)).toEqual([
      { value: "problem", label: "问题单" },
      { value: "optimization", label: "优化单" },
      { value: "requirement", label: "需求单" },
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
    expect(experienceFeedbackDeclineConfirmMessage(zh, "VERT-BUG-3", "problem")).toBe(
      "VERT-BUG-3流程状态将由待处理流转到未接纳，是否继续？",
    );
    expect(experienceFeedbackDeclineConfirmMessage(en, "VERT-BUG-3", "problem")).toBe(
      "VERT-BUG-3 will move from Pending to Declined. Continue?",
    );
  });
});

describe("verify-pass copy", () => {
  it("names the exact status change it confirms", () => {
    expect(experienceFeedbackVerifyPassConfirmMessage(zh, "VERT-BUG-3", "problem")).toBe(
      "VERT-BUG-3流程状态将由待验证流转到已闭环，是否继续？",
    );
  });
});
