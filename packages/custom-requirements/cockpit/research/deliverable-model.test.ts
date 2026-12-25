import { describe, expect, it } from "vitest";
import {
  DELIVERABLE_TEMPLATE_KEYS,
  DELIVERABLE_TEMPLATES,
  RESEARCH_DELIVERABLE_STAGE_IDS,
  assembleDeliverableContext,
  buildDeliverableAssistantMessage,
  buildDeliverableDocContent,
  buildDeliverableWritebackEntry,
  buildLocalDeliverableBody,
  buildLocalDeliverableOutline,
  checkDeliverableDocument,
  defaultDeliverableParams,
  deliverableDocBody,
  deliverableTemplate,
  extractDeliverableWritebackSuggestions,
  parseDeliverableDocMeta,
  replaceDeliverableBody,
  requirementSpecDocs,
  researchDeliverableDocs,
  REQUIREMENT_SPEC_CATEGORY,
  buildRequirementSpecSummary,
  resolveDeliverableWritebackTarget,
  setDeliverableStatus,
  validateDeliverableParams,
} from "./deliverable-model";
import type { IssueProperty } from "@multica/core/types";
import type { ProjectKnowledgeBase } from "./model";
import type { WorkbenchRequirement } from "../workbench-model";

function catalog(overrides: Partial<ProjectKnowledgeBase> = {}): ProjectKnowledgeBase {
  return {
    projectId: "p1",
    projectName: "项目一",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: "f-root", title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: "f-project", title: "项目一 (p1)", parentId: "f-root", exists: true },
      folders: {
        materials: { id: "f-mat", title: "01 原始素材", parentId: "f-project", exists: true },
        knowledge: { id: "f-know", title: "02 业务知识", parentId: "f-project", exists: true },
        stages: { id: "f-stage", title: "03 阶段文档", parentId: "f-project", exists: true },
        archive: { id: "f-arch", title: "04 复盘归档", parentId: "f-project", exists: true },
      },
      indexDoc: { id: "doc-index", title: "00 项目知识索引", revision: 1, folderId: "f-project" },
    },
    materials: [
      {
        docId: "doc-mat-1",
        docTitle: "MAT-001 门店访谈",
        revision: 2,
        materialId: "MAT-001",
        name: "门店访谈",
        materialType: "访谈纪要",
        source: "客户现场",
        collectedAt: "2026-12-01",
        relatedRequirements: ["MULT-101"],
        status: "已处理",
        sourceDocIds: [],
        searchableText: "门店希望支持超期退货特批，金额 5000 元以内由店长审批。",
        attachments: [],
        issues: [],
        extracted: true,
        extractedEntryIds: ["BR-001"],
      },
      {
        docId: "doc-mat-2",
        docTitle: "MAT-002 财务会议",
        revision: 1,
        materialId: "MAT-002",
        name: "财务会议",
        materialType: "其他",
        source: "内部会议",
        collectedAt: "2026-12-02",
        relatedRequirements: [],
        status: "待处理",
        sourceDocIds: [],
        searchableText: "讨论了开票流程，发票类型尚未确认。",
        attachments: [],
        issues: [],
        extracted: false,
        extractedEntryIds: [],
      },
    ],
    knowledge: [
      {
        key: "business_rule",
        title: "业务规则",
        prefix: "BR",
        documents: [{ id: "doc-br", title: "业务规则", revision: 2, folderId: "f-know" }],
        entries: [
          {
            id: "BR-001",
            title: "超期退货特批限额",
            content: "超期 VIP 客户金额 ≤ 5000 元可特批",
            condition: "超期",
            action: "金额 ≤ 5000 可特批",
            exception: "超过 5000 拒绝",
            flowSteps: "",
            flowException: "",
            constraintCategory: "",
            constraintImpact: "",
            arbitration: "",
            arbitratedAt: "",
            confirmedBy: "张三",
            confirmedAt: "2026-12-01",
            confirmedRevision: 2,
            secondaryType: "",
            flowStage: "",
            keyPoints: [],
            details: "",
            evidenceRefs: [],
            owner: "",
            updatedAt: "",
            changeLog: [],
            source: "MAT-001",
            relatedRequirements: ["MULT-101"],
            status: "已确认",
            sourceDocIds: ["doc-br"],
            sourceMaterialIds: ["MAT-001"],
            line: 3,
            issues: [],
          },
        ],
      },
      {
        key: "open_question",
        title: "待确认问题",
        prefix: "OQ",
        documents: [{ id: "doc-oq", title: "待确认问题", revision: 1, folderId: "f-know" }],
        entries: [
          {
            id: "OQ-001",
            title: "发票类型规则",
            content: "发票类型尚未确认",
            condition: "",
            action: "",
            exception: "",
            flowSteps: "",
            flowException: "",
            constraintCategory: "",
            constraintImpact: "",
            arbitration: "",
            arbitratedAt: "",
            confirmedBy: "",
            confirmedAt: "",
            confirmedRevision: 0,
            secondaryType: "",
            flowStage: "",
            keyPoints: [],
            details: "",
            evidenceRefs: [],
            owner: "",
            updatedAt: "",
            changeLog: [],
            source: "MAT-002",
            relatedRequirements: [],
            status: "待确认",
            sourceDocIds: ["doc-oq"],
            sourceMaterialIds: ["MAT-002"],
            line: 3,
            issues: [],
          },
        ],
      },
    ],
    archiveDocs: [],
    stageDocs: [
      {
        docId: "doc-report",
        docTitle: "调研成稿 - 项目一",
        revision: 3,
        category: "调研成稿",
        project: "项目一",
        relatedRequirements: ["MULT-101"],
        versionNote: "AI 草稿 · v1",
        sourceKnowledgeIds: ["BR-001"],
        issues: [],
      },
      {
        docId: "doc-meeting",
        docTitle: "会议纪要 - 项目一",
        revision: 1,
        category: "会议纪要",
        project: "项目一",
        relatedRequirements: [],
        versionNote: "AI 草稿 · v1",
        sourceKnowledgeIds: [],
        issues: [],
      },
      {
        docId: "doc-prd",
        docTitle: "REQ-1 PRD",
        revision: 2,
        category: "PRD",
        project: "项目一",
        relatedRequirements: ["REQ-1"],
        versionNote: "v2",
        sourceKnowledgeIds: [],
        issues: [],
      },
    ],
    validationIssues: [],
    ...overrides,
  };
}

