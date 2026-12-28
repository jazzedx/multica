// @vitest-environment node

import { describe, expect, it } from "vitest";
import { RESEARCH_COPY } from "./copy";
import {
  MATERIAL_READONLY_LABEL,
  MATERIAL_READONLY_VALUE,
  RESEARCH_DOMAINS,
  allocateDraftEntries,
  allocateDraftEntriesForMaterials,
  appendMaterialAttachment,
  appendSearchableText,
  applyMaterialMeta,
  applyMaterialParagraphMeta,
  applyMaterialSelection,
  assistantTraceComment,
  buildDraftConflictDiff,
  buildEntryConflictDiff,
  buildConfirmationMarkdown,
  buildNewGapOpenQuestion,
  buildSuggestedQuestionOpenQuestion,
  buildUpdatedGapOpenQuestion,
  candidateDestination,
  candidateInitialStatus,
  categoryForEntry,
  formatMaterialParagraphMetaLine,
  parseMaterialParagraphMeta,
  constraintMetaForEntry,
  deriveMaterialName,
  domainEntries,
  domainForCategoryKey,
  entryBodyText,
  entryEvidenceQuote,
  entryReviewState,
  entrySourceAnchor,
  entrySourceCapsule,
  evidenceForEntry,
  filterResearchMaterials,
  flowStepsForEntry,
  hasKnowledgeEntry,
  hasResolvableMaterialAttachment,
  isLockedEntry,
  isMaterialExtracted,
  isAutoExtractableAttachment,
  isOfficeDocumentAttachment,
  isOpenQuestion,
  isPlainTextAttachment,
  parseAttachmentTextResult,
  parseMaterialSearchableText,
  isRevisionConflict,
  isPendingEntry,
  isPendingMaterial,
  knowledgeBaseSummary,
  knowledgeLinkedToMaterial,
  materialAttachmentHref,
  materialAttachmentId,
  materialDisplayName,
  materialHasExtractionSource,
  materialSourceAnchor,
  nextKnowledgeId,
  nextMaterialId,
  openQuestions,
  orderEntriesPendingFirst,
  parseConfirmationSheetResult,
  parseKnowledgeBase,
  parseKnowledgeBaseChanges,
  parseKnowledgeDraftReply,
  parseGapQuestionsReply,
  parseMaterialAttachments,
  parseModuleContent,
  parseProjectImportReply,
  parseProjectResourcesResponse,
  parseResearchAssistantReply,
  parseStoredDraftEntries,
  parseWorkbenchAssistantReply,
  researchDraftStorageKey,
  serializeDraftEntries,
  resolveGapQuestionWriteTarget,
  resolveResearchContext,
  chunkMaterialIds,
  suggestedQuestionKey,
  renderKnowledgeEntry,
  renderMaterialDoc,
  replaceMaterialSearchableText,
  researchEntryChangeKind,
  researchStats,
  ruleTripleForEntry,
  shouldCollapseEntryBody,
  splitIdField,
  toggleMaterialSelection,
  upsertKnowledgeEntry,
  type EntryChangeInfo,
  type GapQuestion,
  type KnowledgeBaseEntry,
} from "./model";

const RAW_CATALOG = {
  project_id: "p1",
  project_name: "项目一",
  root_folder_title: "项目知识库",
  exists: true,
  tree: {
    root_folder: { id: "f-root", title: "项目知识库", exists: true },
    project_folder: { id: "f-project", title: "项目一 (p1)", parent_id: "f-root", exists: true },
    folders: {
      materials: { id: "f-materials", title: "01 原始素材", parent_id: "f-project", exists: true },
      knowledge: { id: "f-knowledge", title: "02 业务知识", parent_id: "f-project", exists: true },
      stages: { id: "f-stages", title: "03 阶段文档", parent_id: "f-project", exists: true },
      archive: { id: "f-archive", title: "04 复盘归档", parent_id: "f-project", exists: true },
    },
    index_doc: { id: "d-index", title: "00 项目知识索引", revision: 2 },
  },
  materials: [
    {
      doc_id: "d-mat-1",
      doc_title: "MAT-001 客户访谈",
      revision: 3,
      material_id: "MAT-001",
      name: "客户访谈",
      material_type: "访谈纪要",
      source: "客户现场",
      collected_at: "2026-12-01",
      related_requirements: ["MULT-1"],
      status: "已处理",
      searchable_text: "客户希望支持导出。",
      attachments: [{ name: "访谈.pdf", url: "https://files/1" }],
      issues: [],
    },
  ],
  knowledge: [
    {
      key: "business_rule",
      title: "业务规则",
      prefix: "BR",
      documents: [{ id: "d-br", title: "业务规则", revision: 4, folder_id: "f-knowledge" }],
      entries: [
        {
          id: "BR-001",
          title: "退款时限",
          content: "7 天内可退款",
          condition: "已支付",
          action: "自动退款",
          exception: "超期人工审核",
          constraint_category: "合规",
          constraint_impact: "高",
          confirmed_by: "张三",
          confirmed_at: "2026-12-17T10:00:00Z",
          confirmed_revision: 4,
          source: "MAT-001",
          related_requirements: ["MULT-1"],
          status: "已确认",
          source_material_ids: ["MAT-001"],
          line: 3,
          issues: [],
        },
      ],
    },
    {
      key: "open_question",
      title: "待确认问题",
      prefix: "OQ",
      documents: [{ id: "d-oq", title: "待确认问题", revision: 1 }],
      entries: [
        {
          id: "OQ-001",
          title: "发票规则",
          content: "电子发票待确认",
          source: "客户访谈",
          related_requirements: [],
          status: "待确认",
          line: 3,
          issues: [],
        },
        {
          id: "OQ-002",
          title: "旧问题",
          content: "已废弃",
          source: "客户访谈",
          related_requirements: [],
          status: "已废弃",
          line: 9,
          issues: [],
        },
      ],
    },
  ],
  archive_docs: [
    { id: "d-archive-biz", title: "需求一 业务知识归档", revision: 1, folder_id: "f-archive" },
    { id: "d-archive-eng", title: "需求一 工程实践归档", revision: 1, folder_id: "f-archive" },
  ],
  validation_issues: [{ scope: "knowledge", doc_id: "d-br", entry_id: "BR-001", message: "提示" }],
};

describe("parseKnowledgeBase", () => {
  it("projects the server catalog into the workbench shape", () => {
    const catalog = parseKnowledgeBase(RAW_CATALOG);
    expect(catalog).not.toBeNull();
    expect(catalog?.projectId).toBe("p1");
    expect(catalog?.tree.folders.materials.id).toBe("f-materials");
    expect(catalog?.tree.indexDoc?.title).toBe("00 项目知识索引");
    expect(catalog?.materials[0]?.materialId).toBe("MAT-001");
    expect(catalog?.materials[0]?.relatedRequirements).toEqual(["MULT-1"]);
    expect(catalog?.knowledge[0]?.documents[0]?.id).toBe("d-br");
    expect(catalog?.knowledge[0]?.entries[0]?.status).toBe("已确认");
    expect(catalog?.knowledge[0]?.entries[0]?.condition).toBe("已支付");
    expect(catalog?.knowledge[0]?.entries[0]?.confirmedBy).toBe("张三");
    expect(catalog?.knowledge[0]?.entries[0]?.confirmedRevision).toBe(4);
    expect(catalog?.materials[0]?.attachments).toEqual([{ name: "访谈.pdf", url: "https://files/1" }]);
    expect(catalog?.archiveDocs.map((doc) => doc.id)).toEqual(["d-archive-biz", "d-archive-eng"]);
    expect(catalog?.archiveDocs[0]?.folderId).toBe("f-archive");
    expect(catalog?.validationIssues).toHaveLength(1);
  });

  it("does not treat the generated placeholder comment as searchable text", () => {
    const raw = structuredClone(RAW_CATALOG);
    raw.materials[0]!.searchable_text =
      "<!-- 补充人或智能体提炼的可检索文本（摘要、转写、表格文本等）；原始文件作为附件上传 -->";
    const catalog = parseKnowledgeBase(raw);
    expect(catalog?.materials[0]?.searchableText).toBe("");
  });

  it("reads the optional conflict note and leaves it empty when absent", () => {
    const withoutConflict = structuredClone(RAW_CATALOG);
    expect(parseKnowledgeBase(withoutConflict)?.knowledge[0]?.entries[0]?.conflict).toBe("");
    const withConflict = {
      ...structuredClone(RAW_CATALOG),
      knowledge: [
        {
          ...RAW_CATALOG.knowledge[0],
          entries: [
            { ...RAW_CATALOG.knowledge[0]!.entries[0]!, conflict: "新来源称 14 天内可退款" },
          ],
        },
      ],
    };
    expect(parseKnowledgeBase(withConflict)?.knowledge[0]?.entries[0]?.conflict).toBe("新来源称 14 天内可退款");
  });

  it("fills safe defaults for malformed or partial bodies", () => {
    expect(parseKnowledgeBase(null)).toBeNull();
    expect(parseKnowledgeBase("oops")).toBeNull();
    const catalog = parseKnowledgeBase({ exists: false });
    expect(catalog?.exists).toBe(false);
    expect(catalog?.materials).toEqual([]);
    expect(catalog?.knowledge).toEqual([]);
    expect(catalog?.archiveDocs).toEqual([]);
    expect(catalog?.tree.folders.materials.exists).toBe(false);
    expect(catalog?.tree.folders.materials.title).toBe("01 原始素材");
  });
});

