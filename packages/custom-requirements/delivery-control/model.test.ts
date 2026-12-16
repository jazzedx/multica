// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Issue, Label } from "@multica/core/types";
import {
  OVERVIEW_STEPS,
  buildDeliveryPhases,
  countRequirements,
  getGroupedRequirements,
  getRequirementTodos,
  parseOpenQuestions,
  pickDefaultMikaRuntime,
  requirementFromIssue,
  requirementGroupOf,
  requirementPriorityOf,
  specStatusOf,
  tabFromParam,
  type Requirement,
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

const PROJECTION: Pick<Requirement, "specStatus" | "openQuestions" | "slices" | "todos"> = {
  specStatus: "draft",
  openQuestions: 0,
  slices: { done: 0, total: 0 },
  todos: [],
};

const REQUIREMENTS: readonly Requirement[] = [
  { ...PROJECTION, id: "REQ-1", title: "待基线确认", group: "human", status: "待基线确认", priority: "必达" },
  { ...PROJECTION, id: "REQ-2", title: "验收待定", group: "human", status: "验收待定", priority: "期望" },
  { ...PROJECTION, id: "REQ-3", title: "研发中", group: "ai", status: "研发中", priority: "期望" },
  { ...PROJECTION, id: "REQ-4", title: "已发布", group: "milestone", status: "已发布", priority: "必达" },
  { ...PROJECTION, id: "REQ-5", title: "暂停", group: "abnormal", status: "暂停", priority: "必达" },
  { ...PROJECTION, id: "REQ-6", title: "已终止", group: "terminal", status: "已终止", priority: "可选" },
];

describe("delivery control model", () => {
  it("groups requirements in the mockup's fixed order", () => {
    const grouped = getGroupedRequirements(REQUIREMENTS);
    expect(grouped.map((entry) => entry.group.id)).toEqual([
      "human",
      "ai",
      "milestone",
      "abnormal",
      "terminal",
    ]);
    expect(grouped.reduce((total, entry) => total + entry.rows.length, 0)).toBe(6);
  });

  it("skips empty groups", () => {
    expect(getGroupedRequirements([], undefined)).toEqual([]);
  });

  it("counts requirements per group", () => {
    expect(countRequirements("human", REQUIREMENTS)).toBe(2);
    expect(countRequirements("terminal", REQUIREMENTS)).toBe(1);
  });

  it("maps issue statuses to delivery groups", () => {
    expect(requirementGroupOf(issue({ status: "backlog" }))).toBe("human");
    expect(requirementGroupOf(issue({ status: "todo" }))).toBe("human");
    expect(requirementGroupOf(issue({ status: "in_review" }))).toBe("human");
    expect(
      requirementGroupOf(issue({ status: "gate_1", status_category: "started", status_name: "G1 材料确认" })),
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
      group: "ai",
      statusKey: "station_1",
      status: "需求调研",
      priority: "期望",
      specStatus: "missing",
      openQuestions: 0,
      slices: { done: 0, total: 0 },
      todos: [],
    });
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
        status_name: "G1 材料确认",
        labels: [
          { id: "l-1", name: "需求" } as Label,
          { id: "l-2", name: "needs-info" } as Label,
        ],
      }),
      {
        slices: { done: 1, total: 3 },
        statusNames: { gate_1: "G1 材料确认" },
        gateKeys: new Set(["gate_1"]),
      },
    );

    expect(requirement).toMatchObject({
      specStatus: "clarifying",
      openQuestions: 2,
      slices: { done: 1, total: 3 },
      todos: [
        { kind: "gate", text: "G1 材料确认" },
        { kind: "clarification", text: "等待补充信息" },
        { kind: "question", text: "支付方式？", blocking: true },
        { kind: "question", text: "文案语气？", blocking: false },
      ],
    });

    const todos = getRequirementTodos([
      REQUIREMENTS[0]!,
      requirement,
    ]);
    expect(todos.map((entry) => `${entry.requirement.id}:${entry.todo.kind}`)).toEqual([
      "REQ-0241:gate",
      "REQ-0241:clarification",
      "REQ-0241:question",
      "REQ-0241:question",
    ]);
  });

  it("builds the phase track from loaded requirements", () => {
    const phases = buildDeliveryPhases(REQUIREMENTS);
    expect(phases.map((phase) => phase.id)).toEqual([
      "discovery",
      "development",
      "release",
      "archive",
    ]);
    expect(phases.map((phase) => phase.count)).toEqual(["2", "1", "1", "2"]);
    expect(phases.filter((phase) => phase.active).map((phase) => phase.id)).toEqual(["discovery"]);
    expect(buildDeliveryPhases([]).map((phase) => phase.count)).toEqual(["—", "—", "—", "—"]);
  });

  it("prefers an online non-cloud runtime for Mika", () => {
    expect(pickDefaultMikaRuntime([])).toBeNull();
    expect(
      pickDefaultMikaRuntime([
        { id: "cloud", status: "online", provider: "qoder_cloud" },
        { id: "offline", status: "offline", provider: "claude" },
      ]),
    ).toBe("offline");
    expect(
      pickDefaultMikaRuntime([
        { id: "offline", status: "offline", provider: "claude" },
        { id: "online", status: "online", provider: "codex" },
      ]),
    ).toBe("online");
  });

  it("exposes the overview steps", () => {
    expect(OVERVIEW_STEPS.map((step) => step.name)).toEqual(["调研", "分析", "需求基线"]);
  });

  it("resolves only the known requirements tab", () => {
    expect(tabFromParam("requirements")).toBe("requirements");
    expect(tabFromParam("other")).toBe("overview");
    expect(tabFromParam(null)).toBe("overview");
  });
});