describe("MULT-108 deliverable templates and context", () => {
  it("provides only the research-owned report and meeting templates", () => {
    expect(DELIVERABLE_TEMPLATE_KEYS).toEqual(["research_report", "meeting_summary"]);
    expect(DELIVERABLE_TEMPLATES.map((entry) => entry.docType)).toEqual(["调研成稿", "会议纪要"]);
    expect(deliverableTemplate("research_report").outline.join(" ")).toContain("关键发现");
    const meeting = deliverableTemplate("meeting_summary").outline.join(" ");
    for (const wanted of ["议题", "结论", "决议", "待办", "责任人", "待确认问题", "会议总结"]) {
      expect(meeting).toContain(wanted);
    }
    expect(RESEARCH_DELIVERABLE_STAGE_IDS.research_report).toBe("research.report");
    expect(RESEARCH_DELIVERABLE_STAGE_IDS.meeting_summary).toBe("research.meeting");
  });

  it("validates params and bounds the context to selected MAT materials", () => {
    const defaults = defaultDeliverableParams("meeting_summary", {
      materialIds: ["MAT-001"],
      relatedRequirements: ["MULT-101"],
    });
    expect(validateDeliverableParams(defaults)).toEqual([]);
    expect(validateDeliverableParams({ ...defaults, audience: " " })).toContain("请填写受众。");

    const context = assembleDeliverableContext({
      projectName: "项目一",
      catalog: catalog(),
      templateKey: "meeting_summary",
      params: defaults,
    });
    expect(context.materials.map((source) => source.id)).toEqual(["MAT-001"]);
    expect(context.materials[0]?.ref).toBe("MAT-001@2");
    expect(context.materials[0]?.relatedRequirements).toEqual(["MULT-101"]);
    expect(context.knowledge.map((source) => source.id)).toEqual(["BR-001"]);
    expect(context.openQuestions).toEqual([]);
    expect(context.gaps).toEqual([]);
  });

  it("treats selecting no material as defaulting to all materials, not as a gap", () => {
    const context = assembleDeliverableContext({
      projectName: "项目一",
      catalog: catalog(),
      templateKey: "research_report",
      params: defaultDeliverableParams("research_report"),
    });
    expect(context.materials.map((source) => source.id)).toEqual(["MAT-001", "MAT-002"]);
    expect(context.gaps).not.toContain("未选定具体素材，默认引用项目全部原始素材");
  });

  it("reports missing selected materials and empty knowledge as gaps", () => {
    const context = assembleDeliverableContext({
      projectName: "项目一",
      catalog: catalog({ materials: [], knowledge: [] }),
      templateKey: "research_report",
      params: defaultDeliverableParams("research_report", { materialIds: ["MAT-999"] }),
    });
    expect(context.materials).toEqual([]);
    expect(context.gaps.some((gap) => gap.includes("MAT-999"))).toBe(true);
    expect(context.gaps.some((gap) => gap.includes("原始素材"))).toBe(true);
  });

  it("builds a deterministic offline draft with MAT citations and 待确认 markers", () => {
    const context = assembleDeliverableContext({
      projectName: "项目一",
      catalog: catalog(),
      templateKey: "research_report",
      params: defaultDeliverableParams("research_report", { materialIds: ["MAT-001", "MAT-002"] }),
    });
    const outline = buildLocalDeliverableOutline(context);
    expect(outline).toContain("# 调研成稿 / 调研报告");
    expect(outline).toContain("五、待确认问题");
    const body = buildLocalDeliverableBody(context, outline);
    expect(body).toContain("（来源：MAT-001@2）");
    expect(body).toContain("超期退货特批限额");
    expect(body).toContain("待确认");
    expect(body).toContain("OQ-001");
    expect(body).not.toContain("MULT-101");
    expect(body).toContain("待补充");
  });

  it("builds the assistant message with source IDs and no-fabrication rules", () => {
    const context = assembleDeliverableContext({
      projectName: "项目一",
      catalog: catalog(),
      templateKey: "meeting_summary",
      params: defaultDeliverableParams("meeting_summary", { materialIds: ["MAT-001"] }),
    });
    const message = buildDeliverableAssistantMessage({ mode: "body", context, outline: "一、议题" });
    expect(message).toContain("会议纪要 / 会议总结");
    expect(message).toContain("MAT-001");
    expect(message).toContain("BR-001");
    expect(message).toContain("不编造");
    expect(message).toContain("待确认");
    expect(message).toContain("一、议题");
  });
});

