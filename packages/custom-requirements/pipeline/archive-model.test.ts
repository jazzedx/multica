// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Issue } from "@multica/core/types";
import { buildArchiveDoc } from "./archive-model";

function issue(over: Partial<Issue> & Pick<Issue, "id" | "identifier" | "title">): Issue {
  return {
    parent_issue_id: null,
    status: "todo",
    description: null,
    ...over,
  } as Issue;
}

const FOLDER = { parentTitle: "需求池", title: "知识沉淀" };

describe("buildArchiveDoc", () => {
  it("summarizes a complete run into the archive document and its folder", () => {
    const root = issue({ id: "root-1", identifier: "MUL-100", title: "导出报表" });
    const features = [
      issue({ id: "f-1", identifier: "MUL-101", title: "报表配置", parent_issue_id: root.id }),
      issue({ id: "f-2", identifier: "MUL-102", title: "导出能力", parent_issue_id: root.id }),
    ];
    const requirements = [
      issue({ id: "r-1", identifier: "MUL-111", title: "选择字段", parent_issue_id: "f-1" }),
      issue({ id: "r-2", identifier: "MUL-112", title: "定时导出", parent_issue_id: "f-2" }),
    ];
    const tasks = [
      issue({
        id: "t-1",
        identifier: "MUL-201",
        title: "字段选择器",
        parent_issue_id: "r-1",
        status: "done",
      }),
      issue({
        id: "t-2",
        identifier: "MUL-202",
        title: "调度器",
        parent_issue_id: "r-2",
        status: "todo",
      }),
    ];

    const result = buildArchiveDoc(
      {
        tree: { root, features, requirements, tasks },
        artifacts: [
          { step: "station_1", title: "调研报告", docId: "doc-1" },
          { step: "station_3", title: "导出报表 PRD", docId: "doc-2", kind: "prd" },
          { step: "station_9", title: "发布复盘纪要" },
        ],
        approvedGates: ["gate_1", "gate_3", "archive_confirm"],
        prdContent: [
          "## 验收标准",
          "",
          "- [x] 支持选择字段 [MUL-111](mention://issue/MUL-111)",
          "- [ ] 支持定时导出 [MUL-112](mention://issue/MUL-112)",
        ].join("\n"),
      },
      FOLDER,
    );

    expect(result.folder).toEqual({ parentTitle: "需求池", title: "知识沉淀" });
    expect(result.title).toBe("导出报表 知识沉淀归档");
    expect(result.content).toBe(
      [
        "# 导出报表 知识沉淀归档",
        "",
        "- 需求项：[MUL-100](mention://issue/MUL-100)",
        "",
        "## 一、阶段产物",
        "",
        "| 阶段 | 产物 |",
        "| --- | --- |",
        "| 需求调研 | [调研报告](mention://doc/doc-1) |",
        "| PRD 定稿 | [导出报表 PRD](mention://doc/doc-2) |",
        "| 发布复盘 | 发布复盘纪要 |",
        "",
        "## 二、门禁签字记录",
        "",
        "| 门禁 | 签字 |",
        "| --- | --- |",
        "| G1 材料确认 | 已签 |",
        "| G2 范围确认 | 未签 |",
        "| G3 PRD 确认 | 已签 |",
        "| G4 设计确认 | 未签 |",
        "| G5 契约确认 | 未签 |",
        "| G6 粒度确认 | 未签 |",
        "| G7 提测确认 | 未签 |",
        "| G8 验收确认 | 未签 |",
        "| G9 发布确认 | 未签 |",
        "| 归档确认 | 已签 |",
        "",
        "## 三、需求覆盖情况",
        "",
        "- 一级特性：2 个",
        "- 二级需求：2 个",
        "- 实现任务：2 个，已完成 1 个",
        "- 验收标准：共 2 条，已覆盖 2 条，未覆盖 0 条",
        "- 需求树结构：完整",
        "",
        "未覆盖的验收标准：无",
        "",
      ].join("\n"),
    );
  });

  it("renders every gate as unsigned and an empty tree when there is no data", () => {
    const root = issue({ id: "root-1", identifier: "MUL-100", title: "导出报表" });

    const result = buildArchiveDoc(
      {
        tree: { root, features: [], requirements: [], tasks: [] },
        artifacts: [],
        approvedGates: [],
        prdContent: null,
      },
      FOLDER,
    );

    expect(result.content).toBe(
      [
        "# 导出报表 知识沉淀归档",
        "",
        "- 需求项：[MUL-100](mention://issue/MUL-100)",
        "",
        "## 一、阶段产物",
        "",
        "暂无阶段产物。",
        "",
        "## 二、门禁签字记录",
        "",
        "| 门禁 | 签字 |",
        "| --- | --- |",
        "| G1 材料确认 | 未签 |",
        "| G2 范围确认 | 未签 |",
        "| G3 PRD 确认 | 未签 |",
        "| G4 设计确认 | 未签 |",
        "| G5 契约确认 | 未签 |",
        "| G6 粒度确认 | 未签 |",
        "| G7 提测确认 | 未签 |",
        "| G8 验收确认 | 未签 |",
        "| G9 发布确认 | 未签 |",
        "| 归档确认 | 未签 |",
        "",
        "## 三、需求覆盖情况",
        "",
        "- 一级特性：0 个",
        "- 二级需求：0 个",
        "- 实现任务：0 个，已完成 0 个",
        "- 验收标准：共 0 条，已覆盖 0 条，未覆盖 0 条",
        "- 需求树结构：存在问题",
        "  - 特性清单为空：请先创建一级特性子 Issue",
        "",
        "未覆盖的验收标准：无",
        "",
      ].join("\n"),
    );
  });

  it("leaves gates that were never signed as unsigned", () => {
    const root = issue({ id: "root-1", identifier: "MUL-100", title: "导出报表" });

    const result = buildArchiveDoc(
      {
        tree: { root, features: [], requirements: [], tasks: [] },
        artifacts: [],
        approvedGates: ["gate_1"],
        prdContent: null,
      },
      FOLDER,
    );

    expect(result.content).toContain("| G1 材料确认 | 已签 |");
    expect(result.content).toContain("| G2 范围确认 | 未签 |");
    expect(result.content).toContain("| 归档确认 | 未签 |");
    expect(result.content.split("未签").length - 1).toBe(9);
  });

  it("reports an incomplete requirement tree and uncovered acceptance criteria", () => {
    const root = issue({ id: "root-1", identifier: "MUL-100", title: "导出报表" });
    const features = [issue({ id: "f-1", identifier: "MUL-101", title: "报表配置", parent_issue_id: root.id })];
    // A second-level requirement parented to the root instead of a feature.
    const requirements = [
      issue({ id: "r-1", identifier: "MUL-111", title: "选择字段", parent_issue_id: root.id }),
    ];
    const tasks = [issue({ id: "t-1", identifier: "MUL-201", title: "字段选择器", parent_issue_id: "r-1" })];

    const result = buildArchiveDoc(
      {
        tree: { root, features, requirements, tasks },
        artifacts: [],
        approvedGates: [],
        prdContent: ["## 验收标准", "", "- [ ] 支持审计日志 [MUL-999](mention://issue/MUL-999)"].join("\n"),
      },
      FOLDER,
    );

    expect(result.content).toContain("- 一级特性：1 个");
    expect(result.content).toContain("- 二级需求：1 个");
    expect(result.content).toContain("- 实现任务：1 个，已完成 0 个");
    expect(result.content).toContain("- 验收标准：共 1 条，已覆盖 0 条，未覆盖 1 条");
    expect(result.content).toContain("- 需求树结构：存在问题");
    expect(result.content).toContain("  - MUL-111 未挂在一级特性下");
    expect(result.content).toContain("  - MUL-101 还没有二级需求");
    expect(result.content).toContain("未覆盖的验收标准：");
    expect(result.content).toContain("- 支持审计日志");
  });
});
