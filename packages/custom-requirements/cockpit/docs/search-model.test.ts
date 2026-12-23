// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import {
  buildArtifactIndex,
  buildDocsIndexCounts,
  buildDocsSearchIndex,
  buildMixedListThreads,
  buildPendingDecisionThreads,
  extractDocOutline,
  groupSearchResults,
  searchDocsIndex,
  type StageDocDetailSnapshot,
} from "./search-model";
import type { DocsCatalog } from "./model";
import { buildPendingDecisions } from "./pending-model";
import { buildGateDecision } from "./pending-model";
import { gateQueue, pendingKnowledgeQueue, unresolvedQuestionQueue } from "./queue-model";

function requirement(id: string, title: string): WorkbenchRequirement {
  return {
    id,
    title,
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "必达",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: `issue-${id}`,
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: `/acme/requirements/collab/issue-${id}`,
  };
}

const REQUIREMENTS = [
  requirement("REQ-0241", "跨端消息已读同步"),
  requirement("REQ-0239", "PRD 规则矩阵"),
];

const CATALOG: DocsCatalog = {
  projectId: "p1",
  projectName: "项目一",
  rootFolderTitle: "项目知识库",
  exists: true,
  tree: {
    rootFolder: { id: "folder-root", title: "项目知识库", parentId: null, exists: true },
    projectFolder: { id: "folder-project", title: "项目一", parentId: null, exists: true },
    folders: {
      materials: { id: "folder-materials", title: "01 原始素材", parentId: null, exists: true },
      knowledge: { id: "folder-knowledge", title: "02 业务知识", parentId: null, exists: true },
      stages: { id: "folder-stages", title: "03 阶段文档", parentId: null, exists: true },
      archive: { id: "folder-archive", title: "04 复盘归档", parentId: null, exists: true },
    },
    indexDoc: null,
  },
  materials: [],
  knowledge: [
    {
      key: "business_rule",
      title: "业务规则",
      prefix: "BR",
      documents: [],
      entries: [
        {
          id: "BR-004",
          title: "超期退货特批限额",
          content: "超期 VIP 客户金额 ≤ 5000 元可特批",
          condition: "超期",
          action: "金额 ≤ 5000 可特批",
          exception: "超过 5000 拒绝",
          flowSteps: "",
          flowException: "",
          constraintCategory: "",
          constraintImpact: "",
          source: "素材：M-001",
          relatedRequirements: ["REQ-0241"],
          status: "已确认",
          sourceDocIds: [],
          sourceMaterialIds: ["M-001"],
          line: 3,
          issues: [],
        },
        {
          id: "M-04",
          title: "超期判定口径",
          content: "订单超期按自然日计算",
          condition: "",
          action: "",
          exception: "",
          flowSteps: "",
          flowException: "",
          constraintCategory: "",
          constraintImpact: "",
          source: "素材：M-001",
          relatedRequirements: [],
          status: "待确认",
          sourceDocIds: [],
          sourceMaterialIds: [],
          line: 5,
          issues: [],
        },
      ],
    },
  ],
  stageDocs: [
    {
      docId: "doc-prd",
      docTitle: "REQ-0241 PRD",
      revision: 2,
      category: "PRD",
      project: "项目一",
      relatedRequirements: ["REQ-0241"],
      versionNote: "v2",
      sourceKnowledgeIds: ["BR-004"],
      issues: [],
    },
    {
      docId: "doc-ued",
      docTitle: "REQ-0241 UED",
      revision: 1,
      category: "UED",
      project: "项目一",
      relatedRequirements: ["REQ-0241"],
      versionNote: "v1",
      sourceKnowledgeIds: [],
      issues: [],
    },
    {
      docId: "doc-contract",
      docTitle: "REQ-0241 接口契约",
      revision: 3,
      category: "契约与决策",
      project: "项目一",
      relatedRequirements: ["REQ-0241"],
      versionNote: "v3",
      sourceKnowledgeIds: [],
      issues: [],
    },
  ],
  validationIssues: [],
};

const DETAILS: Record<string, StageDocDetailSnapshot> = {
  "doc-prd": {
    updatedAt: "2026-12-19T08:00:00Z",
    content: [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "",
      "## 正文",
      "",
      "### 超期退货特批申请",
      "- 优先级：P0",
      "- 规则：R-08 超期金额超过 5000 时禁用提交",
      "- 验收标准：FR-02 输入 6000 元时按钮置灰",
    ].join("\n"),
  },
  "doc-ued": {
    updatedAt: null,
    content: "## 正文\n\n## 列表页\n- 筛选\n",
  },
  "doc-contract": {
    updatedAt: null,
    content: "## 正文\n\n### 接口\n- POST /api/requirements/refund 创建退款申请\n",
  },
};

