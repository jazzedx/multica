import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import {
  ARCHITECTURE_CHAPTERS,
  ARCHITECTURE_SECTIONS,
  applyArchitectureWriteback,
  architectureBaselineDocsFromCatalog,
  assembleArchitectureContext,
  buildArchitectureAssistantMessage,
  buildArchitectureDocContent,
  buildArchitectureUpdateContent,
  buildArchitectureUpstreamRevision,
  buildArchitectureWritebackSuggestions,
  buildLocalArchitectureBody,
  buildLocalArchitectureOutline,
  checkArchitectureDocument,
  defaultArchitectureParams,
  detectArchitectureChanges,
  parseArchitectureChapters,
  parseArchitectureDocMeta,
  parseArchitectureUpstreamRefs,
  setArchitectureDocStatus,
  validateArchitectureParams,
  type ArchitectureImpactConclusion,
} from "./architecture-model";
import { parseDocsCatalog } from "./model";
import { parseDocsKnowledgeChanges } from "./model";
import { stageDocHeaderField } from "./prd-model";

function requirementRow(id: string, title: string): WorkbenchRequirement {
  return {
    id,
    title,
    group: "human",
    statusKey: "station_5",
    status: "架构分析",
    priority: "必达",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: `issue-${id}`,
    requirementType: "标准",
    projectId: "p1",
    href: `/acme/requirements/collab/issue-${id}`,
  };
}

function catalogRaw(overrides: { prdRevision?: number; knowledgeRevision?: number } = {}) {
  return {
    project_id: "p1",
    project_name: "项目一",
    root_folder_title: "项目知识库",
    exists: true,
    tree: {
      root_folder: { id: "folder-root", title: "项目知识库", exists: true },
      project_folder: { id: "folder-project", title: "项目一" },
      folders: {
        materials: { id: "folder-materials", title: "01 原始素材" },
        knowledge: { id: "folder-knowledge", title: "02 业务知识" },
        stages: { id: "folder-stages", title: "03 阶段文档" },
        archive: { id: "folder-archive", title: "04 复盘归档" },
      },
      index_doc: null,
    },
    materials: [
      { doc_id: "doc-mat", doc_title: "M-001 访谈", material_id: "M-001", name: "访谈纪要" },
    ],
    knowledge: [
      {
        key: "rule",
        title: "业务规则",
        prefix: "BR",
        documents: [
          { id: "doc-br", title: "业务规则", revision: overrides.knowledgeRevision ?? 2 },
        ],
        entries: [
          {
            id: "BR-001",
            title: "补货上限",
            content: "单次补货不超过 100 件",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "已确认",
            source_material_ids: ["M-001"],
          },
          {
            id: "BP-001",
            title: "门店补货流程",
            content: "店长提交补货单，区域经理审批",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "待确认",
          },
        ],
      },
      {
        key: "pn",
        title: "产品原则",
        prefix: "PN",
        documents: [{ id: "doc-pn", title: "产品原则", revision: 1 }],
        entries: [
          {
            id: "PN-001",
            title: "移动优先",
            content: "门店操作以移动端为主",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "已确认",
          },
        ],
      },
      {
        key: "oq",
        title: "待确认问题",
        prefix: "OQ",
        documents: [{ id: "doc-oq", title: "待确认问题", revision: 1 }],
        entries: [
          {
            id: "OQ-001",
            title: "支付方式？",
            content: "待业务确认",
            source: "需求：REQ-0241",
            related_requirements: ["REQ-0241"],
            status: "待确认",
          },
        ],
      },
    ],
    stage_docs: [
      {
        doc_id: "doc-prd",
        doc_title: "PRD - REQ-0241 补货",
        revision: overrides.prdRevision ?? 2,
        category: "PRD",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v2",
        source_knowledge_ids: ["BR-001"],
      },
      {
        doc_id: "doc-ued",
        doc_title: "UED - REQ-0241 补货",
        revision: 1,
        category: "UED",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v1",
        source_knowledge_ids: [],
      },
      {
        doc_id: "doc-contract",
        doc_title: "契约与决策 - REQ-0241",
        revision: 1,
        category: "契约与决策",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v1",
        source_knowledge_ids: ["BR-001"],
      },
      {
        doc_id: "doc-arch-old",
        doc_title: "4A 架构基线 - 项目一",
        revision: 1,
        category: "4A 架构",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "AI 草稿 · v1",
        source_knowledge_ids: ["BR-001"],
      },
    ],
  };
}

