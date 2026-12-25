// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Issue, Label } from "@multica/core/types";
import {
  parseOpenQuestions,
  requirementFromIssue,
  requirementGroupOf,
  requirementPriorityOf,
  specStatusOf,
} from "./model";

function issue(overrides: Partial<Issue>): Issue {
  return {
    id: "issue-1",
    workspace_id: "ws-1",
    number: 41,
    identifier: "REQ-41",
    title: "跨端消息已读同步",
    description: null,
    status: "backlog",
    priority: "urgent",
    assignee_type: null,
    assignee_id: null,
    creator_type: "member",
    creator_id: "member-1",
    parent_issue_id: null,
    project_id: null,
    position: 0,
    stage: null,
    start_date: null,
    due_date: null,
    metadata: {},
    properties: {},
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

describe("delivery control model", () => {
  it("maps issue statuses to delivery groups", () => {
    expect(requirementGroupOf(issue({ status: "backlog" }))).toBe("human");
    expect(requirementGroupOf(issue({ status: "todo" }))).toBe("human");
    expect(requirementGroupOf(issue({ status: "in_review" }))).toBe("human");
    expect(
      requirementGroupOf(issue({ status: "gate_1", status_category: "started", status_name: "材料确认" })),
    ).toBe("human");
    expect(
      requirementGroupOf(issue({ status: "station_1", status_category: "started", status_name: "需求调研" })),
    ).toBe("ai");
    expect(requirementGroupOf(issue({ status: "in_progress" }))).toBe("ai");
    expect(requirementGroupOf(issue({ status: "released", status_category: "done", status_name: "已发布" }))).toBe(
      "milestone",
    );
    expect(requirementGroupOf(issue({ status: "blocked" }))).toBe("abnormal");
    expect(
      requirementGroupOf(issue({ status: "gate_1", status_category: "started", status_name: "暂停处理中" })),
    ).toBe("abnormal");
    expect(requirementGroupOf(issue({ status: "cancelled" }))).toBe("terminal");
    expect(
      requirementGroupOf(issue({ status: "archived", status_category: "closed", status_name: "已终止" })),
    ).toBe("terminal");
  });

  it("maps issue priorities and builds a requirement row", () => {
    expect(requirementPriorityOf("urgent")).toBe("必达");
    expect(requirementPriorityOf("medium")).toBe("期望");
    expect(requirementPriorityOf("low")).toBe("可选");
    expect(requirementPriorityOf("none")).toBe("未设置");

    expect(
      requirementFromIssue(
        issue({
          identifier: "REQ-0241",
          title: "跨端消息已读同步",
          status: "station_1",
          status_category: "started",
          status_name: "需求调研",
          priority: "medium",
        }),
      ),
    ).toEqual({
      id: "REQ-0241",
      issueId: "issue-1",
      title: "跨端消息已读同步",
      description: null,
      properties: {},
      group: "ai",
      statusKey: "station_1",
      status: "需求调研",
      priority: "期望",
      specStatus: "missing",
      openQuestions: 0,
      slices: { done: 0, total: 0 },
      todos: [],
      createdAt: "2026-12-15T00:00:00Z",
      updatedAt: "2026-12-15T00:00:00Z",
      sourceName: null,
    });
  });

  it("copies the issue parent link into the requirement projection", () => {
    const child = requirementFromIssue(
      issue({
        identifier: "REQ-0242",
        parent_issue_id: "issue-1",
      }),
    );
    expect(child.parentIssueId).toBe("issue-1");
    const standalone = requirementFromIssue(issue({ identifier: "REQ-0243" }));
    expect(standalone.parentIssueId).toBeUndefined();
  });

  it("parses unresolved open questions from the Epic body and skips resolved ones", () => {
    const description = [
      "## Problem Statement",
      "跨端已读同步。",
      "",
      "## 开放问题（交给需求澄清）",
      "- [阻塞] 支付方式？（建议拍板角色：产品）",
      "- [非阻塞] 文案语气？",
      "- [x] 已勾选的问题",
      "- [已解决] 已确认的边界",
      "1. 普通编号问题",
      "",
      "## 材料缺口",
      "- 缺少访谈纪要",
    ].join("\n");

    expect(parseOpenQuestions(description)).toEqual([
      { text: "支付方式？（建议拍板角色：产品）", blocking: true },
      { text: "文案语气？", blocking: false },
      { text: "普通编号问题", blocking: false },
    ]);
    expect(parseOpenQuestions(null)).toEqual([]);
  });

  it("derives spec status from triage labels, blocking questions and the body", () => {
    const labels = (...names: string[]) =>
      names.map((name, index) => ({ id: `l-${index}`, name }) as Label);
    expect(
      specStatusOf(issue({ description: "草稿内容", labels: labels("需求") })),
    ).toBe("draft");
    expect(
      specStatusOf(issue({ description: null, labels: labels("需求") })),
    ).toBe("missing");
    expect(
      specStatusOf(
        issue({ description: "## Solution\n内容", labels: labels("需求", "ready-for-agent") }),
      ),
    ).toBe("finalized");
    expect(
      specStatusOf(
        issue({ description: "## Solution\n内容", labels: labels("需求", "ready-for-human") }),
      ),
    ).toBe("finalized");
    expect(
      specStatusOf(issue({ description: "内容", labels: labels("需求", "needs-info") })),
    ).toBe("clarifying");
    expect(
      specStatusOf(
        issue({
          description: "## 开放问题\n- [阻塞] 范围？",
          labels: labels("需求", "ready-for-agent"),
        }),
      ),
    ).toBe("clarifying");
  });

  it("projects slices, questions, clarification and collab gate todos onto an Epic row", () => {
    const requirement = requirementFromIssue(
      issue({
        identifier: "REQ-0241",
        description: "## 开放问题\n- [阻塞] 支付方式？\n- [非阻塞] 文案语气？",
        status: "gate_1",
        status_category: "started",
        status_name: "材料确认",
        labels: [
          { id: "l-1", name: "需求" } as Label,
          { id: "l-2", name: "needs-info" } as Label,
        ],
      }),
      {
        slices: { done: 1, total: 3 },
        statusNames: { gate_1: "材料确认" },
        gateKeys: new Set(["gate_1"]),
      },
    );

    expect(requirement).toMatchObject({
      specStatus: "clarifying",
      openQuestions: 2,
      slices: { done: 1, total: 3 },
      todos: [
        { kind: "gate", text: "材料确认" },
        { kind: "clarification", text: "等待补充信息" },
        { kind: "question", text: "支付方式？", blocking: true },
        { kind: "question", text: "文案语气？", blocking: false },
      ],
    });
  });
});
