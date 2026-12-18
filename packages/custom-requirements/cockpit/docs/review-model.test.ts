// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseDocsCatalog, type DocsCatalog } from "./model";
import {
  analysisReturnComment,
  analysisSourceRefsWithRevision,
  buildAnalysisReview,
  buildStaleRevisionDraft,
  buildWritebackItems,
  diffStageDocContents,
  parseUpstreamRevisionRefs,
  parseWritebackRecords,
  planOverallApproval,
  writebackRecordComment,
  type ReviewDocSnapshot,
} from "./review-model";
import type { AnalysisKnowledgeSuggestion } from "./analysis-model";

const DESCRIPTION = [
  "支持列表导出。",
  "",
  "## 来源追溯",
  "",
  "- 来源：客户",
  "- 素材：MAT-001",
  "- 知识条目：BR-001、OQ-001",
  "",
  "## 范围",
  "",
  "- 列表导出",
  "",
  "## 排除项",
  "",
  "- 导入",
].join("\n");

const PRD_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-001",
  "",
  "## 正文",
  "",
  "### REQ-001 列表导出",
  "- 优先级：P1",
  "- 关联规则：BR-001",
  "- 字段：",
  "  - 导出范围 | 下拉选择 | 必填 | BR-001",
  "- 验收标准：",
  "  - 导出列表仅包含已审批订单",
  "",
].join("\n");

const UED_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：UED",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-001",
  "- 来源 REQ：REQ-001",
  "- 上游 revision：PRD doc-prd@2",
  "- 生成方式：AI 草稿",
  "",
  "## 正文",
  "",
  "## REQ-001 列表导出",
  "- 字段：导出范围（下拉选择，必填） 关联 BR-001",
  "- 验收：导出列表仅包含已审批订单",
  "- 状态覆盖：",
  "  - 正常：导出列表仅包含已审批订单",
  "  - 空状态：不适用：无空状态",
  "  - 加载中：不适用：无异步加载",
  "  - 异常：不适用：无异常交互",
  "  - 边界：不适用：无边界阈值",
  "",
].join("\n");

const CONTRACT_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：契约与决策",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-001",
  "- 上游 revision：PRD doc-prd@2；UED doc-ued@2",
  "",
  "## 正文",
  "",
  "人工编写的契约与决策内容。",
  "",
].join("\n");

const ARCH_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：4A 架构",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-001",
  "- 上游 revision：PRD doc-prd@2；UED doc-ued@2；需求 REQ-0241",
  "",
  "## 正文",
  "",
  "## 业务架构",
  "- 现状：人工架构基线",
  "",
].join("\n");

const CATALOG: DocsCatalog = parseDocsCatalog({
  project_id: "p1",
  project_name: "项目一",
  exists: true,
  tree: {
    root_folder: { id: "f-root", title: "项目知识库" },
    project_folder: { id: "f-project", title: "项目一" },
    folders: {
      materials: { id: "f-mat", title: "01 原始素材" },
      knowledge: { id: "f-know", title: "02 业务知识" },
      stages: { id: "f-stages", title: "03 阶段文档" },
      archive: { id: "f-archive", title: "04 复盘归档" },
    },
  },
  materials: [{ doc_id: "doc-mat", doc_title: "MAT-001 访谈纪要", material_id: "MAT-001", name: "访谈" }],
  knowledge: [
    {
      key: "business_rule",
      title: "业务规则",
      prefix: "BR",
      documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
      entries: [
        {
          id: "BR-001",
          title: "导出范围规则",
          content: "列表导出仅包含已审批订单",
          source: "素材：MAT-001",
          related_requirements: ["REQ-0241"],
          status: "已确认",
        },
      ],
    },
    {
      key: "pending_questions",
      title: "待确认问题",
      prefix: "OQ",
      documents: [{ id: "doc-oq", title: "待确认问题", revision: 2 }],
      entries: [
        {
          id: "OQ-001",
          title: "支付方式？",
          content: "待人工确认",
          source: "需求：REQ-0241",
          related_requirements: ["REQ-0241"],
          status: "待确认",
        },
      ],
    },
  ],
  stage_docs: [],
  archive_docs: [],
  validation_issues: [],
})!;

