// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  DOCS_CATEGORY_ENTRIES,
  buildDocsCategoryCounts,
  classifyDocsIntent,
  continueSummary,
  routeForIntent,
} from "./shell-model";
import type { DocsCatalogSummary, StageCategoryCount } from "./model";

const SUMMARY: DocsCatalogSummary = {
  stageDocs: 6,
  knowledgeEntries: 3,
  openQuestions: 2,
  pendingOpenQuestions: 1,
};

const STAGE_COUNTS: readonly StageCategoryCount[] = [
  { category: "PRD", count: 2 },
  { category: "UED", count: 1 },
  { category: "4A 架构", count: 1 },
  { category: "契约与决策", count: 3 },
  { category: "阶段交流材料", count: 0 },
  { category: "业务沟通材料", count: 0 },
  { category: "交付与培训", count: 0 },
  { category: "其他", count: 0 },
];

describe("docs shell category sidebar model", () => {
  it("exposes the seven v2 categories in order", () => {
    expect(DOCS_CATEGORY_ENTRIES.map((entry) => entry.label)).toEqual([
      "全部产物",
      "待我拍板",
      "PRD",
      "UED",
      "接口契约",
      "阶段文档",
      "业务知识",
    ]);
  });

  it("derives every category count from real catalog and queue data", () => {
    const counts = buildDocsCategoryCounts({
      summary: SUMMARY,
      categoryCounts: STAGE_COUNTS,
      gateTodoCount: 2,
      pendingKnowledgeCount: 1,
      unresolvedQuestionCount: 2,
    });
    expect(counts).toEqual({
      all: 9,
      pending: 5,
      prd: 2,
      ued: 1,
      contract: 3,
      "stage-docs": 6,
      knowledge: 3,
    });
  });

  it("returns zero counts when no catalog or queue data is loaded", () => {
    const counts = buildDocsCategoryCounts({
      summary: { stageDocs: 0, knowledgeEntries: 0, openQuestions: 0, pendingOpenQuestions: 0 },
      categoryCounts: [],
      gateTodoCount: 0,
      pendingKnowledgeCount: 0,
      unresolvedQuestionCount: 0,
    });
    expect(Object.values(counts)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("docs shell intent routing skeleton", () => {
  it.each([
    ["把客户反馈整理成 PRD，并补全 UED 状态", "requirement"],
    ["生成接口契约", "requirement"],
    ["给 REQ-0241 做 G3 门禁检查", "requirement"],
    ["起草发布说明", "workshop"],
    ["生成一份周报", "workshop"],
    ["整理非需求材料为会议纪要", "workshop"],
    ["查找业务知识里的导出限流规则", "library"],
    ["打开文档库看看阶段文档", "library"],
    ["新建阶段文档", "library"],
  ] as const)("routes %s to %s", (input, expected) => {
    expect(classifyDocsIntent(input)).toBe(expected);
  });

  it("provides a next-step card per route", () => {
    expect(routeForIntent("requirement")).toMatchObject({
      intent: "requirement",
      stageId: "docs.spec",
      nextStepAction: "进入规格流程",
    });
    expect(routeForIntent("workshop")).toMatchObject({
      intent: "workshop",
      stageId: "docs.workshop",
      nextStepAction: "进入文档工坊",
    });
    expect(routeForIntent("library")).toMatchObject({
      intent: "library",
      stageId: "docs.spec",
      nextStepAction: "打开文档库",
    });
  });
});

describe("docs shell continue-last model", () => {
  it("summarizes a previous requirement conversation with its real artifact row", () => {
    expect(
      continueSummary(
        { kind: "studio", requirementId: "REQ-0241" },
        {
          requirementTitle: "跨端消息已读同步",
          artifacts: [
            {
              title: "REQ-0241 PRD",
              meta: "PRD · revision 2",
              category: "PRD",
            },
          ],
        },
      ),
    ).toEqual({
      title: "REQ-0241 跨端消息已读同步",
      subtitle: "继续标准需求对话",
      artifact: {
        title: "REQ-0241 PRD",
        meta: "PRD · revision 2",
        category: "PRD",
      },
    });
  });

  it("omits the artifact row when there is no real artifact yet", () => {
    expect(
      continueSummary(
        { kind: "workshop" },
        { requirementTitle: null, artifacts: [] },
      ),
    ).toEqual({
      title: "文档工坊",
      subtitle: "继续非需求文档起草",
      artifact: null,
    });
  });
});