describe("MULT-108 metadata, revisions and self-check", () => {
  it("writes the required metadata header and round-trips status/body edits", () => {
    const context = assembleDeliverableContext({
      projectName: "项目一",
      catalog: catalog(),
      templateKey: "research_report",
      params: defaultDeliverableParams("research_report", {
        materialIds: ["MAT-001"],
        relatedRequirements: ["MULT-101"],
      }),
    });
    const content = buildDeliverableDocContent({
      projectName: "项目一",
      template: deliverableTemplate("research_report"),
      params: context.params,
      context,
      body: "## 三、关键发现\n- 门店可申请超期特批（来源：BR-001，已确认）",
      status: "AI 草稿",
    });
    expect(content).toContain("- 文档类型：调研成稿");
    expect(content).toContain("- 关联素材：MAT-001");
    expect(content).toContain("- 素材来源版本：MAT-001@2");
    expect(content).toContain("- 关联需求：MULT-101");
    expect(content).toContain("- 来源知识条目：BR-001");
    expect(content).toContain("- 状态/版本说明：AI 草稿 · v1");
    expect(content).toContain("- 文档状态：AI 草稿");

    const meta = parseDeliverableDocMeta(content);
    expect(meta.docType).toBe("调研成稿");
    expect(meta.materialIds).toEqual(["MAT-001"]);
    expect(meta.materialRevisions).toEqual(["MAT-001@2"]);
    expect(meta.relatedRequirements).toEqual(["MULT-101"]);
    expect(meta.sourceKnowledgeIds).toEqual(["BR-001"]);
    expect(meta.status).toBe("AI 草稿");
    expect(meta.scope).toBe("内部");
    expect(deliverableDocBody(content)).toContain("来源：BR-001");

    const reviewing = setDeliverableStatus(content, "待审");
    expect(reviewing).toContain("- 状态/版本说明：待审 · v1");
    expect(reviewing).toContain("- 文档状态：待审");
    const finalized = setDeliverableStatus(reviewing, "已定稿");
    expect(finalized).toContain("- 状态/版本说明：已定稿 · v1");
    expect(finalized).toContain("- 文档状态：已定稿");
    expect(parseDeliverableDocMeta(finalized).status).toBe("已定稿");

    const edited = replaceDeliverableBody(finalized, "## 五、待确认问题\n- 发票类型待确认（来源：OQ-001）");
    expect(edited).toContain("- 文档类型：调研成稿");
    expect(deliverableDocBody(edited)).toContain("发票类型待确认");
    expect(deliverableDocBody(edited)).not.toContain("门店可申请超期特批");
  });

  it("flags missing/unknown citations, unconfirmed knowledge and external sensitive info", () => {
    const context = assembleDeliverableContext({
      projectName: "项目一",
      catalog: catalog(),
      templateKey: "research_report",
      params: defaultDeliverableParams("research_report", { materialIds: ["MAT-001"] }),
    });
    const meta = parseDeliverableDocMeta(
      buildDeliverableDocContent({
        projectName: "项目一",
        template: deliverableTemplate("research_report"),
        params: { ...context.params, scope: "对外" },
        context,
        body: "## 结论\n- 引用 BR-999（来源：BR-999）与 OQ-001（来源：OQ-001），内部风险 MULT-123",
        status: "AI 草稿",
      }),
    );
    const result = checkDeliverableDocument({ meta, catalog: catalog(), context });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.kind === "unknown_source")).toBe(true);
    expect(result.issues.some((issue) => issue.kind === "sensitive_info")).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes("待确认"))).toBe(true);

    const cleanMeta = parseDeliverableDocMeta(
      buildDeliverableDocContent({
        projectName: "项目一",
        template: deliverableTemplate("research_report"),
        params: context.params,
        context,
        body: "## 结论\n- 门店可申请超期特批（来源：BR-001，已确认）",
        status: "AI 草稿",
      }),
    );
    const clean = checkDeliverableDocument({ meta: cleanMeta, catalog: catalog(), context });
    expect(clean.ok).toBe(true);

    // A doc with no citable sources and no citations at all must not pass silently.
    const noSourcesMeta = parseDeliverableDocMeta(
      [
        "- 项目：项目一",
        "- 文档类型：调研成稿",
        "- 状态/版本说明：AI 草稿 · v1",
        "- 关联素材：无",
        "- 来源知识条目：无",
        "- 关联需求：无",
        "- 文档状态：AI 草稿",
        "",
        "## 正文",
        "",
        "- 未经来源支撑的结论",
      ].join("\n"),
    );
    const noSources = checkDeliverableDocument({ meta: noSourcesMeta });
    expect(noSources.ok).toBe(false);
    expect(noSources.issues.some((issue) => issue.kind === "missing_sources")).toBe(true);

    const offlineContent = buildDeliverableDocContent({
      projectName: "项目一",
      template: deliverableTemplate("research_report"),
      params: context.params,
      context,
      body: "## 结论\n- 离线草稿（来源：MAT-001@2）",
      status: "AI 草稿",
      generationMethod: "本地离线草稿",
    });
    expect(offlineContent).toContain("- 生成方式：本地离线草稿");
  });
});

