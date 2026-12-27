// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  buildScenarioDocumentArtifact,
  firstUserMessage,
  lastUserMessage,
  latestScenarioReplyState,
  resolveScenarioDocumentReply,
  scenarioArtifactKind,
  scenarioArtifactTitle,
  scenarioArtifactTopic,
  scenarioRetryContent,
  visibleScenarioMessages,
  type ScenarioTranscriptMessage,
} from "./scenario-artifact-model";
import { DOCS_SCENARIO_IDS } from "./scenario-model";

function message(
  id: string,
  role: ScenarioTranscriptMessage["role"],
  content: string,
  extra: Partial<ScenarioTranscriptMessage> = {},
): ScenarioTranscriptMessage {
  return { id, role, content, ...extra };
}

describe("scenario artifact model", () => {
  it("maps scenarios to artifact kinds", () => {
    expect(DOCS_SCENARIO_IDS.map((id) => [id, scenarioArtifactKind(id)])).toEqual([
      ["prd", "requirement-prd"],
      ["spec", "session-document"],
      ["research", "session-document"],
      ["meeting", "session-document"],
      ["split", "requirement-split"],
    ]);
  });

  it("slices the transcript after the session binding anchor and degrades when missing", () => {
    const messages = [
      message("m1", "user", "第一问"),
      message("m2", "assistant", "第一答"),
      message("m3", "user", "第二问"),
      message("m4", "assistant", "第二答"),
    ];
    expect(visibleScenarioMessages(messages, null)).toEqual(messages);
    expect(visibleScenarioMessages(messages, undefined)).toEqual(messages);
    expect(visibleScenarioMessages(messages, "m2").map((item) => item.id)).toEqual(["m3", "m4"]);
    expect(visibleScenarioMessages(messages, "m4")).toEqual([]);
    expect(visibleScenarioMessages(messages, "paged-out").map((item) => item.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
  });

  it("finds the latest usable assistant reply, skipping placeholder message kinds and blanks", () => {
    expect(latestScenarioReplyState([])).toEqual({ kind: "empty" });
    expect(
      latestScenarioReplyState([
        message("u1", "user", "问题"),
        message("a1", "assistant", "旧的可用回复"),
        message("a2", "assistant", "无回复", { message_kind: "no_response" }),
        message("a3", "assistant", "   "),
        message("a4", "assistant", "开场", { message_kind: "onboarding_opening" }),
      ]),
    ).toEqual({ kind: "ready", content: "旧的可用回复", messageId: "a1" });
    expect(
      latestScenarioReplyState([
        message("a1", "assistant", "旧的可用回复"),
        message("a2", "assistant", "新的可用回复", { message_kind: "message" }),
        message("a3", "user", "继续"),
      ]),
    ).toEqual({ kind: "ready", content: "新的可用回复", messageId: "a2" });
    for (const kind of ["no_response", "onboarding_kickoff", "onboarding_opening", "wakeup"]) {
      expect(
        latestScenarioReplyState([message("a1", "assistant", "内容", { message_kind: kind })]),
      ).toEqual({ kind: "empty" });
    }
  });

  it("reports a failed assistant reply with its reason", () => {
    expect(
      latestScenarioReplyState([
        message("a1", "assistant", "上一次成功回复"),
        message("a2", "assistant", "错误内容", { failure_reason: "timeout" }),
      ]),
    ).toEqual({ kind: "failed", reason: "timeout", messageId: "a2" });
  });

  it("extracts the first and last user messages", () => {
    const messages = [
      message("u1", "user", " 第一条 "),
      message("a1", "assistant", "答复"),
      message("u2", "user", "第二条\n多行"),
      message("u3", "user", "   "),
    ];
    expect(firstUserMessage(messages)).toBe("第一条");
    expect(lastUserMessage(messages)).toBe("第二条\n多行");
    expect(firstUserMessage([message("a1", "assistant", "答复")])).toBeNull();
    expect(lastUserMessage([])).toBeNull();
  });

  it("derives the topic from the session title, else the first user message truncated to 40 chars", () => {
    expect(
      scenarioArtifactTopic({
        sessionTitle: " 接口评审 ",
        messages: [message("u1", "user", "首条")],
      }),
    ).toBe("接口评审");
    expect(
      scenarioArtifactTopic({
        sessionTitle: "  ",
        messages: [message("u1", "user", "首条消息"), message("u2", "user", "第二条")],
      }),
    ).toBe("首条消息");
    const long = "需".repeat(50);
    expect(scenarioArtifactTopic({ messages: [message("u1", "user", long)] })).toBe(
      `${"需".repeat(40)}…`,
    );
    expect(scenarioArtifactTopic({ messages: [message("a1", "assistant", "答复")] })).toBeNull();
  });

  it("builds scenario-specific titles with the Epic title or session topic fallback", () => {
    expect(scenarioArtifactTitle({ scenarioId: "prd", requirementTitle: "订单导出" })).toBe(
      "PRD 文档 · 订单导出",
    );
    expect(scenarioArtifactTitle({ scenarioId: "prd", requirementTitle: "  " })).toBe("PRD 文档");
    expect(scenarioArtifactTitle({ scenarioId: "split", requirementTitle: "订单导出" })).toBe(
      "需求拆分建议 · 订单导出",
    );
    expect(scenarioArtifactTitle({ scenarioId: "split", requirementTitle: null })).toBe(
      "需求拆分建议",
    );
    expect(
      scenarioArtifactTitle({
        scenarioId: "research",
        sessionTitle: "客户反馈调研",
        messages: [],
      }),
    ).toBe("调研纪要 · 客户反馈调研");
    expect(
      scenarioArtifactTitle({
        scenarioId: "meeting",
        sessionTitle: null,
        messages: [message("u1", "user", "整理评审会")],
      }),
    ).toBe("会议纪要 · 整理评审会");
    expect(
      scenarioArtifactTitle({ scenarioId: "spec", sessionTitle: null, messages: [] }),
    ).toBe("规格与契约");
  });

  it("resolves the session document reply with transcript first and matching latestReply fallback", () => {
    const base = {
      scenarioId: "research" as const,
      activeSessionId: "s1",
      messages: [] as readonly ScenarioTranscriptMessage[],
    };
    expect(latestScenarioReplyState(base.messages)).toEqual({ kind: "empty" });
    expect(
      resolveScenarioDocumentReply({
        ...base,
        latestReply: { scenarioId: "research", sessionId: "s1", text: " 纪要正文 " },
      }),
    ).toEqual({ kind: "ready", content: "纪要正文", messageId: null });
    expect(
      resolveScenarioDocumentReply({
        ...base,
        latestReply: { scenarioId: "meeting", sessionId: "s1", text: "纪要正文" },
      }),
    ).toEqual({ kind: "empty" });
    expect(
      resolveScenarioDocumentReply({
        ...base,
        latestReply: { scenarioId: "research", sessionId: "s2", text: "纪要正文" },
      }),
    ).toEqual({ kind: "empty" });
    expect(
      resolveScenarioDocumentReply({
        ...base,
        activeSessionId: null,
        latestReply: { scenarioId: "research", sessionId: "s1", text: "纪要正文" },
      }),
    ).toEqual({ kind: "empty" });
    expect(
      resolveScenarioDocumentReply({
        ...base,
        latestReply: { scenarioId: "research", sessionId: "s1", text: "   " },
      }),
    ).toEqual({ kind: "empty" });

    // Transcript wins over the fallback reply.
    expect(
      resolveScenarioDocumentReply({
        ...base,
        messages: [message("a1", "assistant", "转录回复")],
        latestReply: { scenarioId: "research", sessionId: "s1", text: "兜底回复" },
      }),
    ).toEqual({ kind: "ready", content: "转录回复", messageId: "a1" });
  });

  it("builds the document artifact with title, topic and reply", () => {
    const artifact = buildScenarioDocumentArtifact({
      scenarioId: "meeting",
      messages: [message("u1", "user", "整理评审会"), message("a1", "assistant", "会议纪要正文")],
      sessionTitle: null,
      latestReply: null,
      activeSessionId: "s1",
    });
    expect(artifact).toEqual({
      scenarioId: "meeting",
      artifactName: "会议纪要",
      topic: "整理评审会",
      title: "会议纪要 · 整理评审会",
      reply: { kind: "ready", content: "会议纪要正文", messageId: "a1" },
    });
  });

  it("prefers the latest same-scenario same-session attempt, then the last user message", () => {
    const messages = [
      message("u1", "user", "早先的问题"),
      message("a1", "assistant", "回答"),
      message("u2", "user", "最近的问题"),
    ];
    expect(
      scenarioRetryContent({
        scenarioId: "research",
        activeSessionId: "s1",
        lastAttempt: { scenarioId: "research", content: " 失败的重试内容 ", sessionId: "s1" },
        messages,
      }),
    ).toBe("失败的重试内容");
    expect(
      scenarioRetryContent({
        scenarioId: "research",
        activeSessionId: "s1",
        lastAttempt: { scenarioId: "meeting", content: "别的场景", sessionId: "s1" },
        messages,
      }),
    ).toBe("最近的问题");
    expect(
      scenarioRetryContent({
        scenarioId: "research",
        activeSessionId: "s2",
        lastAttempt: { scenarioId: "research", content: "别的会话", sessionId: "s1" },
        messages,
      }),
    ).toBe("最近的问题");
    expect(
      scenarioRetryContent({
        scenarioId: "research",
        activeSessionId: null,
        lastAttempt: { scenarioId: "research", content: "建会话前失败", sessionId: null },
        messages,
      }),
    ).toBe("建会话前失败");
    expect(
      scenarioRetryContent({
        scenarioId: "spec",
        activeSessionId: null,
        lastAttempt: null,
        messages: [message("a1", "assistant", "只有助手回复")],
      }),
    ).toBeNull();
  });
});
