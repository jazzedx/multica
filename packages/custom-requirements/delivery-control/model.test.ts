// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Issue } from "@multica/core/types";
import {
  OVERVIEW_STEPS,
  buildDeliveryPhases,
  countRequirements,
  getGroupedRequirements,
  pickDefaultMikaRuntime,
  requirementFromIssue,
  requirementGroupOf,
  requirementPriorityOf,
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

const REQUIREMENTS: readonly Requirement[] = [
  { id: "REQ-1", title: "待基线确认", group: "human", status: "待基线确认", priority: "必达" },
  { id: "REQ-2", title: "验收待定", group: "human", status: "验收待定", priority: "期望" },
  { id: "REQ-3", title: "研发中", group: "ai", status: "研发中", priority: "期望" },
  { id: "REQ-4", title: "已发布", group: "milestone", status: "已发布", priority: "必达" },
  { id: "REQ-5", title: "暂停", group: "abnormal", status: "暂停", priority: "必达" },
  { id: "REQ-6", title: "已终止", group: "terminal", status: "已终止", priority: "可选" },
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
      title: "跨端消息已读同步",
      group: "ai",
      status: "需求调研",
      priority: "期望",
    });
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