describe("MULT-188 artifact index model", () => {
  it("builds thread groups and category counts from the same catalog entries", () => {
    const entries = buildArtifactIndex({
      catalog: CATALOG,
      requirements: REQUIREMENTS,
      docDetails: DETAILS,
    });
    expect(entries).toHaveLength(5);
    const counts = buildDocsIndexCounts(entries, 3);
    expect(counts).toMatchObject({
      all: 5,
      pending: 3,
      prd: 1,
      ued: 1,
      contract: 1,
      "stage-docs": 3,
      knowledge: 2,
    });

    const threads = buildMixedListThreads(entries, "all");
    expect(threads).toHaveLength(2);
    const reqThread = threads.find((thread) => thread.key === "req:REQ-0241");
    expect(reqThread?.title).toBe("REQ-0241 跨端消息已读同步");
    expect(reqThread?.artifacts.map((entry) => entry.ref.docId ?? entry.ref.entryId)).toContain(
      "doc-prd",
    );
    const unlinked = threads.find((thread) => thread.key === "unlinked");
    expect(unlinked?.title).toBe("未关联需求的产物");
    expect(unlinked?.artifacts.map((entry) => entry.ref.entryId)).toEqual(["M-04"]);

    const prdThreads = buildMixedListThreads(entries, "prd");
    expect(prdThreads).toHaveLength(1);
    expect(prdThreads[0]?.artifacts[0]?.ref.title).toBe("REQ-0241 PRD");
    expect(buildMixedListThreads(entries, "knowledge").every((thread) =>
      thread.artifacts.every((entry) => entry.kind === "knowledge"),
    )).toBe(true);
  });

  it("carries real status, version, related requirement and update state into chips", () => {
    const entries = buildArtifactIndex({
      catalog: CATALOG,
      requirements: REQUIREMENTS,
      docDetails: DETAILS,
      docErrors: ["doc-ued"],
    });
    const prd = entries.find((entry) => entry.key === "doc:doc-prd");
    expect(prd).toMatchObject({
      kindLabel: "PRD",
      versionLabel: "v2",
      updatedAt: "2026-12-19T08:00:00Z",
      updateState: "ready",
      relatedRequirements: ["REQ-0241"],
    });
    const ued = entries.find((entry) => entry.key === "doc:doc-ued");
    expect(ued?.updateState).toBe("error");
    const knowledge = entries.find((entry) => entry.key === "entry:M-04");
    expect(knowledge).toMatchObject({
      updateState: "missing",
      updatedAt: null,
      status: "待确认",
    });
  });

  it("groups pending decisions by requirement thread with linked artifact chips", () => {
    const entries = buildArtifactIndex({
      catalog: CATALOG,
      requirements: REQUIREMENTS,
      docDetails: DETAILS,
    });
    const gateTodos = gateQueue([REQUIREMENTS[0]!]);
    const pendingKnowledge = pendingKnowledgeQueue(CATALOG);
    const unresolvedOq = unresolvedQuestionQueue(CATALOG);
    const decisions = buildPendingDecisions({
      catalog: CATALOG,
      requirements: REQUIREMENTS,
      gateTodos,
      pendingKnowledge,
      unresolvedOq,
      dismissed: new Set<string>(),
    });
    const threads = buildPendingDecisionThreads(decisions, entries);
    expect(threads.length).toBeGreaterThan(0);
    const reqThread = threads.find((thread) => thread.title.includes("REQ-0241"));
    expect(reqThread).toBeTruthy();
    expect(reqThread?.decisions.length).toBeGreaterThan(0);
    expect(reqThread?.artifacts.some((entry) => entry.key === "doc:doc-prd")).toBe(true);
  });

  it("extracts headings and rule ids from real document content", () => {
    const outline = extractDocOutline(DETAILS["doc-prd"]!.content);
    expect(outline.headings.map((heading) => heading.text)).toEqual(["超期退货特批申请"]);
    expect(outline.headings[0]?.snippet).toContain("优先级：P0");
    expect(outline.rules.map((rule) => rule.id)).toEqual(["R-08", "FR-02"]);
    expect(outline.rules.find((rule) => rule.id === "R-08")?.snippet).toContain("R-08");
  });

  it("searches artifact names, section headings and rule ids with real locate ids", () => {
    const index = buildDocsSearchIndex({
      catalog: CATALOG,
      requirements: REQUIREMENTS,
      docDetails: DETAILS,
    });
    expect(index.partial).toBe(false);
    const ruleHits = searchDocsIndex(index, "R-08");
    expect(ruleHits[0]).toMatchObject({ type: "rule", locateId: "R-08" });
    expect(ruleHits[0]?.ref.docId).toBe("doc-prd");

    const knowledgeHits = searchDocsIndex(index, "M-04");
    expect(knowledgeHits.some((hit) => hit.type === "rule" && hit.locateId === "M-04")).toBe(true);

    const sectionHits = searchDocsIndex(index, "超期退货特批申请");
    expect(sectionHits.some((hit) => hit.type === "section" && hit.locateId === "超期退货特批申请")).toBe(
      true,
    );

    const nameHits = searchDocsIndex(index, "REQ-0241 PRD");
    expect(nameHits.some((hit) => hit.type === "artifact" && hit.ref.docId === "doc-prd")).toBe(true);

    expect(searchDocsIndex(index, "不存在的规则-999")).toEqual([]);
    expect(searchDocsIndex(index, "   ")).toEqual([]);

    const onlyRules = searchDocsIndex(index, "R-08", "rule");
    expect(onlyRules.every((hit) => hit.type === "rule")).toBe(true);
    expect(searchDocsIndex(index, "R-08", "artifact")).toEqual([]);

    const grouped = groupSearchResults([...ruleHits, ...sectionHits, ...nameHits]);
    expect(grouped.map((group) => group.type)).toContain("rule");
    expect(grouped.map((group) => group.type)).toContain("section");
    expect(grouped.map((group) => group.type)).toContain("artifact");
  });

  it("marks the index partial when a stage doc content is missing", () => {
    const index = buildDocsSearchIndex({
      catalog: CATALOG,
      requirements: REQUIREMENTS,
      docDetails: { "doc-prd": DETAILS["doc-prd"]! },
    });
    expect(index.partial).toBe(true);
    expect(searchDocsIndex(index, "R-08")).toHaveLength(1);
  });
});

// Keep the unused import meaningful if upstream changes pending-model exports.
void buildGateDecision;
