import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import { parseWorkshopDocMeta } from "./workshop-model";
import { gateQueue, pendingKnowledgeQueue, unresolvedQuestionQueue, workshopQueue } from "./queue-model";
import type { DocsCatalog, DocsStageDoc } from "./model";

function requirement(overrides: Partial<WorkbenchRequirement> & { id: string }): WorkbenchRequirement {
  return {
    title: "需求",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "必达",
    specStatus: "draft",
    approvedGates: [],
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: `issue-${overrides.id}`,
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: "",
    ...overrides,
  };
}

const catalog: DocsCatalog = {
  projectId: "p1",
  projectName: "项目一",
  rootFolderTitle: "项目知识库",
  exists: true,
  tree: {
    rootFolder: { id: "root", title: "项目知识库", parentId: null, exists: true },
    projectFolder: { id: "project", title: "项目一", parentId: "root", exists: true },
    folders: {
      materials: { id: "materials", title: "01 原始素材", parentId: "project", exists: true },
      knowledge: { id: "knowledge", title: "02 业务知识", parentId: "project", exists: true },
      stages: { id: "stages", title: "03 阶段文档", parentId: "project", exists: true },
      archive: { id: "archive", title: "04 复盘归档", parentId: "project", exists: true },
    },
    indexDoc: null,
  },
  materials: [],
  knowledge: [
    {
      key: "biz",
      title: "业务流程",
      prefix: "BIZ",
      documents: [],
      entries: [
        {
          id: "BIZ-001",
          title: "门店补货流程",
          content: "内容",
          condition: "",
          action: "",
          exception: "",
          flowSteps: "",
          flowException: "",
          constraintCategory: "",
          constraintImpact: "",
          source: "素材：M-001",
          relatedRequirements: ["REQ-1"],
          status: "待确认",
          sourceDocIds: [],
          sourceMaterialIds: [],
          line: 1,
          issues: [],
        },
        {
          id: "BIZ-002",
          title: "已确认流程",
          content: "内容",
          condition: "",
          action: "",
          exception: "",
          flowSteps: "",
          flowException: "",
          constraintCategory: "",
          constraintImpact: "",
          source: "素材：M-001",
          relatedRequirements: [],
          status: "已确认",
          sourceDocIds: [],
          sourceMaterialIds: [],
          line: 2,
          issues: [],
        },
      ],
    },
    {
      key: "oq",
      title: "待确认问题",
      prefix: "OQ",
      documents: [],
      entries: [
        {
          id: "OQ-001",
          title: "支付方式？",
          content: "待业务确认",
          condition: "",
          action: "",
          exception: "",
          flowSteps: "",
          flowException: "",
          constraintCategory: "",
          constraintImpact: "",
          source: "需求：REQ-1",
          relatedRequirements: ["REQ-1"],
          status: "待确认",
          sourceDocIds: [],
          sourceMaterialIds: [],
          line: 1,
          issues: [],
        },
        {
          id: "OQ-002",
          title: "已关闭问题",
          content: "已确认",
          condition: "",
          action: "",
          exception: "",
          flowSteps: "",
          flowException: "",
          constraintCategory: "",
          constraintImpact: "",
          source: "",
          relatedRequirements: [],
          status: "已确认",
          sourceDocIds: [],
          sourceMaterialIds: [],
          line: 2,
          issues: [],
        },
      ],
    },
  ],
  stageDocs: [],
  archiveDocs: [],
  validationIssues: [],
};

describe("docs workbench queue model", () => {
  it("derives gate todos from standard requirements with a next gate", () => {
    const items = gateQueue([
      requirement({ id: "REQ-1", title: "待分析需求", statusKey: "station_1" }),
      requirement({ id: "REQ-2", title: "PRD 需求", statusKey: "station_3" }),
      requirement({
        id: "REQ-3",
        title: "已通过契约确认",
        statusKey: "gate_5",
        approvedGates: ["gate_2", "gate_3", "gate_4", "gate_5"],
      }),
      requirement({
        id: "REQ-4",
        title: "尚无正文的需求",
        statusKey: "backlog",
        specStatus: "missing",
      }),
    ]);
    expect(items.map((item) => [item.id, item.gate, item.gateShortLabel, item.gateTitle])).toEqual([
      ["REQ-1", "gate_2", "范围", "范围确认"],
      ["REQ-2", "gate_3", "PRD", "PRD 确认"],
    ]);
  });

  it("separates pending knowledge from unresolved open questions", () => {
    expect(pendingKnowledgeQueue(catalog).map((entry) => entry.id)).toEqual(["BIZ-001"]);
    expect(unresolvedQuestionQueue(catalog).map((entry) => entry.id)).toEqual(["OQ-001"]);
    expect(pendingKnowledgeQueue(null)).toEqual([]);
    expect(unresolvedQuestionQueue(null)).toEqual([]);
  });

  it("lists unfinalized workshop docs from parsed metadata", () => {
    const doc: DocsStageDoc = {
      docId: "doc-ws",
      docTitle: "阶段进展周报 - 项目一",
      revision: 1,
      category: "阶段交流材料",
      project: "项目一",
      relatedRequirements: [],
      versionNote: "AI 草稿 · v1",
      sourceKnowledgeIds: [],
      issues: [],
    };
    const draftContent = [
      "- 项目：项目一",
      "- 关联需求：无",
      "- 文档类型：阶段交流材料",
      "- 状态/版本说明：AI 草稿 · v1",
      "- 文档状态：AI 草稿",
      "- 文档模板：阶段进展周报 / 里程碑汇报",
      "",
      "## 正文",
      "",
      "草稿正文",
    ].join("\n");
    const items = workshopQueue([doc], {
      "doc-ws": parseWorkshopDocMeta(draftContent),
    });
    expect(items).toEqual([
      {
        docId: "doc-ws",
        title: "阶段进展周报 - 项目一",
        status: "AI 草稿",
        revision: 1,
        category: "阶段交流材料",
      },
    ]);

    const finalizedContent = draftContent.replaceAll("AI 草稿", "已定稿");
    expect(
      workshopQueue([doc], { "doc-ws": parseWorkshopDocMeta(finalizedContent) }),
    ).toEqual([]);
    expect(workshopQueue([doc], {})).toEqual([]);
  });
});