describe("MULT-108 knowledge writeback confirmation", () => {
  it("extracts OQ and knowledge suggestions from a deliverable body", () => {
    const meta = parseDeliverableDocMeta(
      [
        "- 项目：项目一",
        "- 关联需求：MULT-101",
        "- 文档类型：调研成稿",
        "- 状态/版本说明：AI 草稿 · v1",
        "- 来源知识条目：BR-001",
        "- 关联素材：MAT-001",
        "- 文档状态：AI 草稿",
        "",
        "## 正文",
        "",
        "- 发票开具规则待确认（来源：MAT-001）",
        "- 建议补充业务规则：超期退货需区域经理二次审批（来源：MAT-001）",
        "- 建议补充业务术语：特批单（来源：MAT-001）",
      ].join("\n"),
    );
    const suggestions = extractDeliverableWritebackSuggestions({
      meta,
      body: meta.body,
      catalog: catalog(),
      docRef: "调研成稿 - 项目一（doc-report@3）",
    });
    expect(suggestions).toHaveLength(3);
    const oq = suggestions.find((item) => item.kind === "oq");
    expect(oq?.title).toContain("发票开具规则待确认");
    expect(oq?.categoryKey).toBe("open_question");
    expect(oq?.source).toContain("doc-report@3");
    expect(oq?.source).toContain("MAT-001");
    const rule = suggestions.find((item) => item.categoryKey === "business_rule");
    expect(rule?.title).toContain("二次审批");
    const term = suggestions.find((item) => item.categoryKey === "business_term");
    expect(term?.title).toContain("特批单");
  });

  it("builds a fresh 待确认 entry and blocks overwriting confirmed entries", () => {
    const meta = parseDeliverableDocMeta(
      [
        "- 项目：项目一",
        "- 关联需求：MULT-101",
        "- 文档类型：调研成稿",
        "- 状态/版本说明：AI 草稿 · v1",
        "- 来源知识条目：BR-001",
        "- 关联素材：MAT-001",
        "- 文档状态：AI 草稿",
        "",
        "## 正文",
        "",
        "- 建议补充业务规则：超期退货特批限额（来源：MAT-001）",
        "- 建议补充业务规则：超期退货需区域经理二次审批（来源：MAT-001）",
      ].join("\n"),
    );
    const suggestions = extractDeliverableWritebackSuggestions({
      meta,
      body: meta.body,
      catalog: catalog(),
    });
    const conflict = suggestions.find((item) => item.title === "超期退货特批限额");
    expect(conflict?.conflictWith).toBe("BR-001");
    expect(buildDeliverableWritebackEntry(catalog(), conflict!)).toBeNull();
    const target = resolveDeliverableWritebackTarget(catalog(), conflict!);
    expect(target?.lockedExisting).toBe(true);

    const freshSuggestion = suggestions.find((item) => item.title.includes("二次审批"));
    const built = buildDeliverableWritebackEntry(catalog(), freshSuggestion!);
    expect(built?.category.key).toBe("business_rule");
    expect(built?.entry.id).toBe("BR-002");
    expect(built?.entry.status).toBe("待确认");
    expect(built?.entry.source).toContain("成稿");
    expect(built?.entry.relatedRequirements).toEqual(["MULT-101"]);
  });

  it("lists only research deliverable docs as research outputs", () => {
    const docs = researchDeliverableDocs(catalog());
    expect(docs.map((doc) => doc.docId)).toEqual(["doc-report", "doc-meeting"]);
    expect(researchDeliverableDocs(null)).toEqual([]);
  });
});