function catalog(overrides: { prdRevision?: number; knowledgeRevision?: number } = {}) {
  const parsed = parseDocsCatalog(catalogRaw(overrides));
  if (!parsed) throw new Error("catalog parse failed");
  return parsed;
}

const ROWS = [
  requirementRow("REQ-0241", "跨端消息已读同步"),
  requirementRow("REQ-0300", "补货审批"),
];

const EXISTING_BASELINE = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：4A 架构",
  "- 状态/版本说明：AI 草稿 · v1",
  "- 来源知识条目：BR-001、BP-001、OQ-001",
  "- 上游 revision：PRD doc-prd@2；UED doc-ued@1；契约 doc-contract@1；知识 doc-br@2、doc-pn@1、doc-oq@1；需求 REQ-0241",
  "- 生成方式：AI 对话生成 · 4A 架构基线",
  "- 文档状态：AI 草稿",
  "",
  "## 正文",
  "",
  "## 业务架构",
  "人工确认的业务现状：门店补货由店长发起。",
  "",
  "### 现状",
  "- 人工编辑的现状描述",
  "",
  "### 约束",
  "- 人工编辑的约束（来源：BR-001）",
  "",
  "### 关键决策",
  "- 人工确认：沿用现有审批链",
  "",
  "### 待确认缺口",
  "- 待确认：区域经理审批阈值（来源：BP-001，待确认）",
  "",
  "## 应用架构",
  "### 现状",
  "- 人工确认的应用现状（依据：doc-prd@2）",
  "### 约束",
  "- 待确认",
  "### 关键决策",
  "- 待确认",
  "### 待确认缺口",
  "- 待确认",
  "",
  "## 数据架构",
  "### 现状",
  "- 人工确认的数据现状（依据：doc-prd@2）",
  "### 约束",
  "- 待确认",
  "### 关键决策",
  "- 待确认",
  "### 待确认缺口",
  "- 待确认",
  "",
  "## 技术架构",
  "### 现状",
  "- 人工确认的技术现状（依据：doc-contract@1）",
  "### 约束",
  "- 待确认",
  "### 关键决策",
  "- 待确认",
  "### 待确认缺口",
  "- 待确认",
  "",
].join("\n");

