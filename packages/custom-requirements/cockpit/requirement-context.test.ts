// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildRequirementContext } from "./requirement-context";

const requirement = {
  id: "REQ-0241",
  issueId: "issue-uuid-1",
  title: "跨端消息已读同步",
  todos: [
    { kind: "gate" as const, text: "G1 材料确认" },
    { kind: "question" as const, text: "支付方式？", blocking: true },
  ],
};

describe("buildRequirementContext", () => {
  it("parses open questions from the issue description and attaches the PRD", () => {
    const context = buildRequirementContext(
      requirement,
      {
        id: "issue-uuid-1",
        description: [
          "## 需求背景",
          "同步已读状态。",
          "## 开放问题",
          "- [阻塞] 支付方式？",
          "- [非阻塞] 文案语气？",
          "- [已确认] 旧问题",
        ].join("\n"),
      },
      { id: "doc-1", title: "已读同步 PRD", content: "PRD 正文" },
    );

    expect(context).toEqual({
      id: "REQ-0241",
      issueId: "issue-uuid-1",
      title: "跨端消息已读同步",
      issueContent: [
        "## 需求背景",
        "同步已读状态。",
        "## 开放问题",
        "- [阻塞] 支付方式？",
        "- [非阻塞] 文案语气？",
        "- [已确认] 旧问题",
      ].join("\n"),
      prdDocId: "doc-1",
      prdTitle: "已读同步 PRD",
      prdContent: "PRD 正文",
      openQuestions: [
        { question: "支付方式？", blocking: true },
        { question: "文案语气？", blocking: false },
      ],
    });
  });

  it("falls back to projection question todos when the issue has no description", () => {
    const context = buildRequirementContext(requirement, null, null);
    expect(context).toEqual({
      id: "REQ-0241",
      issueId: "issue-uuid-1",
      title: "跨端消息已读同步",
      issueContent: "",
      prdContent: "",
      openQuestions: [{ question: "支付方式？", blocking: true }],
    });
  });

  it("carries the issue id from the loaded issue when the projection omits it", () => {
    const context = buildRequirementContext(
      { ...requirement, issueId: undefined },
      { id: "issue-uuid-9", description: "## 开放问题\n- 导出格式？" },
      null,
    );
    expect(context.issueId).toBe("issue-uuid-9");
    expect(context.openQuestions).toEqual([{ question: "导出格式？", blocking: false }]);
  });
});