describe("ids and documents", () => {
  it("allocates the next MAT and knowledge ids", () => {
    expect(nextMaterialId([{ materialId: "MAT-001", docTitle: "MAT-001 访谈" }, { materialId: "MAT-009", docTitle: "" }])).toBe("MAT-010");
    expect(nextMaterialId([])).toBe("MAT-001");
    expect(nextKnowledgeId("BR", ["BR-001", "BR-009", "OQ-005"])).toBe("BR-010");
    expect(nextKnowledgeId("OQ", [])).toBe("OQ-001");
  });

  it("renders a material doc with the required metadata fields and body", () => {
    const content = renderMaterialDoc({
      materialId: "MAT-001",
      name: "客户访谈",
      materialType: "访谈纪要",
      source: "客户现场",
      collectedAt: "2026-12-01",
      relatedRequirements: ["MULT-1"],
      status: "待处理",
      searchableText: "客户希望支持导出。",
    });
    expect(content).toContain("- 素材类型：访谈纪要");
    expect(content).toContain("- 来源：客户现场");
    expect(content).toContain("- 采集时间：2026-12-01");
    expect(content).toContain("- 关联需求：MULT-1");
    expect(content).toContain("- 处理状态：待处理");
    expect(content).toContain("## 可检索文本\n\n客户希望支持导出。");
  });

  it("writes 无 for an empty 关联需求 list", () => {
    const content = renderMaterialDoc({
      materialId: "MAT-001",
      name: "无关联",
      materialType: "其他",
      source: "内部",
      collectedAt: "2026-12-01",
      relatedRequirements: [],
      status: "待处理",
      searchableText: "",
    });
    expect(content).toContain("- 关联需求：无");
    expect(splitIdField("MULT-1、MULT-2, MULT-3")).toEqual(["MULT-1", "MULT-2", "MULT-3"]);
  });

  it("upserts a knowledge entry while preserving prose and other entries", () => {
    const base = "# 业务规则\n\n说明文字。\n\n### BR-001 退款时限\n- 标题：退款时限\n- 内容：7 天\n- 来源：MAT-001\n- 关联需求：无\n- 状态：待确认\n\n### BR-002 停用规则\n- 标题：停用规则\n- 内容：旧\n- 来源：MAT-002\n- 关联需求：无\n- 状态：待确认\n";
    expect(hasKnowledgeEntry(base, "BR-001")).toBe(true);
    expect(hasKnowledgeEntry(base, "BR-003")).toBe(false);

    const edited = upsertKnowledgeEntry(base, {
      id: "BR-001",
      title: "退款时限",
      content: "14 天",
      source: "MAT-001",
      relatedRequirements: [],
      status: "已确认",
    });
    expect(edited).toContain("# 业务规则\n\n说明文字。");
    expect(edited).toContain("- 内容：14 天");
    expect(edited).toContain("- 状态：已确认");
    expect(edited).toContain("### BR-002 停用规则");
    expect((edited.match(/### BR-001/g) ?? []).length).toBe(1);
    expect((edited.match(/### BR-002/g) ?? []).length).toBe(1);

    const appended = upsertKnowledgeEntry(base, {
      id: "BR-003",
      title: "新增规则",
      content: "内容",
      source: "MAT-003",
      relatedRequirements: ["MULT-2"],
      status: "待确认",
    });
    expect(appended).toContain("### BR-003 新增规则");
    expect(appended).toContain("- 关联需求：MULT-2");
    expect(appended.indexOf("### BR-003")).toBeGreaterThan(appended.indexOf("### BR-002"));
  });

  it("renders a knowledge entry with all five fields", () => {
    const rendered = renderKnowledgeEntry({
      id: "OQ-001",
      title: "发票规则",
      content: "是否支持电子发票",
      source: "MAT-001",
      relatedRequirements: [],
      status: "待确认",
    });
    expect(rendered).toBe(
      [
        "### OQ-001 发票规则",
        "- 标题：发票规则",
        "- 内容：是否支持电子发票",
        "- 来源：MAT-001",
        "- 关联需求：无",
        "- 状态：待确认",
      ].join("\n"),
    );
  });

  it("renders optional structured and confirmation fields, and parses sheet results", () => {
    const rendered = renderKnowledgeEntry({
      id: "BR-001",
      title: "退款规则",
      content: "7 天内可退款",
      condition: "已支付",
      action: "自动退款",
      exception: "超期人工审核",
      constraintCategory: "合规",
      constraintImpact: "高",
      arbitration: "保留旧版",
      confirmedBy: "张三",
      confirmedAt: "2026-12-17T10:00:00Z",
      confirmedRevision: 4,
      source: "MAT-001",
      relatedRequirements: [],
      status: "已确认",
    });
    expect(rendered).toContain("- 条件：已支付");
    expect(rendered).toContain("- 动作：自动退款");
    expect(rendered).toContain("- 例外：超期人工审核");
    expect(rendered).toContain("- 约束类别：合规");
    expect(rendered).toContain("- 影响：高");
    expect(rendered).toContain("- 裁决：保留旧版");
    expect(rendered).toContain("- 确认人：张三");
    expect(rendered).toContain("- 确认版本：4");

    const changes = parseKnowledgeBaseChanges({
      project_id: "p1",
      entries: {
        "BR-001": {
          change: "revised",
          doc_id: "d-br",
          revision: 5,
          version_number: 5,
          previous_version: 4,
          changed_fields: ["content", "condition"],
        },
        bad: { change: "weird" },
      },
    });
    expect(changes?.entries["BR-001"]?.change).toBe("revised");
    expect(changes?.entries["BR-001"]?.changedFields).toEqual(["content", "condition"]);
    expect(changes?.entries["bad"]).toBeUndefined();
    expect(parseKnowledgeBaseChanges(null)).toBeNull();

    expect(
      parseConfirmationSheetResult({
        doc: { id: "d-sheet", title: "项目一 调研确认单" },
        created: true,
        updated: false,
        entry_count: 2,
      }),
    ).toEqual({
      docId: "d-sheet",
      docTitle: "项目一 调研确认单",
      created: true,
      updated: false,
      entryCount: 2,
    });
    expect(parseConfirmationSheetResult({})).toBeNull();
  });

  it("replaces the searchable text section and keeps later sections", () => {
    const base = "- 素材类型：访谈纪要\n\n## 可检索文本\n\n旧正文\n\n## 附件\n\n- [a.pdf](https://files/a.pdf)\n";
    const updated = replaceMaterialSearchableText(base, "新正文\n第二行");
    expect(updated).toContain("## 可检索文本\n\n新正文\n第二行");
    expect(updated).toContain("## 附件\n\n- [a.pdf](https://files/a.pdf)");
    expect(updated).not.toContain("旧正文");
  });

  it("appends and parses material attachments", () => {
    const withOne = appendMaterialAttachment("## 可检索文本\n\n正文\n", { name: "访谈.pdf", url: "https://files/1" });
    expect(withOne).toContain("## 附件\n\n- [访谈.pdf](https://files/1)");
    const withTwo = appendMaterialAttachment(withOne, { name: "截图.png", url: "https://files/2" });
    expect(parseMaterialAttachments(withTwo)).toEqual([
      { name: "访谈.pdf", url: "https://files/1" },
      { name: "截图.png", url: "https://files/2" },
    ]);
    expect(parseMaterialAttachments("## 可检索文本\n\n正文\n")).toEqual([]);
  });
});

describe("material paragraph metadata and readonly contract", () => {
  it("parses paragraph metadata tolerantly and defaults legacy payloads to readonly", () => {
    const legacy = parseKnowledgeBase({
      ...RAW_CATALOG,
      materials: [
        {
          ...RAW_CATALOG.materials[0]!,
          paragraph_meta: undefined,
          original_readonly: undefined,
        },
      ],
    })!;
    expect(legacy.materials[0]!.paragraphMeta).toEqual([]);
    expect(legacy.materials[0]!.originalReadonly).toBe(true);

    const catalog = parseKnowledgeBase({
      ...RAW_CATALOG,
      materials: [
        {
          ...RAW_CATALOG.materials[0]!,
          paragraph_meta: [
            {
              anchor: "P-01",
              source: "客户现场访谈",
              collected_at: "2026-12-19 14:00",
              speaker: "王磊",
              role: "仓库主管",
              position: "第 8 段",
            },
            { anchor: "p-01", source: "重复锚点" },
            { anchor: "bad-anchor", source: "无效" },
            "not-an-object",
          ],
          original_readonly: false,
        },
      ],
    })!;
    expect(catalog.materials[0]!.paragraphMeta).toEqual([
      {
        anchor: "p-01",
        source: "客户现场访谈",
        collectedAt: "2026-12-19 14:00",
        speaker: "王磊",
        role: "仓库主管",
        position: "第 8 段",
      },
    ]);
    expect(catalog.materials[0]!.originalReadonly).toBe(false);
    expect(parseMaterialParagraphMeta({ anchor: "p-01" })).toEqual([]);
  });

  it("renders and patches readonly and paragraph metadata lines without touching the body", () => {
    const meta = [
      {
        anchor: "p-02",
        source: "客户现场访谈",
        collectedAt: "2026-12-19 14:00",
        speaker: "王磊",
        role: "仓库主管",
        position: "第 8 段 · §2.1",
      },
      { anchor: "p-01", source: "加急；来源=重复", position: "第 1 段" },
    ];
    const content = renderMaterialDoc({
      materialId: "MAT-001",
      name: "访谈",
      materialType: "访谈纪要",
      source: "客户现场",
      collectedAt: "2026-12-20",
      relatedRequirements: [],
      status: "待处理",
      searchableText: "张明：库存盘点。",
      paragraphMeta: meta,
    });
    expect(content).toContain(`- ${MATERIAL_READONLY_LABEL}：${MATERIAL_READONLY_VALUE}`);
    expect(content).toContain("- 段落元信息：p-01 来源=加急，来源=重复；位置=第 1 段");
    expect(content).toContain(
      "- 段落元信息：p-02 来源=客户现场访谈；时间=2026-12-19 14:00；发言人=王磊；角色=仓库主管；位置=第 8 段 · §2.1",
    );
    expect(formatMaterialParagraphMetaLine(meta[1]!)).toBe(
      "- 段落元信息：p-01 来源=加急，来源=重复；位置=第 1 段",
    );
    const legacyRendered = renderMaterialDoc({
      materialId: "MAT-001",
      name: "访谈",
      materialType: "访谈纪要",
      source: "客户现场",
      collectedAt: "2026-12-20",
      relatedRequirements: [],
      status: "待处理",
      searchableText: "正文",
      originalReadonly: false,
    });
    expect(legacyRendered).not.toContain("原文只读");

    const withBody = `${content}\n## 附件\n\n- [a.pdf](https://files/a.pdf)\n`;
    const updated = applyMaterialParagraphMeta(withBody, [
      { anchor: "p-03", source: "补录" },
    ]);
    expect(updated).toContain("- 段落元信息：p-03 来源=补录");
    expect(updated).not.toContain("- 段落元信息：p-02");
    expect(updated).toContain("## 可检索文本\n\n张明：库存盘点。");
    expect(updated).toContain("- [a.pdf](https://files/a.pdf)");
    const [header] = updated.split("## 可检索文本\n");
    expect(header).toContain("- 段落元信息：p-03 来源=补录");
    expect(header).not.toContain("- 段落元信息：p-02");

    const cleaned = applyMaterialParagraphMeta(updated, []);
    expect(cleaned).not.toContain("段落元信息");
    expect(cleaned).toContain("## 可检索文本\n\n张明：库存盘点。");

    const patched = applyMaterialMeta(
      "- 素材类型：访谈纪要\n\n## 可检索文本\n\n正文\n",
      { originalReadonly: true },
    );
    expect(patched).toContain("- 原文只读：是");
    const cleared = applyMaterialMeta(patched, { originalReadonly: false });
    expect(cleared).not.toContain("原文只读");
    expect(cleared).toContain("## 可检索文本\n\n正文");
  });

  it("keeps = inside written values and leaves server-parsed metadata intact", () => {
    expect(
      formatMaterialParagraphMetaLine({
        anchor: "p-01",
        source: "甲；乙",
        collectedAt: "2026-12-19 14:00",
        speaker: "张=三",
        role: "a;b",
        position: "第 8 段 · §2.1＝A",
      }),
    ).toBe(
      "- 段落元信息：p-01 来源=甲，乙；时间=2026-12-19 14:00；发言人=张=三；角色=a，b；位置=第 8 段 · §2.1＝A",
    );
    expect(
      parseMaterialParagraphMeta([
        {
          anchor: "p-01",
          source: "甲=乙；丙",
          collected_at: "2026-12-19=14:00",
          speaker: "张=三",
          role: "r;s",
          position: "第 8 段 · §2.1＝A，B",
        },
      ]),
    ).toEqual([
      {
        anchor: "p-01",
        source: "甲=乙；丙",
        collectedAt: "2026-12-19=14:00",
        speaker: "张=三",
        role: "r;s",
        position: "第 8 段 · §2.1＝A，B",
      },
    ]);
  });

  it("links knowledge entries through evidence references once", () => {
    const withRefs = parseKnowledgeBase({
      ...RAW_CATALOG,
      knowledge: [
        {
          ...RAW_CATALOG.knowledge[0]!,
          entries: [
            ...RAW_CATALOG.knowledge[0]!.entries,
            {
              id: "BR-002",
              title: "证据反链",
              content: "依据材料段落",
              source: "访谈记录",
              related_requirements: [],
              status: "待确认",
              evidence_refs: ["mat-001#p-01"],
              line: 8,
              issues: [],
            },
          ],
        },
      ],
    })!;
    const linked = knowledgeLinkedToMaterial(withRefs, "MAT-001");
    expect(linked.map((entry) => entry.id)).toEqual(["BR-001", "BR-002"]);
  });
});

describe("knowledge projections", () => {
  const catalog = parseKnowledgeBase(RAW_CATALOG)!;

  it("summarizes materials, entries and open questions", () => {
    expect(knowledgeBaseSummary(catalog)).toEqual({
      materials: 1,
      knowledgeEntries: 3,
      pendingOpenQuestions: 1,
      openQuestions: 1,
    });
    expect(knowledgeBaseSummary(null)).toEqual({
      materials: 0,
      knowledgeEntries: 0,
      pendingOpenQuestions: 0,
      openQuestions: 0,
    });
  });

  it("lists pending open questions only, pending first", () => {
    const questions = openQuestions(catalog);
    expect(questions.map((entry) => entry.id)).toEqual(["OQ-001"]);
    expect(isOpenQuestion({ id: "OQ-001" })).toBe(true);
    expect(isOpenQuestion({ id: "BR-001" })).toBe(false);
  });

  it("links knowledge entries back to the named material", () => {
    const linked = knowledgeLinkedToMaterial(catalog, "MAT-001");
    expect(linked.map((entry) => entry.id)).toEqual(["BR-001"]);
    expect(categoryForEntry(catalog, "OQ-001")?.key).toBe("open_question");
    expect(categoryForEntry(catalog, "BR-001")?.key).toBe("business_rule");
  });

  it("formats the trace comment and picks the candidate initial column", () => {
    expect(assistantTraceComment(" 退款多久？ ", "7 天")).toContain("问：退款多久？\n答：7 天");
    expect(candidateInitialStatus(["station_1", "station_2"])).toBe("station_1");
    expect(candidateInitialStatus(["started_2", "started_3", "prd"])).toBe("todo");
    expect(candidateInitialStatus(["started_2", "started_3", "prd"], true)).toBe("backlog");
    expect(candidateInitialStatus(["station_1", "station_2"], true)).toBe("station_1");
    expect(candidateInitialStatus([])).toBe("backlog");
  });

  it("derives candidate creation destination options from the bound workflow", () => {
    const fallback = candidateDestination(null);
    expect(fallback.options.map((option) => option.status)).toEqual(["backlog"]);
    expect(fallback.defaultStatus).toBe("backlog");
    expect(fallback.selectable).toBe(false);
    expect(fallback.todoHandsOff).toBe(false);

    const station1 = candidateDestination({
      steps: [{ status_key: "station_1" }, { status_key: "station_2" }],
    });
    expect(station1.options.map((option) => option.status)).toEqual(["station_1"]);
    expect(station1.defaultStatus).toBe("station_1");
    expect(station1.selectable).toBe(false);
    expect(station1.options[0]?.label).toBe(RESEARCH_COPY.candidateDestinationStation1Label);

    const pooled = candidateDestination({
      steps: [
        { status_key: "backlog" },
        { status_key: "todo", handler: { type: "agent" } },
        { status_key: "in_progress" },
        { status_key: "done" },
      ],
    });
    expect(pooled.options.map((option) => option.status)).toEqual(["backlog", "todo"]);
    expect(pooled.options.map((option) => option.label)).toEqual([
      RESEARCH_COPY.candidateDestinationBacklogLabel,
      RESEARCH_COPY.candidateDestinationTodoLabel,
    ]);
    expect(pooled.options[0]?.hint).toBe(RESEARCH_COPY.candidateDestinationBacklogHint);
    expect(pooled.options[1]?.hint).toBe(RESEARCH_COPY.candidateDestinationTodoHint);
    expect(pooled.defaultStatus).toBe("backlog");
    expect(pooled.selectable).toBe(true);
    expect(pooled.todoHandsOff).toBe(true);

    const pooledWithoutHandler = candidateDestination({
      steps: [
        { status_key: "backlog" },
        { status_key: "todo", handler: { type: "none" } },
        { status_key: "done" },
      ],
    });
    expect(pooledWithoutHandler.todoHandsOff).toBe(false);
    expect(pooledWithoutHandler.options[1]?.hint).toBe(
      RESEARCH_COPY.candidateDestinationTodoNoHandoffHint,
    );

    const backlogOnly = candidateDestination({
      steps: [{ status_key: "backlog" }, { status_key: "in_progress" }, { status_key: "done" }],
    });
    expect(backlogOnly.options.map((option) => option.status)).toEqual(["backlog"]);
    expect(backlogOnly.selectable).toBe(false);

    const todoOnly = candidateDestination({
      steps: [{ status_key: "started_2" }, { status_key: "todo" }, { status_key: "done" }],
    });
    expect(todoOnly.options.map((option) => option.status)).toEqual(["todo"]);
    expect(todoOnly.defaultStatus).toBe("todo");
    expect(todoOnly.selectable).toBe(false);

    const empty = candidateDestination({ steps: [] });
    expect(empty.options.map((option) => option.status)).toEqual(["backlog"]);
    expect(empty.defaultStatus).toBe("backlog");
  });

  it("rewrites legacy local upload links to the authenticated attachment endpoint", () => {
    const id = "01a283ba-e352-7a2c-b0f8-a71de7a7eb1b";
    expect(
      materialAttachmentHref(`/uploads/workspaces/33d1c03c-025f-401d-a1fe-5334bca7ce50/${id}.md`),
    ).toBe(`/api/attachments/${id}/download`);
    expect(materialAttachmentHref(`/api/attachments/${id}/download`)).toBe(`/api/attachments/${id}/download`);
    expect(materialAttachmentHref("https://files.example.test/a.pdf")).toBe("https://files.example.test/a.pdf");
  });
});

describe("research workbench presentation helpers", () => {
  const catalog = parseKnowledgeBase(RAW_CATALOG)!;
  const baseEntry = {
    id: "BR-100",
    title: "示例",
    content: "示例内容",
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
    source: "MAT-001",
    relatedRequirements: [],
    status: "待确认",
    sourceDocIds: [],
    sourceMaterialIds: [],
    line: 1,
    issues: [],
  };

  const change = (value: EntryChangeInfo["change"]): EntryChangeInfo => ({
    change: value,
    docId: "d-br",
    revision: 4,
    versionNumber: 4,
    previousVersion: 3,
    changedFields: [],
  });

  it("maps the six backend categories into the view-only domains with an 其他 catch-all", () => {
    expect(RESEARCH_DOMAINS.map((domain) => domain.key)).toEqual(["mod", "flow", "rule", "const", "other"]);
    expect(domainForCategoryKey("business_term")).toBe("mod");
    expect(domainForCategoryKey("role_responsibility")).toBe("mod");
    expect(domainForCategoryKey("business_process")).toBe("flow");
    expect(domainForCategoryKey("business_rule")).toBe("rule");
    expect(domainForCategoryKey("pain_goal")).toBe("const");
    expect(domainForCategoryKey("open_question")).toBe("other");
    expect(domainForCategoryKey("unknown_category")).toBe("other");

    expect(domainEntries(catalog, "rule").map((row) => row.entry.id)).toEqual(["BR-001"]);
    expect(domainEntries(catalog, "mod")).toEqual([]);
    expect(domainEntries(catalog, "other").map((row) => row.entry.id)).toEqual(["OQ-001", "OQ-002"]);
    expect(domainEntries(null, "rule")).toEqual([]);
    expect(domainEntries(null, "other")).toEqual([]);
  });

  it("summarizes capsule counts and lock state", () => {
    expect(researchStats(catalog)).toEqual({
      modules: 0,
      flows: 0,
      rules: 1,
      conflicts: 0,
      materials: 1,
      locked: 1,
    });
    expect(researchStats(catalog, { "OQ-001": change("conflict") })).toEqual({
      modules: 0,
      flows: 0,
      rules: 1,
      conflicts: 1,
      materials: 1,
      locked: 1,
    });
    expect(researchStats(null)).toEqual({
      modules: 0,
      flows: 0,
      rules: 0,
      conflicts: 0,
      materials: 0,
      locked: 0,
    });
    expect(isLockedEntry(catalog.knowledge[0]!.entries[0]!)).toBe(true);
    expect(isLockedEntry({ ...baseEntry, status: "待确认" })).toBe(false);
  });

  it("reads persisted rule fields without guessing from prose", () => {
    const structured = ruleTripleForEntry({ condition: "7 天内", action: "自动退款", exception: "超期人工审核" });
    expect(structured).toEqual({
      condition: ["7 天内"],
      action: ["自动退款"],
      exception: ["超期人工审核"],
      structured: true,
    });
    const plain = ruleTripleForEntry({ condition: "", action: "", exception: "" });
    expect(plain.structured).toBe(false);
    expect(plain.action).toEqual([]);
  });

  it("reads persisted flow steps and exception branches", () => {
    expect(flowStepsForEntry({ flowSteps: "提交申请 → 主管审核 → 财务打款", flowException: "" })).toEqual({
      main: ["提交申请", "主管审核", "财务打款"],
      exception: [],
    });
    expect(flowStepsForEntry({ flowSteps: "提交申请\n主管审核", flowException: "超时自动退回" })).toEqual({
      main: ["提交申请", "主管审核"],
      exception: ["超时自动退回"],
    });
  });

  it("derives material names and hides the legacy placeholder", () => {
    expect(deriveMaterialName({ materialId: "MAT-002", note: "门店每周一补货。第二句" })).toBe("门店每周一补货");
    expect(deriveMaterialName({ materialId: "MAT-002", note: `${"长".repeat(40)}` })).toBe("长".repeat(24));
    expect(deriveMaterialName({ materialId: "MAT-002", title: "门店补货规则", note: "其他内容" })).toBe(
      "门店补货规则",
    );
    expect(
      deriveMaterialName({
        materialId: "MAT-002",
        note: "正文",
        fileNames: ["现场录音.mp3"],
        preferFileName: true,
      }),
    ).toBe("现场录音");
    expect(deriveMaterialName({ materialId: "MAT-002", note: "" })).toBe("随手记 MAT-002");
    expect(
      materialDisplayName({ materialId: "MAT-001", name: "未命名素材", docTitle: "MAT-001 未命名素材" }),
    ).toBe("MAT-001");
    expect(materialDisplayName({ materialId: "MAT-001", name: "", docTitle: "MAT-001 客户访谈" })).toBe(
      "客户访谈",
    );
    expect(materialDisplayName({ materialId: "MAT-001", name: "客户回访", docTitle: "MAT-001 未命名素材" })).toBe(
      "客户回访",
    );
  });

  it("matches entry content against source material text for evidence highlighting", () => {
    const catalog = parseKnowledgeBase(RAW_CATALOG)!;
    const br = catalog.knowledge[0]!.entries[0]!;
    expect(entryEvidenceQuote(catalog, { ...br, content: "客户希望支持导出" })).toEqual({
      materialId: "MAT-001",
      quote: "客户希望支持导出",
    });
    expect(entryEvidenceQuote(catalog, { ...br, content: "完全不在原文中的结论" })).toBeNull();
    expect(entryEvidenceQuote(catalog, { ...br, content: "客户希望支持导出。7 天内可退款" })).toEqual({
      materialId: "MAT-001",
      quote: "客户希望支持导出",
    });
  });

  it("finds supporting materials by cited id or name", () => {
    const br = catalog.knowledge[0]!.entries[0]!;
    expect(evidenceForEntry(catalog, br).map((material) => material.materialId)).toEqual(["MAT-001"]);
    expect(evidenceForEntry(null, br)).toEqual([]);
    expect(evidenceForEntry(catalog, { ...baseEntry, source: "客户访谈" })).toEqual([]);
  });

  it("classifies entries from doc-version change history and only flags real conflicts", () => {
    const br = catalog.knowledge[0]!.entries[0]!;
    const oq = catalog.knowledge[1]!.entries[0]!;
    expect(researchEntryChangeKind(br, change("added"))).toBe("locked");
    // New or revised pending OQs follow their normal change kind, not conflict.
    expect(researchEntryChangeKind(oq, change("added"))).toBe("added");
    expect(researchEntryChangeKind(oq, change("revised"))).toBe("revised");
    expect(researchEntryChangeKind(oq, change("unchanged"))).toBe("stable");
    expect(researchEntryChangeKind(oq)).toBe("stable");
    // Only an explicit server conflict signal (change="conflict" or conflict=true) is conflict.
    expect(researchEntryChangeKind(oq, change("conflict"))).toBe("conflict");
    expect(researchEntryChangeKind(oq, { ...change("revised"), conflict: true })).toBe("conflict");
    expect(researchEntryChangeKind(oq, { ...change("added"), conflict: true })).toBe("conflict");
    // Field issues alone do not make an entry a conflict; the change signal stays visible.
    expect(researchEntryChangeKind({ ...baseEntry, issues: ["缺来源"] }, change("added"))).toBe("added");
    // Conflict follows the single pageState() definition: an unsettled conflict outranks 已确认.
    expect(researchEntryChangeKind({ ...baseEntry, id: "OQ-101", status: "已确认" }, change("conflict"))).toBe("conflict");
    // Once arbitration is recorded (non-deferred), the entry falls back to 已确认.
    expect(
      researchEntryChangeKind(
        { ...baseEntry, id: "OQ-101", status: "已确认", arbitration: "采用新结论" },
        change("conflict"),
      ),
    ).toBe("locked");
    expect(researchEntryChangeKind({ ...baseEntry, id: "OQ-102", status: "已废弃" }, change("conflict"))).toBe("stable");
    expect(researchEntryChangeKind({ ...baseEntry, status: "已废弃" }, change("revised"))).toBe("stable");
    expect(researchEntryChangeKind(baseEntry, change("revised"))).toBe("revised");
    expect(researchEntryChangeKind(baseEntry, change("added"))).toBe("added");
    expect(researchEntryChangeKind(baseEntry, change("unchanged"))).toBe("stable");
    expect(researchEntryChangeKind(baseEntry)).toBe("stable");
    expect(isPendingEntry({ ...baseEntry, status: "已确认" })).toBe(false);
    expect(isPendingEntry({ ...baseEntry, status: "已废弃" })).toBe(false);
    expect(isPendingEntry(baseEntry)).toBe(true);
  });

  it("keeps the conflict signal aligned with the single pageState() status rules", () => {
    const entries = [
      { ...baseEntry, id: "BR-100" },
      { ...baseEntry, id: "BR-101" },
      { ...baseEntry, id: "OQ-100" },
      { ...baseEntry, id: "BR-102", status: "已确认" },
      { ...baseEntry, id: "BR-103", status: "已废弃" },
    ];
    const changes: Record<string, EntryChangeInfo> = {
      "BR-100": change("added"),
      "BR-101": change("revised"),
      "OQ-100": change("conflict"),
      "BR-102": change("added"),
      "BR-103": change("added"),
    };
    expect(researchEntryChangeKind(entries[0]!, changes["BR-100"])).toBe("added");
    expect(researchEntryChangeKind(entries[1]!, changes["BR-101"])).toBe("revised");
    expect(researchEntryChangeKind(entries[2]!, changes["OQ-100"])).toBe("conflict");
    expect(researchEntryChangeKind(entries[3]!, changes["BR-102"])).toBe("locked");
    expect(researchEntryChangeKind(entries[4]!, changes["BR-103"])).toBe("stable");
    // A conflict with explicit arbitration is no longer a conflict, matching pageState().
    expect(
      researchEntryChangeKind(
        { ...entries[2]!, arbitration: "采用新结论" },
        changes["OQ-100"],
      ),
    ).toBe("stable");
    expect(
      researchEntryChangeKind(
        { ...entries[2]!, arbitration: "待客户确认" },
        changes["OQ-100"],
      ),
    ).toBe("conflict");
  });

  it("reads persisted constraint category and impact", () => {
    expect(constraintMetaForEntry({ constraintCategory: "合规", constraintImpact: "高" })).toEqual({
      category: "合规",
      impact: "高",
    });
    expect(constraintMetaForEntry({ constraintCategory: "接口", constraintImpact: "中" })).toEqual({
      category: "接口",
      impact: "中",
    });
    expect(constraintMetaForEntry({ constraintCategory: "", constraintImpact: "" })).toEqual({
      category: "未分类",
      impact: "中",
    });
  });

  it("builds a confirmation sheet with evidence anchors and optional locked-only scope", () => {
    const sheet = buildConfirmationMarkdown(catalog);
    expect(sheet).toContain("# 调研确认单：项目一");
    expect(sheet).toContain("## RULE 业务规则手册");
    expect(sheet).toContain("### BR-001 退款时限 （溯源：MAT-001）");
    expect(sheet).toContain("- 来源：MAT-001");
    expect(sheet).toContain("- 状态：已确认");
    expect(sheet).toContain("## 冲突待决");
    expect(sheet).toContain("- OQ-001 发票规则：电子发票待确认");
    expect(sheet).not.toContain("OQ-002");

    const lockedOnly = buildConfirmationMarkdown(catalog, { lockedOnly: true });
    expect(lockedOnly).toContain("BR-001 退款时限");
    expect(lockedOnly).not.toContain("## 冲突待决");
    expect(lockedOnly).not.toContain("OQ-001");

    expect(buildConfirmationMarkdown(null)).toBe("");
  });
});

describe("knowledge draft extraction helpers", () => {
  const catalog = parseKnowledgeBase(RAW_CATALOG)!;

  it("parses available and unavailable draft replies defensively", () => {
    expect(
      parseKnowledgeDraftReply({
        available: true,
        entries: [
          { category: "business_rule", title: " 退款时限 ", content: " 7 天内 ", source: "MAT-001" },
          { category: "unknown", title: "忽略", content: "x" },
          { category: "open_question", title: "", content: "x" },
        ],
      }),
    ).toEqual({
      available: true,
      entries: [
        { category: "business_rule", title: "退款时限", content: "7 天内", source: "MAT-001", confidence: "中" },
      ],
    });
    expect(parseKnowledgeDraftReply({ available: true, entries: [] })).toEqual({
      available: true,
      entries: [],
    });
    expect(parseKnowledgeDraftReply({ available: false, reason: "未配置模型" })).toEqual({
      available: false,
      reason: "未配置模型",
      retryable: false,
    });
    expect(
      parseKnowledgeDraftReply({ available: false, reason: "助手暂时不可用", retryable: true }),
    ).toEqual({
      available: false,
      reason: "助手暂时不可用",
      retryable: true,
    });
    expect(
      parseKnowledgeDraftReply({ available: false, reason: "服务端未配置模型", retryable: false }),
    ).toEqual({
      available: false,
      reason: "服务端未配置模型",
      retryable: false,
    });
    expect(parseKnowledgeDraftReply({ available: false })).toEqual({
      available: false,
      reason: "知识草稿助手暂时不可用",
      retryable: false,
    });
    expect(parseKnowledgeDraftReply(null)).toBeNull();
    expect(parseKnowledgeDraftReply({ entries: [] })).toBeNull();
  });

  it("allocates stable ids, dedupes titles and cites the material", () => {
    const material = {
      materialId: "MAT-001",
      searchableText: "客户希望支持导出。",
      relatedRequirements: ["MULT-1"],
    };
    const allocated = allocateDraftEntries(catalog, material, [
      { category: "business_rule", title: "退款时限", content: "与已有条目重名", source: "" },
      { category: "business_rule", title: "导出规则", content: "可导出 CSV", source: "" },
      { category: "business_rule", title: "导出规则", content: "同批次重名", source: "" },
      { category: "open_question", title: "导出格式", content: "是否仅 CSV 待确认", source: "" },
    ]);

    expect(
      allocated.map((entry) => ({
        categoryKey: entry.categoryKey,
        id: entry.id,
        title: entry.title,
        status: entry.status,
        source: entry.source,
        relatedRequirements: entry.relatedRequirements,
      })),
    ).toEqual([
      {
        categoryKey: "business_rule",
        id: "BR-002",
        title: "导出规则",
        status: "待确认",
        source: "MAT-001",
        relatedRequirements: ["MULT-1"],
      },
      {
        categoryKey: "open_question",
        id: "OQ-003",
        title: "导出格式",
        status: "待确认",
        source: "MAT-001",
        relatedRequirements: ["MULT-1"],
      },
    ]);
  });

  it("allocates merged multi-material drafts with validated sources and reserved pending ids", () => {
    const materials = [
      {
        materialId: "MAT-001",
        searchableText: "客户希望支持导出。",
        relatedRequirements: ["MULT-1"],
      },
      {
        materialId: "MAT-002",
        searchableText: "工单 24 小时内响应。",
        relatedRequirements: ["MULT-2"],
      },
    ];
    const allocated = allocateDraftEntriesForMaterials(
      catalog,
      materials,
      [
        { category: "business_rule", title: "退款时限", content: "与已有条目重名", source: "MAT-001" },
        { category: "business_rule", title: "导出规则", content: "可导出 CSV", source: "mat-002" },
        { category: "business_rule", title: "导出规则", content: "同批次重名", source: "MAT-001" },
        { category: "business_rule", title: "越界来源", content: "未知来源回退到首份素材", source: "MAT-999" },
        { category: "open_question", title: "导出格式", content: "已占用编号", source: "MAT-001" },
      ],
      [{ id: "OQ-003", categoryKey: "open_question", title: "待确认占位" }],
    );

    expect(
      allocated.map((entry) => ({
        id: entry.id,
        categoryKey: entry.categoryKey,
        title: entry.title,
        source: entry.source,
        status: entry.status,
        relatedRequirements: entry.relatedRequirements,
      })),
    ).toEqual([
      {
        id: "BR-002",
        categoryKey: "business_rule",
        title: "导出规则",
        source: "MAT-002",
        status: "待确认",
        relatedRequirements: ["MULT-2"],
      },
      {
        id: "BR-003",
        categoryKey: "business_rule",
        title: "越界来源",
        source: "MAT-001",
        status: "待确认",
        relatedRequirements: ["MULT-1"],
      },
      {
        id: "OQ-004",
        categoryKey: "open_question",
        title: "导出格式",
        source: "MAT-001",
        status: "待确认",
        relatedRequirements: ["MULT-1"],
      },
    ]);
  });

  it("detects optimistic-lock revision conflicts from status or message", () => {
    expect(isRevisionConflict({ status: 409, message: "conflict" })).toBe(true);
    expect(isRevisionConflict(new Error("版本冲突：baseRevision 4 已过期"))).toBe(true);
    expect(isRevisionConflict(new Error("409 conflict"))).toBe(true);
    expect(isRevisionConflict(new Error("网络错误"))).toBe(false);
    expect(isRevisionConflict(null)).toBe(false);
  });
});

describe("research visibility helpers", () => {
  const entry = (overrides: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry => ({
    id: "BR-001",
    title: "退款规则",
    content: "",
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
    source: "",
    relatedRequirements: [],
    status: "待确认",
    sourceDocIds: [],
    sourceMaterialIds: [],
    line: 0,
    issues: [],
    ...overrides,
  });

  it("flags only unprocessed materials as pending", () => {
    expect(isPendingMaterial({ status: "待处理" })).toBe(true);
    expect(isPendingMaterial({ status: "处理中" })).toBe(true);
    expect(isPendingMaterial({ status: "" })).toBe(true);
    expect(isPendingMaterial({ status: "已处理" })).toBe(false);
  });

  it("orders pending entries first without dropping or reordering the rest", () => {
    const locked = entry({ id: "BR-001", status: "已确认" });
    const pending = entry({ id: "BR-002", status: "待确认" });
    const deprecated = entry({ id: "BR-003", status: "已废弃" });
    const alsoPending = entry({ id: "BR-004", status: "待确认" });
    const ordered = orderEntriesPendingFirst(
      [locked, pending, deprecated, alsoPending].map((item) => ({ entry: item })),
    );
    expect(ordered.map((row) => row.entry.id)).toEqual(["BR-002", "BR-004", "BR-001", "BR-003"]);
  });

  it("folds only long bodies while keeping structured rule fields readable when expanded", () => {
    const short = entry({ condition: "已支付", action: "自动退款", exception: "超期人工审核" });
    expect(entryBodyText(short, "rule")).toBe("已支付\n自动退款\n超期人工审核");
    expect(shouldCollapseEntryBody(short, "rule")).toBe(false);

    const longProse = entry({ content: "超长规则正文".repeat(40) });
    expect(shouldCollapseEntryBody(longProse, "rule")).toBe(true);
    expect(shouldCollapseEntryBody(longProse, "flow")).toBe(true);

    const longRule = entry({ condition: "条件".repeat(90), action: "动作" });
    expect(shouldCollapseEntryBody(longRule, "rule")).toBe(true);
  });

  it("splits module bodies into a summary and numbered items without duplicating the enumeration", () => {
    const sentence = parseModuleContent(
      "依据技术协议书V4.1第3章，平台包含六个模块：模块1 采购管理、模块2 库存管理、模块3 销售管理、模块4 生产管理、模块5 财务管理、模块6 报表分析。",
    );
    expect(sentence.summary).toBe("依据技术协议书V4.1第3章，平台包含六个模块");
    expect(sentence.items).toEqual([
      "采购管理",
      "库存管理",
      "销售管理",
      "生产管理",
      "财务管理",
      "报表分析",
    ]);

    const list = parseModuleContent(
      "背景说明：系统由以下模块组成。\n- 模块一：采购管理\n- 模块二：库存管理\n- 模块三：销售管理",
    );
    expect(list.summary).toBe("背景说明：系统由以下模块组成。");
    expect(list.items).toEqual(["采购管理", "库存管理", "销售管理"]);

    const prose = parseModuleContent("依据技术协议书V4.1，系统支持多仓库盘点。");
    expect(prose).toEqual({ summary: "依据技术协议书V4.1，系统支持多仓库盘点。", items: [] });
  });
});

describe("assistant gap questions", () => {
  const gapQuestion = (overrides: Partial<GapQuestion> = {}): GapQuestion => ({
    title: "退款超期如何处理？",
    content: "补充超期处理",
    gapType: "missing_rule",
    reason: "素材未说明超期",
    sources: ["MAT-001", "BR-001"],
    priority: "high",
    existingOqId: null,
    updateable: false,
    ...overrides,
  });

  it("normalizes structured gap responses and filters malformed questions", () => {
    const parsed = parseGapQuestionsReply({
      available: true,
      questions: [
        {
          title: " 退款超期如何处理？ ",
          gapType: " missing_rule ",
          content: "补充流程",
          reason: "缺少依据",
          sources: [" MAT-001 ", "mat-001", "BR-001"],
          priority: "high",
          existingOqId: "",
          updateable: false,
        },
        { title: "", gapType: "missing_rule", reason: "x", sources: ["MAT-001"] },
        { title: "非法分类", gapType: "nope", reason: "x", sources: ["MAT-001"] },
        { title: "无描述", gapType: "missing_rule", content: "", reason: "", sources: ["MAT-001"] },
        { title: "无来源", gapType: "missing_rule", reason: "x", sources: [] },
        {
          title: "发票规则",
          gapType: "ambiguous_term",
          content: "",
          reason: "现有问题补充",
          sources: ["OQ-001"],
          priority: "urgent",
          existingOqId: "oq-001",
        },
      ],
    });
    expect(parsed).toEqual({
      available: true,
      questions: [
        {
          title: "退款超期如何处理？",
          content: "补充流程",
          gapType: "missing_rule",
          reason: "缺少依据",
          sources: ["MAT-001", "BR-001"],
          priority: "high",
          existingOqId: null,
          updateable: false,
        },
        {
          title: "发票规则",
          content: "",
          gapType: "ambiguous_term",
          reason: "现有问题补充",
          sources: ["OQ-001"],
          priority: "medium",
          existingOqId: "OQ-001",
          updateable: true,
        },
      ],
    });
    expect(parseGapQuestionsReply({ available: false, reason: " 模型不可用 " })).toEqual({
      available: false,
      reason: "模型不可用",
    });
    expect(parseGapQuestionsReply({ available: false })).toEqual({
      available: false,
      reason: "主动追问助手暂时不可用",
    });
    expect(parseGapQuestionsReply({ available: true, questions: [] })).toEqual({
      available: true,
      questions: [],
    });
    expect(parseGapQuestionsReply(null)).toBeNull();
    expect(parseGapQuestionsReply({})).toBeNull();
  });

  it("builds new OQ drafts and updates pending ones without touching locked entries", () => {
    const catalog = parseKnowledgeBase(RAW_CATALOG)!;
    const created = buildNewGapOpenQuestion(catalog, gapQuestion());
    expect(created).toMatchObject({
      id: "OQ-003",
      title: "退款超期如何处理？",
      source: "MAT-001、BR-001",
      status: "待确认",
      relatedRequirements: ["MULT-1"],
    });
    expect(created?.content).toContain("补充超期处理");
    expect(created?.content).toContain("缺口说明：素材未说明超期");

    const existing = catalog.knowledge
      .flatMap((category) => category.entries)
      .find((entry) => entry.id === "OQ-001")!;
    const updated = buildUpdatedGapOpenQuestion(
      existing,
      gapQuestion({
        title: "发票规则",
        existingOqId: "OQ-001",
        updateable: true,
      }),
      catalog,
    );
    expect(updated.id).toBe("OQ-001");
    expect(updated.title).toBe("发票规则");
    expect(updated.status).toBe("待确认");
    expect(updated.content).toContain("电子发票待确认");
    expect(updated.content).toContain("补充：补充超期处理");
    expect(updated.content).toContain("缺口说明：素材未说明超期");
    expect(updated.source).toContain("客户访谈");
    expect(updated.source).toContain("MAT-001");
    expect(updated.source).toContain("BR-001");

    const pending = resolveGapQuestionWriteTarget(catalog, gapQuestion({ title: "发票规则" }));
    expect(pending?.existing?.id).toBe("OQ-001");
    expect(pending?.lockedExisting).toBeNull();

    const locked = resolveGapQuestionWriteTarget(
      catalog,
      gapQuestion({ title: "旧问题", existingOqId: "OQ-002" }),
    );
    expect(locked?.existing).toBeNull();
    expect(locked?.lockedExisting?.id).toBe("OQ-002");
  });
});

describe("structured assistant answers", () => {
  it("parses grounded citations and suggested questions, and degrades legacy replies", () => {
    const parsed = parseResearchAssistantReply({
      available: true,
      reply: " 签收后 7 天内可退款（BR-001，已确认）。 ",
      grounded: true,
      citations: [
        { type: "material", id: " MAT-001 ", title: " 客户访谈 " },
        { type: "material", id: "mat-001", title: "重复" },
        { type: "knowledge", id: "BR-001" },
        { type: "bogus", id: "OQ-001", title: "发票规则" },
        { type: "", id: "BR-001" },
        "bad",
        { type: "knowledge", id: "BR-404" },
      ],
      suggestedQuestions: [
        { question: " 退款超时如何处理？ ", reason: " 知识库未说明超时规则 " },
        { question: "退款超时如何处理？", reason: "重复" },
        { question: "   " },
        "bad",
        { question: "退款是否需要审批？" },
        { question: "退款流程是什么？", reason: "补充流程" },
        { question: "第四条问句？" },
      ],
    });
    expect(parsed).toEqual({
      available: true,
      reply: "签收后 7 天内可退款（BR-001，已确认）。",
      grounded: true,
      citations: [
        { type: "material", id: "MAT-001", title: "客户访谈" },
        { type: "knowledge", id: "BR-001", title: "BR-001" },
        { type: "open_question", id: "OQ-001", title: "发票规则" },
        { type: "knowledge", id: "BR-404", title: "BR-404" },
      ],
      suggestedQuestions: [
        { question: "退款超时如何处理？", reason: "知识库未说明超时规则" },
        { question: "退款是否需要审批？", reason: "" },
        { question: "退款流程是什么？", reason: "补充流程" },
      ],
    });

    expect(parseResearchAssistantReply({ available: true, reply: "纯文本回答" })).toEqual({
      available: true,
      reply: "纯文本回答",
      grounded: null,
      citations: [],
      suggestedQuestions: [],
    });
    expect(
      parseResearchAssistantReply({
        available: true,
        reply: "没有依据",
        grounded: false,
        citations: [{ type: "material", id: "MAT-001", title: "客户访谈" }],
        suggestedQuestions: [{ question: "追问什么？", reason: "缺少依据" }],
      }),
    ).toEqual({
      available: true,
      reply: "没有依据",
      grounded: false,
      citations: [{ type: "material", id: "MAT-001", title: "客户访谈" }],
      suggestedQuestions: [{ question: "追问什么？", reason: "缺少依据" }],
    });
    expect(parseResearchAssistantReply({ available: false, reason: " 模型不可用 " })).toEqual({
      available: false,
      reason: "模型不可用",
    });
    expect(parseResearchAssistantReply({ available: false })).toEqual({
      available: false,
      reason: "助手返回的内容无法识别",
    });
    expect(parseResearchAssistantReply(null)).toEqual({
      available: false,
      reason: "助手返回的内容无法识别",
    });
    expect(parseResearchAssistantReply({ available: true, reply: "  " })).toEqual({
      available: false,
      reason: "助手返回的内容无法识别",
    });
  });

  it("builds a pending OQ draft from a suggested question with traceable context", () => {
    const catalog = parseKnowledgeBase(RAW_CATALOG)!;
    const created = buildSuggestedQuestionOpenQuestion(catalog, {
      question: " 退款超时如何处理？ ",
      reason: " 知识库没有超期规则 ",
      askedQuestion: "超期退款怎么办？",
      contextRef: "MAT-001",
    });
    expect(created).toMatchObject({
      id: "OQ-003",
      title: "退款超时如何处理？",
      status: "待确认",
      relatedRequirements: ["MULT-1"],
    });
    expect(created?.source).toContain("MAT-001");
    expect(created?.source).toContain("追问：超期退款怎么办？");
    expect(created?.content).toContain("建议追问原因：知识库没有超期规则");
    expect(created?.content).toContain("来源问题：超期退款怎么办？");

    const reserved = buildSuggestedQuestionOpenQuestion(
      catalog,
      {
        question: "另一个问题？",
        askedQuestion: "问题",
        contextRef: "客户访谈",
      },
      ["OQ-003"],
    );
    expect(reserved?.id).toBe("OQ-004");
    expect(reserved?.source).toContain("客户访谈");
    expect(buildSuggestedQuestionOpenQuestion(catalog, { question: "  ", askedQuestion: "问", contextRef: "" })).toBeNull();
    expect(buildSuggestedQuestionOpenQuestion(null, { question: "问题？", askedQuestion: "问", contextRef: "" })).toBeNull();
    expect(suggestedQuestionKey(" 退款超时，如何处理？ ")).toBe(suggestedQuestionKey("退款超时如何处理"));
  });
});

describe("material extraction state, filtering and selection", () => {
  const rawMaterial = (materialId: string, overrides: Record<string, unknown> = {}) => ({
    doc_id: `d-${materialId}`,
    doc_title: `${materialId} 素材`,
    revision: 1,
    material_id: materialId,
    name: `素材 ${materialId}`,
    material_type: "访谈纪要",
    source: "客户现场",
    collected_at: "2026-12-18",
    related_requirements: [],
    status: "待处理",
    searchable_text: `正文 ${materialId}`,
    issues: [],
    ...overrides,
  });
  const rawEntry = (id: string, source: string, overrides: Record<string, unknown> = {}) => ({
    id,
    title: `条目 ${id}`,
    content: "内容",
    source,
    related_requirements: [],
    status: "待确认",
    source_material_ids: [source],
    line: 3,
    issues: [],
    ...overrides,
  });
  const rawCatalog = (materials: unknown[], entries: unknown[] = []) => ({
    project_id: "p1",
    exists: true,
    materials,
    knowledge: entries.length
      ? [
          {
            key: "business_rule",
            title: "业务规则",
            prefix: "BR",
            documents: [{ id: "d-br", title: "业务规则", revision: 1 }],
            entries,
          },
        ]
      : [],
  });

  it("parses server-derived material extraction fields with safe defaults", () => {
    const catalog = parseKnowledgeBase(
      rawCatalog([
        rawMaterial("MAT-001", { extracted: true, extracted_entry_ids: ["BR-001", "BR-002"] }),
        rawMaterial("MAT-002"),
      ]),
    )!;
    expect(catalog.materials[0]?.extracted).toBe(true);
    expect(catalog.materials[0]?.extractedEntryIds).toEqual(["BR-001", "BR-002"]);
    expect(catalog.materials[1]?.extracted).toBeNull();
    expect(catalog.materials[1]?.extractedEntryIds).toEqual([]);
  });

  it("derives extraction from non-deprecated citations and legacy processed status", () => {
    const catalog = parseKnowledgeBase(
      rawCatalog(
        [
          rawMaterial("MAT-001"),
          rawMaterial("MAT-002", { status: "已处理" }),
          rawMaterial("MAT-003"),
          rawMaterial("MAT-004"),
          rawMaterial("MAT-005", { extracted: true }),
          rawMaterial("MAT-006"),
        ],
        [
          rawEntry("BR-001", "MAT-001"),
          rawEntry("BR-002", "MAT-003", { status: "已废弃" }),
          rawEntry("BR-003", "MAT-004 说明", { source_material_ids: [] }),
        ],
      ),
    )!;
    const material = (id: string) => catalog.materials.find((item) => item.materialId === id)!;
    expect(isMaterialExtracted(material("MAT-001"), catalog)).toBe(true);
    expect(isMaterialExtracted(material("MAT-002"), catalog)).toBe(true);
    expect(isMaterialExtracted(material("MAT-003"), catalog)).toBe(false);
    expect(isMaterialExtracted(material("MAT-004"), catalog)).toBe(true);
    expect(isMaterialExtracted(material("MAT-005"), catalog)).toBe(true);
    expect(isMaterialExtracted(material("MAT-006"), catalog)).toBe(false);
    expect(isMaterialExtracted(material("MAT-002"), null)).toBe(true);
    expect(isMaterialExtracted(material("MAT-006"), null)).toBe(false);
  });

  it("stops treating processed, extracted, cited or draft-backed materials as 待归类", () => {
    const catalog = parseKnowledgeBase(
      rawCatalog(
        [
          rawMaterial("MAT-001", { status: "待处理", extracted: true }),
          rawMaterial("MAT-002", { status: "待处理" }),
          rawMaterial("MAT-003", { status: "待处理" }),
          rawMaterial("MAT-004", { status: "待处理" }),
          rawMaterial("MAT-005", { status: "已处理" }),
        ],
        [
          rawEntry("BR-001", "MAT-002"),
          rawEntry("BR-002", "MAT-003", { status: "已废弃" }),
        ],
      ),
    )!;
    const material = (id: string) => catalog.materials.find((item) => item.materialId === id)!;
    expect(isPendingMaterial(material("MAT-001"), catalog)).toBe(false);
    expect(isPendingMaterial(material("MAT-002"), catalog)).toBe(false);
    expect(isPendingMaterial(material("MAT-003"), catalog)).toBe(false);
    expect(isPendingMaterial(material("MAT-004"), catalog)).toBe(true);
    expect(isPendingMaterial(material("MAT-004"), catalog, ["mat-004"])).toBe(false);
    expect(isPendingMaterial(material("MAT-004"), catalog, ["MAT-999"])).toBe(true);
    expect(isPendingMaterial(material("MAT-005"), catalog)).toBe(false);
    expect(isPendingMaterial({ status: "已处理" }, catalog)).toBe(false);
    expect(isPendingMaterial({ status: "待处理", extracted: true }, catalog)).toBe(false);

    const pendingIds = filterResearchMaterials(catalog.materials, "pending", "", catalog).map(
      (item) => item.materialId,
    );
    expect(pendingIds).toEqual(["MAT-004"]);
    expect(
      filterResearchMaterials(catalog.materials, "pending", "", catalog, ["MAT-004"]),
    ).toEqual([]);
  });

  it("persists and validates pending drafts per workspace and project", () => {
    const key = researchDraftStorageKey(" ws-1 ", " p1 ");
    expect(key).toBe("multica.custom-requirements.research.drafts:ws-1:p1");
    expect(researchDraftStorageKey("ws-2", "p1")).not.toBe(key);
    const drafts = [
      {
        categoryKey: "business_rule",
        id: "BR-002",
        title: "规则",
        content: "内容",
        source: "MAT-001",
        relatedRequirements: ["MULT-1"],
        status: "待确认",
        conflictWith: "BR-001",
        conflictReason: "冲突",
      },
    ];
    expect(parseStoredDraftEntries(serializeDraftEntries(drafts))).toEqual(drafts);
    expect(parseStoredDraftEntries("not-json")).toEqual([]);
    expect(parseStoredDraftEntries(null)).toEqual([]);
    expect(
      parseStoredDraftEntries(
        JSON.stringify([
          { id: "BR-003" },
          null,
          {
            categoryKey: "c",
            id: "BR-004",
            title: "t",
            content: "c",
            source: "MAT-001",
            relatedRequirements: [1, "x"],
          },
        ]),
      ),
    ).toEqual([
      {
        categoryKey: "c",
        id: "BR-004",
        title: "t",
        content: "c",
        source: "MAT-001",
        relatedRequirements: ["x"],
        status: "待确认",
      },
    ]);
  });

  it("filters materials by pending state and search across ids, names, types and sources", () => {
    const catalog = parseKnowledgeBase(
      rawCatalog([
        rawMaterial("MAT-001", { name: "客户访谈", material_type: "访谈纪要", source: "客户现场", status: "已处理" }),
        rawMaterial("MAT-002", { name: "现场录音", material_type: "音视频", source: "现场走访", status: "待处理" }),
        rawMaterial("MAT-003", { name: "退款规则", material_type: "制度文档", source: "财务部", status: "待处理" }),
      ]),
    )!;
    const ids = (items: typeof catalog.materials) => items.map((item) => item.materialId);
    expect(ids(filterResearchMaterials(catalog.materials, "all", ""))).toEqual(["MAT-001", "MAT-002", "MAT-003"]);
    expect(ids(filterResearchMaterials(catalog.materials, "pending", ""))).toEqual(["MAT-002", "MAT-003"]);
    expect(ids(filterResearchMaterials(catalog.materials, "all", " 现场 "))).toEqual(["MAT-001", "MAT-002"]);
    expect(ids(filterResearchMaterials(catalog.materials, "pending", "录音"))).toEqual(["MAT-002"]);
    expect(ids(filterResearchMaterials(catalog.materials, "all", "制度"))).toEqual(["MAT-003"]);
    expect(ids(filterResearchMaterials(catalog.materials, "all", "不存在"))).toEqual([]);
  });

  it("adds and removes single or bulk selections without duplicates or clobbering others", () => {
    let selected = toggleMaterialSelection([], "MAT-001", true);
    expect(selected).toEqual(["MAT-001"]);
    selected = toggleMaterialSelection(selected, "MAT-001", true);
    expect(selected).toEqual(["MAT-001"]);
    selected = toggleMaterialSelection(selected, "MAT-002", true);
    expect(selected).toEqual(["MAT-001", "MAT-002"]);
    expect(toggleMaterialSelection(selected, "MAT-001", false)).toEqual(["MAT-002"]);
    expect(toggleMaterialSelection(selected, " ", true)).toEqual(["MAT-001", "MAT-002"]);

    expect(applyMaterialSelection(selected, ["MAT-002", "MAT-003"], true)).toEqual([
      "MAT-001",
      "MAT-002",
      "MAT-003",
    ]);
    expect(applyMaterialSelection(selected, ["MAT-002"], false)).toEqual(["MAT-001"]);
    expect(applyMaterialSelection(selected, ["MAT-001", "MAT-002"], false)).toEqual([]);
    expect(applyMaterialSelection(selected, [], false)).toEqual(["MAT-001", "MAT-002"]);
  });
});

describe("unified agent context, intent replies and inline gap answers (MULT-121)", () => {
  it("resolves context capsule priority across selection, preview, manual reference and global", () => {
    expect(resolveResearchContext({})).toEqual({
      scope: "global",
      source: "global",
      materialIds: [],
      previewMaterialId: null,
    });
    expect(resolveResearchContext({ previewMaterialId: " mat-001 " })).toEqual({
      scope: "preview",
      source: "preview",
      materialIds: ["MAT-001"],
      previewMaterialId: "MAT-001",
    });
    expect(
      resolveResearchContext({
        selectedMaterialIds: ["MAT-002", "mat-002", " "],
        previewMaterialId: "MAT-001",
      }),
    ).toEqual({
      scope: "selection",
      source: "selection",
      materialIds: ["MAT-002"],
      previewMaterialId: "MAT-001",
    });
    expect(
      resolveResearchContext({ referencedMaterialIds: ["mat-003"], previewMaterialId: "MAT-001" }),
    ).toEqual({
      scope: "selection",
      source: "reference",
      materialIds: ["MAT-003"],
      previewMaterialId: "MAT-001",
    });
    expect(
      resolveResearchContext({
        selectedMaterialIds: ["MAT-001"],
        referencedMaterialIds: ["MAT-002", "MAT-001"],
      }),
    ).toEqual({
      scope: "selection",
      source: "selection",
      materialIds: ["MAT-001", "MAT-002"],
      previewMaterialId: null,
    });
  });

  it("chunks material scopes into server-sized batches without duplicates", () => {
    const ids = Array.from({ length: 13 }, (_, index) => `MAT-${String(index + 1).padStart(3, "0")}`);
    ids.push("mat-001", " ");
    expect(chunkMaterialIds(ids, 10)).toEqual([
      ids.slice(0, 10),
      ["MAT-011", "MAT-012", "MAT-013"],
    ]);
    expect(chunkMaterialIds([], 10)).toEqual([]);
  });

  it("parses unified intent replies into results and keeps legacy question replies readable", () => {
    const extract = parseWorkbenchAssistantReply({
      available: true,
      intent: "extract_drafts",
      reply: "已整理出 1 条待确认知识草稿。",
      entries: [{ category: "business_rule", title: "导出规则", content: "支持导出", source: "MAT-001" }],
      results: [
        {
          kind: "drafts",
          available: true,
          entries: [{ category: "business_rule", title: "导出规则", content: "支持导出", source: "MAT-001" }],
        },
      ],
    });
    expect(extract).toMatchObject({
      available: true,
      intent: "extract_drafts",
      results: [
        {
          kind: "drafts",
          available: true,
          entries: [{ category: "business_rule", title: "导出规则", content: "支持导出", source: "MAT-001" }],
        },
      ],
    });

    const legacyGap = parseWorkbenchAssistantReply({
      available: true,
      reply: "已识别 1 条缺口。",
      questions: [
        {
          title: "退款超期如何处理？",
          content: "补充",
          gapType: "missing_rule",
          reason: "未说明",
          sources: ["MAT-001"],
          priority: "high",
        },
      ],
    });
    expect(legacyGap).toMatchObject({
      available: true,
      intent: "gap_questions",
      results: [{ kind: "gap_questions", available: true }],
    });

    const compound = parseWorkbenchAssistantReply({
      available: true,
      intent: "compound",
      reply: "已完成。",
      results: [
        { kind: "drafts", available: true, entries: [] },
        { kind: "gap_questions", available: false, reason: "模型不可用" },
      ],
    });
    expect(compound).toMatchObject({ available: true, intent: "compound" });
    if (compound.available) {
      expect(compound.results).toHaveLength(2);
      expect(compound.results[1]).toMatchObject({
        kind: "gap_questions",
        available: false,
        reason: "模型不可用",
      });
    }

    expect(parseWorkbenchAssistantReply({ available: false, reason: "未配置" })).toEqual({
      available: false,
      reason: "未配置",
    });
  });

  it("appends inline gap answers when building or updating pending OQ entries", () => {
    const catalog = parseKnowledgeBase({
      ...RAW_CATALOG,
      knowledge: RAW_CATALOG.knowledge.map((category) =>
        category.key === "open_question"
          ? {
              ...category,
              entries: [
                {
                  id: "OQ-001",
                  title: "发票规则",
                  content: "电子发票待确认",
                  source: "MAT-001",
                  status: "待确认",
                  line: 3,
                  issues: [],
                },
              ],
            }
          : category,
      ),
    })!;
    const question: GapQuestion = {
      title: "退款超期如何处理？",
      content: "补充超期处理",
      gapType: "missing_rule",
      reason: "素材未说明超期",
      sources: ["MAT-001"],
      priority: "high",
      existingOqId: null,
      updateable: false,
    };
    const created = buildNewGapOpenQuestion(catalog, question, [], "客户确认超期不退");
    expect(created?.content).toContain("补充超期处理");
    expect(created?.content).toContain("现场回答：客户确认超期不退");
    expect(created?.status).toBe("待确认");

    const existing = catalog.knowledge
      .find((category) => category.key === "open_question")!
      .entries.find((entry) => entry.id === "OQ-001")!;
    const updated = buildUpdatedGapOpenQuestion(
      existing,
      { ...question, title: "发票规则", existingOqId: "OQ-001", updateable: true },
      catalog,
      "专票需财务审核",
    );
    expect(updated.id).toBe("OQ-001");
    expect(updated.content).toContain("电子发票待确认");
    expect(updated.content).toContain("补充：补充超期处理");
    expect(updated.content).toContain("现场回答：专票需财务审核");
    expect(updated.status).toBe("待确认");
  });
});

describe("structured review cards, conflict diff and source anchors (MULT-122)", () => {
  it("parses previous snapshots and draft conflict markers without breaking legacy shapes", () => {
    const changes = parseKnowledgeBaseChanges({
      project_id: "p1",
      entries: {
        "BR-001": {
          change: "revised",
          doc_id: "d-br",
          revision: 5,
          version_number: 5,
          previous_version: 4,
          changed_fields: ["content"],
          previous: {
            id: "BR-001",
            title: "退款时限",
            content: "7 天内可退款",
            source: "MAT-001",
            related_requirements: [],
            status: "已确认",
          },
        },
      },
    });
    expect(changes?.entries["BR-001"]?.previous).toMatchObject({
      id: "BR-001",
      title: "退款时限",
      content: "7 天内可退款",
      status: "已确认",
    });
    expect(
      parseKnowledgeBaseChanges({
        project_id: "p1",
        entries: { "BR-001": { change: "added" } },
      })?.entries["BR-001"]?.previous,
    ).toBeUndefined();

    const conflictChanges = parseKnowledgeBaseChanges({
      project_id: "p1",
      entries: {
        "OQ-001": {
          change: "conflict",
          doc_id: "d-oq",
          revision: 2,
          revision_number: 2,
          conflict_reason: "与 BR-001 冲突",
        },
        "BR-001": { change: "revised", conflict: true },
      },
    });
    expect(conflictChanges?.entries["OQ-001"]?.change).toBe("conflict");
    expect(conflictChanges?.entries["OQ-001"]?.conflict).toBe(true);
    expect(conflictChanges?.entries["OQ-001"]?.conflictReason).toBe("与 BR-001 冲突");
    expect(conflictChanges?.entries["BR-001"]?.conflict).toBe(true);
    expect(conflictChanges?.entries["BR-001"]?.change).toBe("revised");

    expect(
      parseKnowledgeDraftReply({
        available: true,
        entries: [
          {
            category: "business_rule",
            title: "退款新口径",
            content: "14 天内可退款",
            source: "MAT-001",
            conflictWith: "BR-001",
            conflictReason: "与现行 7 天口径冲突",
          },
        ],
      }),
    ).toEqual({
      available: true,
      entries: [
        {
          category: "business_rule",
          title: "退款新口径",
          content: "14 天内可退款",
          source: "MAT-001",
          confidence: "中",
          conflictWith: "BR-001",
          conflictReason: "与现行 7 天口径冲突",
        },
      ],
    });
  });

  it("reads quote, confidence, secondary type and flow stage from a draft reply", () => {
    const reply = parseKnowledgeDraftReply({
      available: true,
      entries: [
        {
          category: "business_process",
          title: "订单查询",
          content: "客户在微信渠道查询订单",
          source: "MAT-001",
          quote: "  客户希望微信渠道也能查询订单。  ",
          confidence: "高",
          secondaryType: "系统",
          flowStage: "AS-IS",
        },
        { category: "business_rule", title: "退款时限", content: "7 天内可退款", source: "MAT-001", confidence: "很高" },
        {
          category: "business_rule",
          title: "长引文",
          content: "超长引文",
          source: "MAT-001",
          quote: "客".repeat(260),
        },
      ],
    });
    expect(reply?.available).toBe(true);
    const [anchored, fallback, longQuote] = reply?.available ? reply.entries : [];
    expect(anchored).toEqual({
      category: "business_process",
      title: "订单查询",
      content: "客户在微信渠道查询订单",
      source: "MAT-001",
      quote: "客户希望微信渠道也能查询订单。",
      confidence: "高",
      secondaryType: "系统",
      flowStage: "AS-IS",
    });
    // An unknown confidence falls back to 中 and an absent quote stays unset.
    expect(fallback?.confidence).toBe("中");
    expect(fallback?.quote).toBeUndefined();
    expect(longQuote?.quote).toHaveLength(200);
  });

  it("carries conflict markers through draft allocation while keeping pending status", () => {
    const catalog = parseKnowledgeBase(RAW_CATALOG)!;
    const material = {
      materialId: "MAT-001",
      searchableText: "客户希望支持导出。",
      relatedRequirements: ["MULT-1"],
    };
    const [allocated] = allocateDraftEntries(catalog, material, [
      {
        category: "business_rule",
        title: "退款新口径",
        content: "14 天内可退款",
        source: "MAT-001",
        conflictWith: "BR-001",
        conflictReason: "与现行 7 天口径冲突",
      },
    ]);
    expect(allocated).toMatchObject({
      id: "BR-002",
      status: "待确认",
      conflictWith: "BR-001",
      conflictReason: "与现行 7 天口径冲突",
    });
  });

  it("derives review state, source anchors and conflict diff columns from real metadata", () => {
    const catalog = parseKnowledgeBase(RAW_CATALOG)!;
    const br = catalog.knowledge[0]!.entries[0]!;
    const oq = catalog.knowledge[1]!.entries[0]!;
    const change = (value: EntryChangeInfo["change"], previous?: KnowledgeBaseEntry): EntryChangeInfo => ({
      change: value,
      docId: "d-br",
      revision: 5,
      versionNumber: 5,
      previousVersion: 4,
      changedFields: ["content"],
      ...(previous ? { previous } : {}),
    });

    expect(entryReviewState(br, change("unchanged"))).toBe("confirmed");
    expect(entryReviewState(oq, change("unchanged"))).toBe("pending");
    expect(entryReviewState(oq, change("added"))).toBe("added");
    expect(entryReviewState(oq, change("revised"))).toBe("revised");
    expect(entryReviewState(oq, change("conflict"))).toBe("conflict");
    expect(entryReviewState(oq, { ...change("revised"), conflict: true })).toBe("conflict");
    expect(entryReviewState({ ...br, status: "待确认" }, change("added"))).toBe("added");
    expect(entryReviewState({ ...br, status: "待确认" }, change("revised"))).toBe("revised");
    expect(entryReviewState({ ...br, status: "待确认" }, change("unchanged"))).toBe("pending");
    expect(entryReviewState({ ...br, status: "已废弃" }, change("unchanged"))).toBe("deprecated");

    expect(
      materialSourceAnchor({
        materialId: "MAT-001",
        name: "客户访谈",
        source: "",
        collectedAt: "2026-12-01",
        attachments: [{ name: "客户访谈录音.mp3", url: "https://files/a.mp3" }],
      }).label,
    ).toBe("来源: 客户访谈 · 2026-12-01");
    expect(evidenceForEntry(catalog, br)).toHaveLength(1);
    expect(entrySourceAnchor(catalog, br)).toEqual({
      materialId: "MAT-001",
      label: "来源: 客户访谈 · 客户现场",
    });
    expect(entrySourceCapsule(catalog, br)).toMatchObject({
      materialId: "MAT-001",
      display: "客户访谈",
      meta: "客户现场",
      evidenceCount: 1,
      label: "客户访谈 · 客户现场",
    });
    expect(entrySourceAnchor(null, { ...br, source: "MAT-009" })).toEqual({
      materialId: null,
      label: "来源: MAT-009",
    });
    expect(entrySourceCapsule(null, { ...br, source: "MAT-009" })).toMatchObject({
      materialId: null,
      evidenceCount: 0,
      label: "MAT-009",
    });

    const previous = { ...br, content: "7 天内可退款", source: "MAT-001" };
    const diff = buildEntryConflictDiff({ ...br, content: "14 天内可退款", source: "MAT-002" }, change("revised", previous));
    expect(diff.degraded).toBe(false);
    expect(diff.existingId).toBe("BR-001");
    expect(diff.existing.content).toBe("7 天内可退款");
    expect(diff.incoming.content).toBe("14 天内可退款");
    expect(diff.incoming.source).toBe("MAT-002");

    const degraded = buildEntryConflictDiff({ ...br, content: "14 天内可退款" }, change("added"));
    expect(degraded.degraded).toBe(true);
    expect(degraded.existing.content).toBe("14 天内可退款");

    const draftDiff = buildDraftConflictDiff(br, {
      title: "退款新口径",
      content: "14 天内可退款",
      source: "MAT-002",
    });
    expect(draftDiff.degraded).toBe(false);
    expect(draftDiff.existing.title).toBe(br.title);
    expect(draftDiff.incoming).toMatchObject({
      title: "退款新口径",
      content: "14 天内可退款",
      source: "MAT-002",
    });
    expect(
      buildDraftConflictDiff(null, { title: "x", content: "y", source: "MAT-002" }).degraded,
    ).toBe(true);
  });
});

describe("plain-text attachment reading helpers", () => {
  it("recognizes plain-text attachment names by extension", () => {
    expect(isPlainTextAttachment("新人上手操作手册.md")).toBe(true);
    expect(isPlainTextAttachment("notes.TXT")).toBe(true);
    expect(isPlainTextAttachment("rules.csv")).toBe(true);
    expect(isPlainTextAttachment("访谈.pdf")).toBe(false);
    expect(isPlainTextAttachment("截图.png")).toBe(false);
    expect(isPlainTextAttachment("无扩展名")).toBe(false);
    expect(isPlainTextAttachment(".md")).toBe(false);
  });

  it("appends attachment text to the material body once", () => {
    expect(appendSearchableText("", "  手册正文  ")).toBe("手册正文");
    expect(appendSearchableText("测试", "手册正文")).toBe("测试\n\n手册正文");
    expect(appendSearchableText("测试\n\n手册正文", "手册正文")).toBe("测试\n\n手册正文");
    expect(appendSearchableText("测试", "   ")).toBe("测试");
  });

  it("resolves attachment ids from stable download and legacy upload URLs", () => {
    const attachmentId = "11111111-1111-1111-1111-111111111111";
    expect(materialAttachmentId(`/api/attachments/${attachmentId}/download`)).toBe(attachmentId);
    expect(
      materialAttachmentId(
        `/uploads/workspaces/22222222-2222-2222-2222-222222222222/${attachmentId}.md`,
      ),
    ).toBe(attachmentId);
    expect(materialAttachmentId("https://files/访谈.pdf")).toBeUndefined();
  });
});

describe("office document attachment extraction helpers", () => {
  it("recognizes Word, Excel, PowerPoint and PDF attachments", () => {
    expect(isOfficeDocumentAttachment("液压支架设计计算引擎梳理.docx")).toBe(true);
    expect(isOfficeDocumentAttachment("规则表.XLSX")).toBe(true);
    expect(isOfficeDocumentAttachment("汇报.pptx")).toBe(true);
    expect(isOfficeDocumentAttachment("访谈.pdf")).toBe(true);
    expect(isOfficeDocumentAttachment("notes.md")).toBe(false);
    expect(isOfficeDocumentAttachment("无扩展名")).toBe(false);
    expect(isAutoExtractableAttachment("notes.md")).toBe(true);
    expect(isAutoExtractableAttachment("规则表.xlsx")).toBe(true);
    expect(isAutoExtractableAttachment("访谈.pdf")).toBe(true);
  });

  it("resolves storage attachments and decides extraction source availability", () => {
    const id = "11111111-1111-1111-1111-111111111111";
    expect(
      materialAttachmentId(`https://cdn.example.test/workspaces/22222222-2222-2222-2222-222222222222/${id}.pdf`),
    ).toBe(id);
    expect(
      hasResolvableMaterialAttachment([{ name: "访谈.pdf", url: `/api/attachments/${id}/download` }]),
    ).toBe(true);
    expect(
      hasResolvableMaterialAttachment([{ name: "访谈.pdf", url: "https://files/访谈.pdf" }]),
    ).toBe(false);
    expect(
      materialHasExtractionSource({
        searchableText: "",
        attachments: [{ name: "扫描件.pdf", url: `/api/attachments/${id}/download` }],
      }),
    ).toBe(true);
    expect(
      materialHasExtractionSource({
        searchableText: "   ",
        attachments: [{ name: "访谈.pdf", url: "https://files/访谈.pdf" }],
      }),
    ).toBe(false);
    expect(materialHasExtractionSource({ searchableText: "已有正文", attachments: [] })).toBe(true);
  });

  it("parses extracted text payloads and material searchable sections", () => {
    expect(parseAttachmentTextResult({ text: "提取正文" })).toEqual({ text: "提取正文" });
    expect(parseAttachmentTextResult({ text: 1 })).toBeNull();
    expect(parseAttachmentTextResult(null)).toBeNull();
    expect(
      parseMaterialSearchableText(
        "- 素材类型：访谈纪要\n\n## 可检索文本\n\n正文第一段\n<!-- 备注 -->\n第二段\n\n## 附件\n\n- [制度.docx](/api/attachments/att-1/download)\n",
      ),
    ).toBe("正文第一段\n\n第二段");
    expect(parseMaterialSearchableText("- 素材类型：访谈纪要\n\n## 附件\n\n- [a.docx](u)\n")).toBe("");
  });
});

describe("project resource import parsers", () => {
  it("rejects unavailable or malformed import replies with a reason", () => {
    expect(parseProjectImportReply(null)).toEqual({
      available: false,
      reason: expect.any(String),
    });
    expect(parseProjectImportReply({ available: false, reason: " 运行时版本过旧 " })).toEqual({
      available: false,
      reason: "运行时版本过旧",
    });
    expect(parseProjectImportReply({ available: false })).toEqual({
      available: false,
      reason: expect.any(String),
    });
  });

  it("normalizes import candidates, drops invalid entries, dedupes paths and caps the list", () => {
    const reply = parseProjectImportReply({
      available: true,
      reply: "",
      materials: [
        { path: "docs/规则.md", title: "", materialType: "规则表或表格", content: " 第一条规则 " },
        { path: "DOCS/规则.md", title: "重复", materialType: "PDF", content: "重复内容" },
        { path: "", title: "缺路径", materialType: "PDF", content: "内容" },
        { path: "docs/空.md", title: "空内容", materialType: "PDF", content: "   " },
        { path: "docs/手册.pdf", title: "操作手册", materialType: "未知类型", content: "手册正文" },
        ...Array.from({ length: 10 }, (_, index) => ({
          path: `docs/extra-${index}.md`,
          title: `补充 ${index}`,
          materialType: "项目背景",
          content: `正文 ${index}`,
        })),
      ],
    });
    expect(reply.available).toBe(true);
    if (!reply.available) return;
    expect(reply.materials).toHaveLength(8);
    expect(reply.materials[0]).toEqual({
      path: "docs/规则.md",
      title: "规则.md",
      materialType: "规则表或表格",
      content: "第一条规则",
    });
    expect(reply.materials[1]).toEqual({
      path: "docs/手册.pdf",
      title: "操作手册",
      materialType: "项目背景",
      content: "手册正文",
    });
    expect(reply.reply).toContain("8");
  });

  it("returns an empty candidate list with a fallback reply when nothing matches", () => {
    const reply = parseProjectImportReply({ available: true, materials: [] });
    expect(reply.available).toBe(true);
    if (!reply.available) return;
    expect(reply.materials).toEqual([]);
    expect(reply.reply).not.toBe("");
  });

  it("maps project resource responses into repo and local directory summaries", () => {
    expect(parseProjectResourcesResponse(null)).toBeNull();
    expect(parseProjectResourcesResponse({ resources: "nope" })).toBeNull();
    expect(
      parseProjectResourcesResponse({
        resources: [
          {
            id: "r-1",
            resource_type: "github_repo",
            label: "主仓库",
            resource_ref: { url: "https://github.com/acme/app.git", ref: "develop" },
          },
          {
            id: "r-2",
            resource_type: "github_repo",
            label: "",
            resource_ref: { url: "https://github.com/acme/docs.git" },
          },
          {
            id: "r-3",
            resource_type: "local_directory",
            label: "",
            resource_ref: { local_path: "D:/work/app", label: "本地工作区", execution_mode: "worktree" },
          },
          { id: "r-4", resource_type: "local_directory", resource_ref: {} },
          { id: "r-5", resource_type: "github_repo", resource_ref: { url: "" } },
          { id: "r-6", resource_type: "unknown", resource_ref: { url: "https://example.test" } },
        ],
      }),
    ).toEqual([
      {
        kind: "github_repo",
        id: "r-1",
        label: "主仓库",
        url: "https://github.com/acme/app.git",
        ref: "develop",
      },
      {
        kind: "github_repo",
        id: "r-2",
        label: "https://github.com/acme/docs.git",
        url: "https://github.com/acme/docs.git",
        ref: "",
      },
      {
        kind: "local_directory",
        id: "r-3",
        label: "本地工作区",
        localPath: "D:/work/app",
        executionMode: "worktree",
      },
    ]);
  });
});

describe("knowledge page fields in model read/write", () => {
  it("renders the knowledge page fields in the fixed order", () => {
    const rendered = renderKnowledgeEntry({
      id: "BP-003",
      title: "订单审核",
      content: "客服在 30 分钟内完成审核并回复客户。",
      secondaryType: "系统",
      flowStage: "as-is",
      keyPoints: ["线索 30 分钟未跟进自动回收", "回收前需短信提醒"],
      details: "审核入口在 [[客服工作台]]。\n\n超时后由 [[异常处理规则]] 兜底。",
      evidenceRefs: ["MAT-001#p-09", "MAT-002#p-03"],
      owner: "王敏（客服组长）",
      updatedAt: "2026-12-24T12:40:00Z",
      changeLog: [
        { at: "2026-12-24T12:40:00Z", actor: "xuhaibo", action: "修改", summary: "内容、要点" },
      ],
      source: "MAT-001",
      relatedRequirements: ["VTX-349"],
      status: "待确认",
    });
    expect(rendered).toBe(
      [
        "### BP-003 订单审核",
        "- 标题：订单审核",
        "- 内容：客服在 30 分钟内完成审核并回复客户。",
        "- 二级类型：系统",
        "- 流程阶段：AS-IS",
        "- 要点：线索 30 分钟未跟进自动回收；回收前需短信提醒",
        "- 详细说明：审核入口在 [[客服工作台]]。",
        "  ",
        "  超时后由 [[异常处理规则]] 兜底。",
        "- 证据引用：MAT-001#p-09；MAT-002#p-03",
        "- 负责人：王敏（客服组长）",
        "- 更新时间：2026-12-24T12:40:00Z",
        "- 来源：MAT-001",
        "- 关联需求：VTX-349",
        "- 状态：待确认",
        "- 变更记录：",
        "  - 2026-12-24T12:40:00Z · xuhaibo · 修改 · 内容、要点",
      ].join("\n"),
    );
  });

  it("omits empty knowledge page fields and the change log header", () => {
    const rendered = renderKnowledgeEntry({
      id: "BR-001",
      title: "规则",
      content: "内容",
      keyPoints: ["", "  "],
      details: "  ",
      evidenceRefs: [],
      changeLog: [],
      source: "MAT-001",
      relatedRequirements: [],
      status: "待确认",
    });
    for (const label of ["二级类型", "流程阶段", "要点", "详细说明", "证据引用", "负责人", "更新时间", "变更记录"]) {
      expect(rendered).not.toContain(`- ${label}：`);
    }
  });

  it("upserts a knowledge page block carrying the new fields", () => {
    const base = "### BP-001 旧页\n- 标题：旧页\n- 内容：旧\n- 来源：MAT-001\n- 关联需求：无\n- 状态：待确认\n";
    const updated = upsertKnowledgeEntry(base, {
      id: "BP-001",
      title: "新页",
      content: "新内容",
      secondaryType: "数据对象",
      flowStage: "TO-BE",
      keyPoints: ["要点一"],
      details: "说明",
      evidenceRefs: ["MAT-001#p-01"],
      owner: "张三",
      updatedAt: "2026-12-24T12:40:00Z",
      source: "MAT-001",
      relatedRequirements: ["MULT-1"],
      status: "待确认",
    });
    expect(updated).toContain("- 二级类型：数据对象");
    expect(updated).toContain("- 流程阶段：TO-BE");
    expect(updated).toContain("- 要点：要点一");
    expect(updated).toContain("- 详细说明：说明");
    expect(updated).toContain("- 证据引用：MAT-001#p-01");
    expect(updated).toContain("- 负责人：张三");
    expect(updated).not.toContain("旧页");
  });

  it("parses the new entry keys and keeps legacy entries readable", () => {
    const catalog = parseKnowledgeBase({
      project_id: "p1",
      project_name: "支付中台",
      exists: true,
      knowledge: [
        {
          key: "business_process",
          title: "业务流程",
          prefix: "BP",
          entries: [
            {
              id: "BP-001",
              title: "订单审核",
              content: "内容",
              secondary_type: "系统",
              flow_stage: "AS-IS",
              key_points: ["甲"],
              details: "第一行\n第二行",
              evidence_refs: ["MAT-001#p-09"],
              owner: "王敏",
              updated_at: "2026-12-24T12:40:00Z",
              change_log: [{ at: "2026-12-24T12:40:00Z", actor: "xuhaibo", action: "修改", summary: "内容" }],
              status: "待确认",
            },
            { id: "BP-002", title: "旧条目", content: "内容", status: "待确认" },
          ],
        },
      ],
    });
    const entries = catalog!.knowledge[0]!.entries;
    expect(entries[0]).toMatchObject({
      secondaryType: "系统",
      flowStage: "AS-IS",
      keyPoints: ["甲"],
      details: "第一行\n第二行",
      evidenceRefs: ["MAT-001#p-09"],
      owner: "王敏",
      updatedAt: "2026-12-24T12:40:00Z",
    });
    expect(entries[0]!.changeLog).toEqual([
      { at: "2026-12-24T12:40:00Z", actor: "xuhaibo", action: "修改", summary: "内容" },
    ]);
    expect(entries[1]).toMatchObject({
      secondaryType: "",
      flowStage: "",
      keyPoints: [],
      details: "",
      evidenceRefs: [],
      owner: "",
      updatedAt: "",
      changeLog: [],
    });
  });
});