describe("buildRequirementSpecSummary / requirementSpecDocs", () => {
  const stateProp: IssueProperty = {
    id: "prop-state",
    workspace_id: "ws-1",
    name: "需求状态",
    type: "select",
    config: {
      options: [
        { id: "opt-confirmed", name: "已确认", color: "" },
        { id: "opt-scheduled", name: "已排期", color: "" },
        { id: "opt-pending", name: "待确认", color: "" },
      ],
    },
    position: 1,
    archived: false,
    created_at: "",
    updated_at: "",
  };

  const confirmerProp: IssueProperty = {
    id: "prop-confirmer",
    workspace_id: "ws-1",
    name: "确认人",
    type: "select",
    config: { options: [{ id: "opt-customer", name: "客户", color: "" }] },
    position: 2,
    archived: false,
    created_at: "",
    updated_at: "",
  };

  function req(
    id: string,
    state?: string,
    overrides: Partial<WorkbenchRequirement> = {},
  ): WorkbenchRequirement {
    return {
      id,
      issueId: `issue-${id}`,
      projectId: "p1",
      title: id,
      group: "human",
      status: "需求调研",
      priority: "期望",
      specStatus: "clarifying",
      openQuestions: 0,
      slices: { done: 0, total: 0 },
      todos: [],
      updatedAt: `2026-12-${id.slice(-2).padStart(2, "0")}T00:00:00Z`,
      ...(state ? { properties: { "prop-state": state } } : {}),
      ...overrides,
    } as WorkbenchRequirement;
  }

  it("counts confirmed and scheduled requirements and pending ones", () => {
    const summary = buildRequirementSpecSummary({
      requirements: [
        req("MULT-101", "opt-confirmed"),
        req("MULT-102", "opt-scheduled"),
        req("MULT-103", "opt-pending"),
        req("MULT-104"),
      ],
      definitions: [stateProp, confirmerProp],
      catalog: catalog(),
    });
    expect(summary.propertiesReady).toBe(true);
    expect(summary.total).toBe(4);
    expect(summary.confirmed.map((row) => row.id)).toEqual(["MULT-102", "MULT-101"]);
    expect(summary.pendingCount).toBe(1);
    expect(summary.knowledge.total).toBeGreaterThan(0);
    expect(summary.knowledge.confirmed).toBeGreaterThanOrEqual(0);
    expect(summary.knowledge.byCategory.map((row) => row.key)).toContain("business_rule");
    expect(summary.coverage.total).toBe(21);
  });

  it("degrades when the requirement state property is not initialised", () => {
    const summary = buildRequirementSpecSummary({
      requirements: [req("MULT-101", "opt-confirmed")],
      definitions: [],
      catalog: catalog(),
    });
    expect(summary.propertiesReady).toBe(false);
    expect(summary.confirmed).toEqual([]);
    expect(summary.pendingCount).toBe(0);
  });

  it("lists only PRD stage docs, newest revision first", () => {
    const base = catalog();
    const withPrds: ProjectKnowledgeBase = {
      ...base,
      stageDocs: [
        ...base.stageDocs,
        {
          docId: "doc-prd-1",
          docTitle: "PRD - 一",
          revision: 2,
          category: REQUIREMENT_SPEC_CATEGORY,
          project: "项目一",
          relatedRequirements: ["MULT-101"],
          versionNote: "待审 · v2",
          sourceKnowledgeIds: [],
          issues: [],
        },
        {
          docId: "doc-prd-2",
          docTitle: "PRD - 二",
          revision: 5,
          category: "PRD",
          project: "项目一",
          relatedRequirements: [],
          versionNote: "待审 · v5",
          sourceKnowledgeIds: [],
          issues: [],
        },
      ],
    };
    expect(requirementSpecDocs(withPrds).map((doc) => doc.docId)).toEqual([
      "doc-prd-2",
      "doc-prd",
      "doc-prd-1",
    ]);
    expect(requirementSpecDocs(null)).toEqual([]);
    const summary = buildRequirementSpecSummary({
      requirements: [],
      definitions: [stateProp, confirmerProp],
      catalog: withPrds,
    });
    expect(summary.docs).toHaveLength(3);
  });
});