describe("MULT-105 4A architecture baseline model", () => {
  it("validates params and builds a fixed four-chapter outline", () => {
    const params = defaultArchitectureParams({
      audience: "业务与研发团队",
      detail: "详细",
      layers: { business: true, application: true, data: true, technology: false },
    });
    expect(validateArchitectureParams(params)).toEqual([]);
    expect(
      validateArchitectureParams({ ...params, layers: { business: false, application: false, data: false, technology: false } }),
    ).toContain("请至少选择一个架构层。");
    const outline = buildLocalArchitectureOutline(params);
    for (const chapter of ARCHITECTURE_CHAPTERS) {
      expect(outline).toContain(`## ${chapter.label}`);
    }
    for (const section of ARCHITECTURE_SECTIONS) {
      expect(outline).toContain(`### ${section}`);
    }
    expect(outline).toContain("技术架构（本次范围未包含，保留待确认缺口）");
  });

  it("assembles bounded context from knowledge/stage docs and creates a complete baseline draft", () => {
    const params = defaultArchitectureParams({
      relatedRequirements: ["REQ-0241"],
      instruction: "梳理门店补货 4A 架构",
    });
    const sourceCatalog = catalog();
    const context = assembleArchitectureContext({
      projectName: "项目一",
      catalog: sourceCatalog,
      requirements: ROWS,
      params,
    });
    expect(context.knowledge.map((source) => source.id)).toEqual(["BR-001", "PN-001", "BP-001"]);
    expect(context.openQuestions.map((source) => source.id)).toEqual(["OQ-001"]);
    expect(context.stageDocs.map((source) => source.ref)).toContain("doc-prd@2");
    expect(context.baseline?.docId).toBe("doc-arch-old");
    expect(context.gaps.join("；")).toContain("BP-001");

    const outline = buildLocalArchitectureOutline(params);
    const body = buildLocalArchitectureBody(context, outline);
    const chapters = parseArchitectureChapters(body);
    expect(chapters).toHaveLength(4);
    for (const chapter of chapters) {
      expect(chapter.present).toBe(true);
      for (const section of ARCHITECTURE_SECTIONS) {
        expect(chapter.sections[section]).toBeTruthy();
      }
      expect(chapter.citations.length).toBeGreaterThan(0);
    }
    expect(chapters.every((chapter) => chapter.missingSections.length === 0)).toBe(true);
    const business = chapters.find((chapter) => chapter.key === "business")!;
    expect(business.citations).toContain("BR-001");
    expect(business.citations).toContain("doc-prd@2");
    expect(body).toContain("待确认");
    expect(body).not.toContain("虚构系统");

    const content = buildArchitectureDocContent({
      projectName: "项目一",
      params,
      context,
      body,
      status: "AI 草稿",
    });
    expect(content).toContain("- 项目：项目一");
    expect(content).toContain("- 文档类型：4A 架构");
    expect(content).toContain("- 状态/版本说明：AI 草稿 · v1");
    expect(content).toContain("- 来源知识条目：BR-001、PN-001、BP-001、OQ-001");
    expect(content).toContain("- 上游 revision：");
    expect(stageDocHeaderField(content, "上游 revision")).toContain("PRD doc-prd@2");
    expect(stageDocHeaderField(content, "上游 revision")).toContain("UED doc-ued@1");
    expect(content).toContain("- 生成方式：AI 对话生成 · 4A 架构基线");
    expect(content).toContain("- 文档状态：AI 草稿");
    expect(content).toContain("- 范围：层级：业务架构、应用架构、数据架构、技术架构；受众：");

    const meta = parseArchitectureDocMeta(content);
    expect(meta.project).toBe("项目一");
    expect(meta.docType).toBe("4A 架构");
    expect(meta.status).toBe("AI 草稿");
    expect(meta.relatedRequirements).toEqual(["REQ-0241"]);
    expect(meta.sourceKnowledgeIds).toContain("BR-001");
    expect(meta.layers).toEqual(["business", "application", "data", "technology"]);
    expect(meta.upstreamRevision).toContain("PRD doc-prd@2");

    const check = checkArchitectureDocument({ meta, content, catalog: sourceCatalog, context });
    expect(check.chapters.filter((chapter) => chapter.present)).toHaveLength(4);
    expect(check.citedSources.length).toBeGreaterThan(0);

    const statusChanged = setArchitectureDocStatus(content, "待审");
    expect(parseArchitectureDocMeta(statusChanged).status).toBe("待审");
    expect(statusChanged).toContain("- 文档类型：4A 架构");
    expect(statusChanged).toContain("- 上游 revision：");
    expect(parseArchitectureDocMeta(setArchitectureDocStatus(content, "已定稿")).status).toBe(
      "已定稿",
    );
  });

  it("flags missing chapters/sections, unknown sources and unconfirmed knowledge in self-check", () => {
    const incomplete = [
      "- 项目：项目一",
      "- 文档类型：4A 架构",
      "- 状态/版本说明：AI 草稿 · v1",
      "- 来源知识条目：BP-001",
      "- 关联需求：REQ-0241",
      "",
      "## 正文",
      "",
      "## 业务架构",
      "### 现状",
      "- 现状（来源：XX-999）",
    ].join("\n");
    const meta = parseArchitectureDocMeta(incomplete);
    const check = checkArchitectureDocument({ meta, content: incomplete, catalog: catalog() });
    expect(check.issues.some((issue) => issue.kind === "missing_chapters")).toBe(true);
    expect(check.issues.some((issue) => issue.kind === "missing_sections")).toBe(true);
    expect(check.issues.some((issue) => issue.kind === "unknown_source")).toBe(true);
    expect(check.issues.some((issue) => issue.kind === "unconfirmed_item")).toBe(true);
    expect(check.ok).toBe(false);
  });

  it("builds assistant prompts for outline/body/update with fixed four-chapter rule", () => {
    const params = defaultArchitectureParams({ relatedRequirements: ["REQ-0241"] });
    const context = assembleArchitectureContext({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      params,
    });
    const outlineMsg = buildArchitectureAssistantMessage({ mode: "outline", context });
    expect(outlineMsg).toContain("业务架构、应用架构、数据架构、技术架构");
    expect(outlineMsg).toContain("BR-001");
    expect(outlineMsg).toContain("doc-prd@2");
    expect(outlineMsg).toContain("待确认");
    const bodyMsg = buildArchitectureAssistantMessage({ mode: "body", context, outline: "# 大纲" });
    expect(bodyMsg).toContain("### 现状 / ### 约束 / ### 关键决策 / ### 待确认缺口");
    const updateMsg = buildArchitectureAssistantMessage({
      mode: "update",
      context,
      body: EXISTING_BASELINE,
      changes: [],
      instruction: "仅更新受影响章节",
    });
    expect(updateMsg).toContain("未检测到上游变更");
    expect(updateMsg).toContain("保留人工已确认内容");
  });

  it("detects upstream stage doc / knowledge / requirement / G5 impact changes since baseline", () => {
    const baseline = {
      docId: "doc-arch-old",
      title: "4A 架构基线 - 项目一",
      revision: 1,
      content: EXISTING_BASELINE,
    };
    const unchanged = detectArchitectureChanges({
      baseline,
      catalog: catalog({ prdRevision: 2, knowledgeRevision: 2 }),
      requirements: ROWS.slice(0, 1),
    });
    expect(unchanged.recordedRefs.map((ref) => `${ref.docId}@${ref.revision}`)).toContain(
      "doc-prd@2",
    );
    // doc-prd revision matches; but new stage doc? none new; new requirement REQ-0300 absent
    expect(unchanged.items.some((item) => item.id === "doc-prd")).toBe(false);

    const impacts: ArchitectureImpactConclusion[] = [
      {
        requirementId: "REQ-0241",
        changed: true,
        conclusion: "补货审批引入新接口，影响应用与数据架构",
        targetChapters: ["应用架构", "数据架构"],
        prdRef: "doc-prd@3",
        uedRef: "doc-ued@1",
      },
    ];
    const changes = detectArchitectureChanges({
      baseline,
      catalog: catalog({ prdRevision: 3, knowledgeRevision: 4 }),
      requirements: ROWS,
      knowledgeChanges: parseDocsKnowledgeChanges({
        project_id: "p1",
        entries: {
          "BR-001": {
            change: "revised",
            doc_id: "doc-br",
            revision: 4,
            version_number: 4,
            previous_version: 2,
            changed_fields: ["content"],
          },
        },
      }),
      impacts,
    });
    expect(changes.changed).toBe(true);
    const prdItem = changes.items.find((item) => item.id === "doc-prd")!;
    expect(prdItem.operation).toBe("modify");
    expect(prdItem.fromRevision).toBe(2);
    expect(prdItem.toRevision).toBe(3);
    expect(prdItem.basisRef).toBe("doc-prd@3");
    expect(prdItem.affectedChapters).toEqual(["business", "application", "data"]);
    const knowledgeItem = changes.items.find(
      (item) => item.kind === "knowledge_doc" && item.id === "doc-br",
    )!;
    expect(knowledgeItem.detail).toContain("BR-001");
    expect(knowledgeItem.operation).toBe("modify");
    const reqItem = changes.items.find((item) => item.kind === "requirement")!;
    expect(reqItem.id).toBe("REQ-0300");
    expect(reqItem.affectedChapters).toEqual(["business", "application", "data", "technology"]);
    const impactItem = changes.items.find((item) => item.kind === "impact")!;
    expect(impactItem.affectedChapters).toEqual(["application", "data"]);
    expect(changes.affectedChapters).toEqual(["business", "application", "data", "technology"]);
    expect(changes.summary).toContain("检测到");
    expect(parseArchitectureUpstreamRefs("PRD doc-prd@2；UED doc-ued@1；知识 doc-br@2")).toEqual([
      { kind: "PRD", docId: "doc-prd", revision: 2, raw: "PRD doc-prd@2" },
      { kind: "UED", docId: "doc-ued", revision: 1, raw: "UED doc-ued@1" },
      { kind: "知识", docId: "doc-br", revision: 2, raw: "知识 doc-br@2" },
    ]);
  });

  it("tracks research report / meeting minutes baseline refs without false removals", () => {
    const raw = catalogRaw();
    const researchDocs = [
      {
        doc_id: "doc-research",
        doc_title: "调研成稿 - 项目一",
        revision: 3,
        category: "调研成稿",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "已定稿 · v1",
        source_knowledge_ids: ["BR-001"],
      },
      {
        doc_id: "doc-minutes",
        doc_title: "会议纪要 - 项目一",
        revision: 2,
        category: "会议纪要",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "已定稿 · v1",
        source_knowledge_ids: [],
      },
    ];
    const buildCatalog = (researchRevision = 3) => {
      const parsed = parseDocsCatalog({
        ...raw,
        stage_docs: [
          ...raw.stage_docs,
          ...researchDocs.map((doc) =>
            doc.doc_id === "doc-research" ? { ...doc, revision: researchRevision } : doc,
          ),
        ],
      });
      if (!parsed) throw new Error("catalog parse failed");
      return parsed;
    };
    const sourceCatalog = buildCatalog();
    const params = defaultArchitectureParams({ relatedRequirements: ["REQ-0241"] });
    const context = assembleArchitectureContext({
      projectName: "项目一",
      catalog: sourceCatalog,
      requirements: ROWS,
      params,
    });
    expect(context.stageDocs.map((source) => source.ref)).toEqual(
      expect.arrayContaining(["doc-research@3", "doc-minutes@2"]),
    );
    const upstream = buildArchitectureUpstreamRevision(context);
    expect(upstream).toContain("调研成稿 doc-research@3");
    expect(upstream).toContain("会议纪要 doc-minutes@2");
    expect(parseArchitectureUpstreamRefs(upstream).map((ref) => `${ref.kind}|${ref.docId}@${ref.revision}`)).toEqual(
      expect.arrayContaining(["调研成稿|doc-research@3", "会议纪要|doc-minutes@2"]),
    );

    const baselineContent = EXISTING_BASELINE.replace(
      "知识 doc-br@2、doc-pn@1、doc-oq@1",
      "知识 doc-br@2；知识 doc-pn@1；知识 doc-oq@1",
    ).replace(
      "需求 REQ-0241",
      "调研成稿 doc-research@3；会议纪要 doc-minutes@2；需求 REQ-0241",
    );
    const unchanged = detectArchitectureChanges({
      baseline: {
        docId: "doc-arch-old",
        title: "4A 架构基线 - 项目一",
        revision: 1,
        content: baselineContent,
      },
      catalog: sourceCatalog,
      requirements: ROWS,
    });
    expect(
      unchanged.items.filter(
        (item) => item.id === "doc-research" || item.id === "doc-minutes",
      ),
    ).toEqual([]);
    expect(unchanged.items.some((item) => item.operation === "remove")).toBe(false);

    const revised = detectArchitectureChanges({
      baseline: {
        docId: "doc-arch-old",
        title: "4A 架构基线 - 项目一",
        revision: 1,
        content: baselineContent,
      },
      catalog: buildCatalog(4),
      requirements: ROWS,
    });
    const researchItem = revised.items.find((item) => item.id === "doc-research")!;
    expect(researchItem.operation).toBe("modify");
    expect(researchItem.category).toBe("调研成稿");
    expect(researchItem.fromRevision).toBe(3);
    expect(researchItem.toRevision).toBe(4);
    expect(researchItem.affectedChapters).toEqual(["business", "application"]);
    expect(revised.items.some((item) => item.operation === "remove")).toBe(false);
  });

  it("builds a revision diff draft that preserves human edits and updates only affected chapters", () => {
    const params = defaultArchitectureParams({
      relatedRequirements: ["REQ-0241", "REQ-0300"],
    });
    const contextCatalog = catalog({ prdRevision: 3, knowledgeRevision: 4 });
    const context = assembleArchitectureContext({
      projectName: "项目一",
      catalog: contextCatalog,
      requirements: ROWS,
      params,
    });
    context.baseline = {
      docId: "doc-arch-old",
      title: "4A 架构基线 - 项目一",
      revision: 1,
      content: EXISTING_BASELINE,
    };
    const changes = detectArchitectureChanges({
      baseline: {
        docId: "doc-arch-old",
        title: "4A 架构基线 - 项目一",
        revision: 1,
        content: EXISTING_BASELINE,
      },
      catalog: contextCatalog,
      requirements: ROWS,
    });
    const nextUpstream = buildArchitectureUpstreamRevision(context);
    const update = buildArchitectureUpdateContent({
      existingContent: EXISTING_BASELINE,
      context,
      changes: changes.items,
      upstreamRevision: nextUpstream,
      assistantReply:
        "## 应用架构\n### 现状\n- AI 建议：补货审批接入新接口（依据：doc-prd@3）",
      addRequirements: ["REQ-0300"],
      addKnowledgeIds: ["BR-002"],
    });
    expect(update.changed).toBe(true);
    expect(update.affectedChapters).toEqual(["business", "application", "data", "technology"]);
    // Human-authored content stays intact.
    expect(update.content).toContain("人工确认的业务现状：门店补货由店长发起。");
    expect(update.content).toContain("- 人工编辑的约束（来源：BR-001）");
    expect(update.content).toContain("- 人工确认：沿用现有审批链");
    expect(update.content).toContain("人工确认的应用现状（依据：doc-prd@2）");
    // Managed change block appears under affected chapters with basis revisions.
    expect(update.content).toContain("### 变更记录（AI 草稿）");
    expect(update.content).toContain("<!-- 4a:change chapter=application");
    expect(update.content).toContain("修改：PRD - REQ-0241 补货 revision 2 → 3（依据：doc-prd@3");
    expect(update.content).toContain("AI 修订建议（待人工确认）");
    expect(update.content).toContain("AI 建议：补货审批接入新接口（依据：doc-prd@3）");
    // Header updates.
    expect(stageDocHeaderField(update.content, "上游 revision")).toContain("PRD doc-prd@3");
    expect(update.content).toContain("- 关联需求：REQ-0241、REQ-0300");
    expect(update.content).toContain("- 来源知识条目：BR-001、BP-001、OQ-001、BR-002");
    expect(update.content).toContain("- 文档类型：4A 架构");

    // Re-applying replaces the managed block instead of duplicating it.
    const second = buildArchitectureUpdateContent({
      existingContent: update.content,
      context,
      changes: changes.items,
      upstreamRevision: nextUpstream,
    });
    const chapterMarkers = second.content.match(/<!-- 4a:change chapter=application/g) ?? [];
    expect(chapterMarkers).toHaveLength(1);
    expect(second.content).toContain("人工确认的业务现状：门店补货由店长发起。");

    // No changes → unchanged draft, no overwrite.
    const none = buildArchitectureUpdateContent({
      existingContent: EXISTING_BASELINE,
      context,
      changes: [],
      upstreamRevision: nextUpstream,
    });
    expect(none.changed).toBe(false);
    expect(none.content).toBe(EXISTING_BASELINE);

    // Chapter parsing still reports all four chapters after update.
    expect(parseArchitectureChapters(update.content).filter((chapter) => chapter.present)).toHaveLength(4);
  });

  it("suggests knowledge / OQ write-backs and only writes on human confirmation", () => {
    const sourceCatalog = catalog({ prdRevision: 3 });
    const params = defaultArchitectureParams({ relatedRequirements: ["REQ-0241"] });
    const context = assembleArchitectureContext({
      projectName: "项目一",
      catalog: sourceCatalog,
      requirements: ROWS,
      params,
    });
    const changes = detectArchitectureChanges({
      baseline: {
        docId: "doc-arch-old",
        title: "4A 架构基线 - 项目一",
        revision: 1,
        content: EXISTING_BASELINE,
      },
      catalog: sourceCatalog,
      requirements: [ROWS[0]!],
      impacts: [
        {
          requirementId: "REQ-0241",
          changed: true,
          conclusion: "补货审批影响应用架构",
          targetChapters: ["应用架构"],
        },
      ],
    });
    const suggestions = buildArchitectureWritebackSuggestions({
      changes,
      context,
      catalog: sourceCatalog,
      baselineDocId: "doc-arch-old",
      assistantText: "建议回写：产品原则|移动端优先补货|补货审批需支持移动端|4A 架构基线维护",
    });
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.some((item) => item.kind === "oq" && item.title.includes("REQ-0241"))).toBe(
      true,
    );
    expect(suggestions.some((item) => item.title === "移动端优先补货")).toBe(true);
    // Existing unconfirmed entry gets a source-only update, not an overwrite.
    const pendingUpdate = suggestions.find((item) => item.entryId === "BP-001");
    expect(pendingUpdate?.existingStatus).toBe("待确认");
    expect(pendingUpdate?.conflict).toBe(false);
    expect(pendingUpdate?.source).toContain("4A 架构基线：doc-arch-old");
    for (const suggestion of suggestions) {
      expect(suggestion.docId).toBeTruthy();
      expect(suggestion.source.length).toBeGreaterThan(0);
    }

    const docContent = [
      "# 业务规则",
      "",
      "### BR-001 补货上限",
      "- 标题：补货上限",
      "- 内容：单次补货不超过 100 件",
      "- 来源：素材：M-001",
      "- 关联需求：REQ-0241",
      "- 状态：已确认",
      "",
    ].join("\n");
    const newSuggestion = suggestions.find(
      (item) => item.existingStatus === null && item.kind === "new",
    )!;
    const written = applyArchitectureWriteback({
      suggestion: newSuggestion,
      currentContent: docContent,
    });
    expect(written).toContain(`### ${newSuggestion.entryId}`);
    expect(written).toContain("- 状态：待确认");
    expect(written).toContain(newSuggestion.source.split("；")[0] ?? "");
    // Original confirmed entry untouched.
    expect(written).toContain("### BR-001 补货上限");
    expect(written).toContain("- 状态：已确认");

    // Conflicting change against an existing confirmed entry is flagged.
    const confirmedEntry = {
      ...newSuggestion,
      entryId: "BR-001",
      title: "补货上限（新）",
      content: "单次补货不超过 200 件",
      existingStatus: "已确认",
      kind: "update" as const,
    };
    const conflictList = buildArchitectureWritebackSuggestions({
      changes,
      context,
      catalog: sourceCatalog,
      baselineDocId: "doc-arch-old",
      assistantText: "建议回写：业务规则|补货上限（新）|单次补货不超过 200 件|4A 架构基线维护",
    });
    expect(conflictList.some((item) => item.existingStatus === null)).toBe(true);
    const appliedConfirmed = applyArchitectureWriteback({
      suggestion: confirmedEntry,
      currentContent: docContent,
    });
    expect(appliedConfirmed).toContain("- 内容：单次补货不超过 200 件");
    expect(appliedConfirmed).toContain("- 状态：已确认");
  });

  it("exposes baseline docs from the catalog in newest-first order", () => {
    const sourceCatalog = parseDocsCatalog({
      ...catalogRaw(),
      stage_docs: [
        ...catalogRaw().stage_docs,
        {
          doc_id: "doc-arch-new",
          doc_title: "4A 架构基线 - 项目一 v2",
          revision: 3,
          category: "4A 架构",
          project: "项目一",
          related_requirements: ["REQ-0241"],
          version_note: "待审 · v2",
          source_knowledge_ids: ["BR-001"],
        },
      ],
    })!;
    const docs = architectureBaselineDocsFromCatalog(sourceCatalog);
    expect(docs.map((doc) => doc.docId)).toEqual(["doc-arch-new", "doc-arch-old"]);
    expect(docs.every((doc) => doc.category === "4A 架构")).toBe(true);
  });
});