function docsWith(overrides: Partial<Record<"prd" | "ued" | "contract" | "architecture", ReviewDocSnapshot>> = {}) {
  return {
    prd: { docId: "doc-prd", title: "PRD - REQ-0241", revision: 2, content: PRD_CONTENT },
    ued: { docId: "doc-ued", title: "UED - REQ-0241", revision: 2, content: UED_CONTENT },
    contract: {
      docId: "doc-contract",
      title: "契约 - REQ-0241",
      revision: 1,
      content: CONTRACT_CONTENT,
    },
    architecture: {
      docId: "doc-arch",
      title: "4A 架构 - REQ-0241",
      revision: 1,
      content: ARCH_CONTENT,
    },
    ...overrides,
  };
}

function gateComments(approvedGates: string[]) {
  return approvedGates.map((gate, index) => ({
        content: `/note\n<!-- pipeline:gate gate=${gate} -->`,
    created_at: `2026-12-16T00:0${index}:00Z`,
  }));
}

describe("review upstream revision parsing", () => {
  it("parses PRD/UED/contract/architecture and knowledge refs", () => {
    expect(parseUpstreamRevisionRefs(ARCH_CONTENT)).toEqual([
      { label: "PRD", docId: "doc-prd", revision: 2 },
      { label: "UED", docId: "doc-ued", revision: 2 },
    ]);
    expect(parseUpstreamRevisionRefs("- 项目：x\n- 上游 revision：知识 doc-br@2；知识 doc-oq@1")).toEqual([
      { label: "知识", docId: "doc-br", revision: 2 },
      { label: "知识", docId: "doc-oq", revision: 1 },
    ]);
    expect(parseUpstreamRevisionRefs("- 上游 revision：doc-prd@3")).toEqual([
      { label: null, docId: "doc-prd", revision: 3 },
    ]);
  });
});

describe("analysis review sheet", () => {
  it("derives G2–G5 stages sharing the same evidence and approval state", () => {
    const review = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: gateComments(["gate_2"]),
      approvedGates: ["gate_2"],
      docs: docsWith(),
    });
    expect(review.stages.gate_2.status).toBe("approved");
    expect(review.stages.gate_3.status).toBe("pending_confirm");
    expect(review.stages.gate_3.eligible).toBe(true);
    expect(review.stages.gate_3.docs[0]?.docId).toBe("doc-prd");
    expect(review.stages.gate_4.status).toBe("pending_analysis");
    expect(review.stages.gate_4.orderProblems).toContain("必须先通过 G3 PRD 确认（gate_3）");
    expect(review.nextGate).toBe("gate_3");
    expect(review.pendingStages.map((stage) => stage.gate)).toEqual(["gate_3", "gate_4", "gate_5"]);
    expect(review.pendingKnowledge).toEqual([]);
    expect(review.openQuestions).toContain("OQ-001");
  });

  it("flags stale knowledge upstream and clears it once the recorded revision is updated", () => {
    const changedEntries = {
      "BR-001": {
        change: "revised" as const,
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: ["content"],
      },
    };
    const legacyDoc = PRD_CONTENT.replace(PRD_CONTENT, `${PRD_CONTENT}`).replace(
      "- 来源知识条目：BR-001",
      "- 来源知识条目：BR-001",
    );
    const staleReview = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: gateComments(["gate_2"]),
      approvedGates: ["gate_2"],
      docs: docsWith({ prd: { docId: "doc-prd", title: "PRD", revision: 2, content: legacyDoc } }),
      changes: {
        projectId: "p1",
        entries: changedEntries,
      },
    });
    expect(staleReview.stale).toHaveLength(1);
    expect(staleReview.stale[0]?.artifactKind).toBe("prd");
    expect(staleReview.stages.gate_3.stale.length).toBe(1);
    expect(staleReview.stages.gate_3.problems.join(" ")).toContain("需复核（依据已变更）");
    expect(staleReview.stages.gate_3.eligible).toBe(false);

    const draft = buildStaleRevisionDraft({
      artifactKind: "prd",
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      projectName: "项目一",
      catalog: CATALOG,
      pkg: staleReview.pkg,
      docs: docsWith({ prd: { docId: "doc-prd", title: "PRD", revision: 2, content: legacyDoc } }),
    });
    expect(draft?.method).toBe("regenerated");
    expect(draft?.content).toContain("- 上游 revision：知识 doc-br@2");

    const reviewed = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: gateComments(["gate_2"]),
      approvedGates: ["gate_2"],
      docs: docsWith({
        prd: { docId: "doc-prd", title: "PRD", revision: 3, content: draft!.content },
      }),
      changes: { projectId: "p1", entries: changedEntries },
    });
    expect(reviewed.stale.every((entry) => entry.artifactKind !== "prd")).toBe(true);
    expect(reviewed.stages.gate_3.stale).toHaveLength(0);
    expect(reviewed.stages.gate_3.eligible).toBe(true);
  });

  it("detects stale PRD/UED/contract/architecture revisions by docId@revision", () => {
    const stale = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: gateComments(["gate_2", "gate_3"]),
      approvedGates: ["gate_2", "gate_3"],
      docs: docsWith({
        prd: { docId: "doc-prd", title: "PRD", revision: 3, content: PRD_CONTENT },
        ued: { docId: "doc-ued", title: "UED", revision: 2, content: UED_CONTENT },
        contract: {
          docId: "doc-contract",
          title: "契约",
          revision: 1,
          content: CONTRACT_CONTENT.replace("PRD doc-prd@2；UED doc-ued@2", "PRD doc-prd@2；UED doc-ued@1"),
        },
        architecture: {
          docId: "doc-arch",
          title: "4A",
          revision: 1,
          content: ARCH_CONTENT.replace("PRD doc-prd@2；UED doc-ued@2", "PRD doc-prd@1；UED doc-ued@2"),
        },
      }),
    });
    const kinds = stale.stale.map((entry) => `${entry.artifactKind}:${entry.upstreamKind}`).sort();
    expect(kinds).toEqual(["architecture:prd", "contract:prd", "contract:ued", "ued:prd"]);
    expect(stale.stages.gate_4.stale.length).toBeGreaterThan(0);
    expect(stale.stages.gate_5.stale.length).toBeGreaterThan(0);
  });

  it("plans overall approval in strict G2→G5 order and blocks on the first unmet stage", () => {
    const complete = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [
      {
            content:
      "/note <!-- analysis:decision requirement=REQ-0241 -->\n\n- 范围：列表导出\n- 排除项：导入\n- OQ-001：关闭｜责任人：张三",
        created_at: "2026-12-15T23:59:00Z",
      },
    ],
      approvedGates: [],
      docs: docsWith(),
    });
    const plan = planOverallApproval(complete);
    expect(plan.blockedGate).toBeNull();
    expect(plan.ready).toBe(true);
    expect(plan.approveGateIds).toEqual(["gate_2", "gate_3", "gate_4", "gate_5"]);

    const missingContract = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [
      {
            content:
      "/note <!-- analysis:decision requirement=REQ-0241 -->\n\n- 范围：列表导出\n- 排除项：导入\n- OQ-001：关闭｜责任人：张三",
        created_at: "2026-12-15T23:59:00Z",
      },
    ],
      approvedGates: [],
      docs: docsWith({ contract: undefined, architecture: undefined }),
    });
    const blocked = planOverallApproval(missingContract);
    expect(blocked.blockedGate).toBe("gate_5");
    expect(blocked.steps.map((step) => `${step.gate}:${step.action}`)).toEqual([
      "gate_2:approve",
      "gate_3:approve",
      "gate_4:approve",
      "gate_5:blocked",
    ]);
    expect(blocked.steps.at(-1)?.problems.join(" ")).toContain("契约");
    expect(blocked.ready).toBe(false);
  });

  it("regenerates UED from the latest PRD revision and header-syncs contract drafts", () => {
    const review = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: gateComments(["gate_2", "gate_3"]),
      approvedGates: ["gate_2", "gate_3"],
      docs: docsWith({
        prd: { docId: "doc-prd", title: "PRD", revision: 3, content: PRD_CONTENT },
        contract: {
          docId: "doc-contract",
          title: "契约",
          revision: 1,
          content: CONTRACT_CONTENT.replace("PRD doc-prd@2；UED doc-ued@2", "PRD doc-prd@2；UED doc-ued@1"),
        },
      }),
    });
    const uedDraft = buildStaleRevisionDraft({
      artifactKind: "ued",
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      projectName: "项目一",
      catalog: CATALOG,
      pkg: review.pkg,
      docs: docsWith({
        prd: { docId: "doc-prd", title: "PRD", revision: 3, content: PRD_CONTENT },
      }),
    });
    expect(uedDraft?.method).toBe("regenerated");
    expect(uedDraft?.content).toContain("- 上游 revision：PRD doc-prd@3");

    const contractDraft = buildStaleRevisionDraft({
      artifactKind: "contract",
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      projectName: "项目一",
      catalog: CATALOG,
      pkg: review.pkg,
      docs: review.pkg
        ? docsWith({
            prd: { docId: "doc-prd", title: "PRD", revision: 3, content: PRD_CONTENT },
            contract: {
              docId: "doc-contract",
              title: "契约",
              revision: 1,
              content: CONTRACT_CONTENT.replace("PRD doc-prd@2；UED doc-ued@2", "PRD doc-prd@2；UED doc-ued@1"),
            },
          })
        : {},
    });
    expect(contractDraft?.method).toBe("header-sync");
    expect(contractDraft?.content).toContain("- 上游 revision：PRD doc-prd@3；UED doc-ued@2");
    expect(contractDraft?.content).toContain("人工编写的契约与决策内容。");
    expect(contractDraft?.diff.summary).toContain("行新增");
  });

  it("parses return markers and clears them after a later gate approval", () => {
    const returned = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [
        ...gateComments(["gate_2"]),
        {
                    content: analysisReturnComment({
            requirementId: "REQ-0241",
            gateId: "gate_3",
            note: "请补充导出字段说明",
          }),
          created_at: "2026-12-16T00:05:00Z",
        },
      ],
      approvedGates: ["gate_2"],
      docs: docsWith(),
    });
    expect(returned.returns.gate_3).toContain("请补充导出字段说明");
    expect(returned.stages.gate_3.returnNote).toContain("请补充导出字段说明");

    const approved = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [
        ...gateComments(["gate_2"]),
        {
                    content: analysisReturnComment({
            requirementId: "REQ-0241",
            gateId: "gate_3",
            note: "请补充导出字段说明",
          }),
          created_at: "2026-12-16T00:05:00Z",
        },
        {
                    content: "/note\n<!-- pipeline:gate gate=gate_3 -->",
          created_at: "2026-12-16T00:06:00Z",
        },
      ],
      approvedGates: ["gate_2", "gate_3"],
      docs: docsWith(),
    });
    expect(approved.returns.gate_3).toBeUndefined();
    expect(approved.stages.gate_3.returnNote).toBeNull();
  });
});

describe("knowledge / OQ write-back model", () => {
  const prd = { docId: "doc-prd", title: "PRD - REQ-0241", revision: 3, content: PRD_CONTENT };

  it("merges source links and requirement/PRD revision trace without dropping existing sources", () => {
    expect(analysisSourceRefsWithRevision("REQ-0241", prd)).toEqual([
      "需求：REQ-0241",
      "PRD：[PRD - REQ-0241](mention://doc/doc-prd) revision 3",
    ]);
    const suggestions: AnalysisKnowledgeSuggestion[] = [
      {
        id: "BR-002",
        categoryKey: "business_rule",
        title: "超期 30 天禁用",
        content: "超期超过 30 天禁止申请",
        source: "素材：MAT-001",
        relatedRequirements: ["REQ-0241"],
        kind: "new",
        conflict: false,
        conflictReason: "",
      },
      {
        id: "OQ-001",
        categoryKey: "pending_questions",
        title: "支付方式？",
        content: "支持企业网银与快捷支付",
        source: "需求：REQ-0241",
        relatedRequirements: [],
        kind: "oq",
        conflict: false,
        conflictReason: "",
      },
    ];
    const items = buildWritebackItems({
      suggestions,
      catalog: CATALOG,
      requirementId: "REQ-0241",
      prd,
    });
    expect(items).toHaveLength(2);
    expect(items[0]?.entryId).toBe("BR-002");
    expect(items[0]?.docId).toBe("doc-br");
    expect(items[0]?.source).toBe("素材：MAT-001；需求：REQ-0241；PRD：[PRD - REQ-0241](mention://doc/doc-prd) revision 3");
    expect(items[0]?.conflict).toBe(false);
    expect(items[1]?.entryId).toBe("OQ-001");
    expect(items[1]?.kind).toBe("update");
    expect(items[1]?.source).toContain("需求：REQ-0241");
    expect(items[1]?.source).toContain("revision 3");
  });

  it("flags conflicts with already-confirmed knowledge instead of overwriting silently", () => {
    const items = buildWritebackItems({
      suggestions: [
        {
          id: "BR-001",
          categoryKey: "business_rule",
          title: "导出范围规则",
          content: "列表导出包含全部订单",
          source: "素材：MAT-001",
          relatedRequirements: ["REQ-0241"],
          kind: "update",
          conflict: false,
          conflictReason: "",
        },
      ],
      catalog: CATALOG,
      requirementId: "REQ-0241",
      prd,
    });
    expect(items[0]?.targetConfirmed).toBe(true);
    expect(items[0]?.existingStatus).toBe("已确认");
    expect(items[0]?.conflict).toBe(true);
    expect(items[0]?.conflictReason).toContain("已确认知识条目 BR-001");
    expect(items[0]?.source).toContain("素材：MAT-001");
  });

  it("allocates the next ID for a new knowledge/OQ suggestion", () => {
    const items = buildWritebackItems({
      suggestions: [
        {
          id: "",
          categoryKey: "pending_questions",
          title: "退款到账时限？",
          content: "待业务确认",
          source: "",
          relatedRequirements: [],
          kind: "oq",
          conflict: false,
          conflictReason: "",
        },
      ],
      catalog: CATALOG,
      requirementId: "REQ-0241",
      prd,
    });
    expect(items[0]?.entryId).toBe("OQ-002");
    expect(items[0]?.categoryKey).toBe("pending_questions");
  });

  it("records write-back data on requirement comments and restores it after reload", () => {
    const comment = writebackRecordComment({
      requirementId: "REQ-0241",
      entryId: "BR-002",
      docId: "doc-br",
      revision: 3,
      title: "超期 30 天禁用",
      status: "待确认",
      source: "需求：REQ-0241；PRD：[PRD](mention://doc/doc-prd) revision 3",
    });
    const records = parseWritebackRecords([
      { content: comment, created_at: "2026-12-16T00:00:00Z" },
    ]);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      entryId: "BR-002",
      docId: "doc-br",
      revision: 3,
      title: "超期 30 天禁用",
      status: "待确认",
    });

    const review = buildAnalysisReview({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [...gateComments(["gate_2"]), { content: comment, created_at: "2026-12-16T00:05:00Z" }],
      approvedGates: ["gate_2"],
      docs: docsWith(),
    });
    expect(review.writebacks).toHaveLength(1);
    expect(review.writebacks[0]?.entryId).toBe("BR-002");
  });
});

describe("stage doc diff", () => {
  it("summarizes added and removed metadata lines", () => {
    const diff = diffStageDocContents(
      "- 上游 revision：PRD doc-prd@2；UED doc-ued@2\n\n## 正文\n\n内容",
      "- 上游 revision：PRD doc-prd@3；UED doc-ued@2\n\n## 正文\n\n内容",
    );
    expect(diff.summary).toBe("1 行新增、1 行删除");
    expect(diff.added.join("\n")).toContain("PRD doc-prd@3");
    expect(diff.removed.join("\n")).toContain("PRD doc-prd@2");
  });
});
