// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  emptyExtractionStore,
  recordExtractionFailure,
  recordExtractionStart,
} from "./extraction-model";
import { parseKnowledgeBase, type EntryChangeInfo } from "./model";
import { buildResearchOverview, formatResearchUpdatedAt, researchProjectDocIds } from "./overview-model";

interface FixtureOptions {
  materials?: number;
  /** Per-material evidence-layer fields, index-aligned with the materials. */
  materialParse?: readonly {
    parse_status?: string;
    parse_error?: string;
    status?: string;
    extracted?: boolean;
    searchable_text?: string;
  }[];
  entries?: readonly {
    id: string;
    status: string;
    category: string;
    title?: string;
    content?: string;
    flow_stage?: string;
    secondary_type?: string;
    key_points?: readonly string[];
  }[];
  stageDocs?: readonly { docId: string; category: string; project?: string }[];
}

const CATEGORY_META = [
  ["business_process", "业务流程", "BP", "doc-bp"],
  ["business_rule", "业务规则", "BR", "doc-br"],
  ["business_term", "业务术语", "TM", "doc-tm"],
  ["role_responsibility", "角色与职责", "RL", "doc-rl"],
  ["pain_goal", "业务痛点与目标", "PN", "doc-pn"],
  ["open_question", "待确认问题", "OQ", "doc-oq"],
] as const;

function catalogFixture(options: FixtureOptions = {}) {
  const entries = options.entries ?? [];
  const raw = {
    project_id: "p1",
    project_name: "项目一",
    root_folder_title: "项目知识库",
    exists: true,
    tree: {
      root_folder: { id: "f-root", title: "项目知识库", exists: true },
      project_folder: { id: "f-project", title: "项目一 (p1)", exists: true },
      folders: {
        materials: { id: "f-materials", title: "01 原始素材", exists: true },
        knowledge: { id: "f-knowledge", title: "02 业务知识", exists: true },
        stages: { id: "f-stages", title: "03 阶段文档", exists: true },
        archive: { id: "f-archive", title: "04 复盘归档", exists: true },
      },
      index_doc: { id: "doc-index", title: "00 项目知识索引", revision: 1 },
    },
    materials: Array.from({ length: options.materials ?? 0 }, (_, index) => ({
      doc_id: `doc-mat-${index + 1}`,
      doc_title: `MAT-00${index + 1} 访谈`,
      revision: 1,
      material_id: `MAT-00${index + 1}`,
      name: "访谈",
      material_type: "访谈纪要",
      source: "客户现场",
      collected_at: "2026-12-01",
      related_requirements: [],
      status: "已处理",
      searchable_text: "客户希望支持导出。",
      issues: [],
      ...(options.materialParse?.[index] ?? {}),
    })),
    knowledge: CATEGORY_META.map(([key, title, prefix, docId]) => ({
      key,
      title,
      prefix,
      documents: [{ id: docId, title, revision: 1 }],
      entries: entries
        .filter((entry) => entry.category === key)
        .map((entry) => ({
          id: entry.id,
          title: entry.title ?? entry.id,
          content: entry.content ?? "内容",
          source: "MAT-001",
          related_requirements: [],
          status: entry.status,
          flow_stage: entry.flow_stage,
          secondary_type: entry.secondary_type,
          key_points: entry.key_points,
          line: 3,
          issues: [],
        })),
    })),
    stage_docs: (options.stageDocs ?? []).map((doc) => ({
      doc_id: doc.docId,
      doc_title: doc.docId,
      revision: 1,
      category: doc.category,
      project: doc.project ?? "项目一",
      related_requirements: [],
      version_note: "",
      source_knowledge_ids: [],
      issues: [],
    })),
    archive_docs: [],
    validation_issues: [],
  };
  return parseKnowledgeBase(raw)!;
}

describe("buildResearchOverview", () => {
  it("treats a project without materials, knowledge or candidates as empty", () => {
    const model = buildResearchOverview({ catalog: catalogFixture(), candidates: [] });
    expect(model.empty).toBe(true);
    expect(model.materialCount).toBe(0);
    expect(model.knowledgeCount).toBe(0);
    expect(model.candidateCount).toBe(0);
    expect(model.coveragePercent).toBe(0);
    expect(model.coveredCategories).toBe(0);
    expect(model.categoryCount).toBe(6);
    expect(model.coverage.state).toBe("partial");
    expect(model.coverage.canShowFull).toBe(false);
    expect(model.pendingCount).toBe(0);
    expect(model.conflictCount).toBe(0);
    expect(model.lastUpdatedAt).toBeNull();
  });

  it("computes category coverage against the six knowledge categories, counting only confirmed entries", () => {
    const catalog = catalogFixture({
      materials: 1,
      entries: [
        { id: "BR-001", status: "已确认", category: "business_rule" },
        { id: "OQ-001", status: "待确认", category: "open_question" },
      ],
    });
    const model = buildResearchOverview({ catalog, candidates: [] });
    expect(model.empty).toBe(false);
    expect(model.categoryCount).toBe(6);
    expect(model.coveredCategories).toBe(1);
    expect(model.coveragePercent).toBe(17);
    expect(model.coverage.pendingReviewCategories).toBe(1);
    expect(model.coverage.state).toBe("partial");
    expect(model.categoryCoverage.find((item) => item.key === "business_rule")).toMatchObject({
      count: 1,
      covered: true,
      state: "covered",
    });
    expect(model.categoryCoverage.find((item) => item.key === "open_question")).toMatchObject({
      count: 1,
      covered: false,
      state: "pending_review",
    });
    expect(model.categoryCoverage.find((item) => item.key === "business_term")).toMatchObject({
      count: 0,
      covered: false,
      state: "missing",
    });
  });

  it("exposes the full coverage model derived from the catalog", () => {
    const catalog = catalogFixture({
      materials: 2,
      materialParse: [{ extracted: true }, { extracted: true }],
      entries: [
        ...CATEGORY_META.map(([key]) => ({
          id: `${key}-1`,
          status: "已确认",
          category: key,
        })),
        { id: "BP-001", status: "已确认", category: "business_process", flow_stage: "AS-IS", title: "核心流程 异常例外 量级频次" },
        { id: "BP-002", status: "已确认", category: "business_process", flow_stage: "TO-BE", title: "目标流程 收益指标" },
        { id: "BP-003", status: "已确认", category: "business_process", secondary_type: "系统", title: "系统清单" },
        { id: "BP-004", status: "已确认", category: "business_process", secondary_type: "数据对象", title: "数据对象" },
        { id: "BR-001", status: "已确认", category: "business_rule", title: "权限审批规则" },
        { id: "TM-001", status: "已确认", category: "business_term", title: "同义词缩写别名 口径差异" },
        { id: "PN-001", status: "已确认", category: "pain_goal", title: "痛点 目标指标 风险依赖" },
      ],
    });
    const model = buildResearchOverview({ catalog, candidates: [] });
    expect(model.coverage.state).toBe("complete");
    expect(model.coverage.canShowFull).toBe(true);
    expect(model.coveragePercent).toBe(100);
    expect(model.coveredCategories).toBe(6);
    expect(model.coverage.outline).toEqual({ covered: 21, total: 21, missing: 0 });
  });

  it("reports 100% of categories but does not allow the full state while confirmed entries miss outline items", () => {
    const catalog = catalogFixture({
      materials: 1,
      entries: CATEGORY_META.map(([key]) => ({
        id: `${key}-1`,
        status: "已确认",
        category: key,
      })),
    });
    const model = buildResearchOverview({ catalog, candidates: [] });
    expect(model.coveredCategories).toBe(6);
    expect(model.coveragePercent).toBe(100);
    expect(model.coverage.outline.missing).toBeGreaterThan(0);
    expect(model.coverage.state).toBe("partial");
    expect(model.coverage.canShowFull).toBe(false);
    expect(model.knowledgeCount).toBe(6);
    expect(model.confirmedKnowledgeCount).toBe(6);
  });

  it("degrades to pending when materials are not refined and honours a supplied refinement summary", () => {
    const catalog = catalogFixture({
      materials: 1,
      materialParse: [{ status: "待处理", extracted: false, searchable_text: "客户访谈正文" }],
      entries: CATEGORY_META.map(([key]) => ({
        id: `${key}-1`,
        status: "已确认",
        category: key,
      })),
    });
    const pending = buildResearchOverview({ catalog, candidates: [] });
    expect(pending.coverage.state).toBe("pending");
    expect(pending.coverage.canShowFull).toBe(false);
    expect(pending.coverage.refinement.unextracted).toBe(1);

    const extractedCatalog = catalogFixture({
      materials: 1,
      materialParse: [{ extracted: true }],
      entries: CATEGORY_META.map(([key]) => ({
        id: `${key}-1`,
        status: "已确认",
        category: key,
      })),
    });
    const withRefinement = buildResearchOverview({
      catalog: extractedCatalog,
      candidates: [],
      refinement: { extractingCount: 1 },
    });
    expect(withRefinement.coverage.state).toBe("pending");
    expect(withRefinement.coverage.refinement.extracting).toBe(1);
    expect(withRefinement.coverage.refinement.blocking).toBe(1);
  });

  it("does not count deprecated entries toward coverage, knowledge or pending", () => {
    const catalog = catalogFixture({
      materials: 1,
      entries: [
        { id: "BR-001", status: "已废弃", category: "business_rule" },
        { id: "BR-002", status: "待确认", category: "business_rule" },
      ],
    });
    const model = buildResearchOverview({ catalog, candidates: [] });
    expect(model.knowledgeCount).toBe(1);
    expect(model.pendingCount).toBe(1);
    expect(model.categoryCoverage.find((item) => item.key === "business_rule")?.count).toBe(1);
  });

  it("counts pending, added and revised entries as awaiting review but not conflicts", () => {
    const catalog = catalogFixture({
      materials: 1,
      entries: [
        { id: "BR-001", status: "已确认", category: "business_rule" },
        { id: "BR-002", status: "待确认", category: "business_rule" },
        { id: "BR-003", status: "待确认", category: "business_rule" },
        { id: "BR-004", status: "待确认", category: "business_rule" },
        { id: "BR-005", status: "待确认", category: "business_rule" },
      ],
    });
    const changes: Record<string, EntryChangeInfo> = {
      "BR-003": { change: "added", docId: "doc-br", revision: 2, versionNumber: 2, previousVersion: 1, changedFields: [] },
      "BR-004": {
        change: "revised",
        docId: "doc-br",
        revision: 3,
        versionNumber: 3,
        previousVersion: 2,
        changedFields: ["content"],
      },
      "BR-005": {
        change: "conflict",
        conflict: true,
        docId: "doc-br",
        revision: 4,
        versionNumber: 4,
        previousVersion: 3,
        changedFields: ["content"],
      },
    };
    const model = buildResearchOverview({ catalog, changes, candidates: [] });
    expect(model.pendingCount).toBe(3);
    expect(model.conflictCount).toBe(1);
    expect(model.knowledgeCount).toBe(5);
    expect(model.confirmedKnowledgeCount).toBe(1);
  });

  it("counts the current project candidates and deliverable documents", () => {
    const catalog = catalogFixture({
      materials: 2,
      entries: [{ id: "BR-001", status: "已确认", category: "business_rule" }],
      stageDocs: [
        { docId: "doc-delivery-1", category: "调研成稿" },
        { docId: "doc-stage-1", category: "阶段计划" },
      ],
    });
    const model = buildResearchOverview({
      catalog,
      candidates: [{ updatedAt: "2026-12-01T08:00:00Z" }, { updatedAt: "2026-12-02T08:00:00Z" }],
    });
    expect(model.materialCount).toBe(2);
    expect(model.candidateCount).toBe(2);
    expect(model.deliverableCount).toBe(1);
  });

  it("takes the latest timestamp across the project docs and the candidates", () => {
    const catalog = catalogFixture({
      materials: 1,
      entries: [{ id: "BR-001", status: "已确认", category: "business_rule" }],
    });
    const model = buildResearchOverview({
      catalog,
      candidates: [{ updatedAt: "2026-12-05T10:00:00Z" }],
      docUpdatedAt: {
        "doc-mat-1": "2026-12-03T09:00:00Z",
        "doc-index": "2026-12-01T09:00:00Z",
        "doc-br": "2026-12-04T09:00:00Z",
        "unrelated-doc": "2027-01-01T00:00:00Z",
      },
    });
    expect(model.lastUpdatedAt).toBe("2026-12-05T10:00:00Z");
  });

  it("ignores timestamps of documents outside the project knowledge base", () => {
    const catalog = catalogFixture({ materials: 1 });
    const model = buildResearchOverview({
      catalog,
      candidates: [],
      docUpdatedAt: { "unrelated-doc": "2027-01-01T00:00:00Z", "doc-mat-1": "not-a-date" },
    });
    expect(model.lastUpdatedAt).toBeNull();
    expect(researchProjectDocIds(catalog)).toContain("doc-mat-1");
    expect(researchProjectDocIds(catalog)).not.toContain("unrelated-doc");
  });

  it("counts only parsed materials as ready and keeps parsing and failed apart", () => {
    const catalog = catalogFixture({
      materials: 4,
      materialParse: [
        { parse_status: "已解析" },
        { parse_status: "解析失败", parse_error: "图片 / 音频等暂不支持自动识别，请补录正文" },
        { parse_status: "解析中" },
        { parse_status: "导入中" },
      ],
    });
    const model = buildResearchOverview({ catalog, candidates: [] });
    expect(model.materialCount).toBe(4);
    expect(model.readyMaterialCount).toBe(1);
    expect(model.parsingMaterialCount).toBe(2);
    expect(model.failedMaterials).toEqual([
      {
        id: "MAT-002",
        name: "访谈",
        parseError: "图片 / 音频等暂不支持自动识别，请补录正文",
      },
    ]);
  });

  it("treats legacy materials without a parse status as ready", () => {
    const catalog = catalogFixture({ materials: 2 });
    const model = buildResearchOverview({ catalog, candidates: [] });
    expect(model.readyMaterialCount).toBe(2);
    expect(model.parsingMaterialCount).toBe(0);
    expect(model.failedMaterials).toEqual([]);
  });

  it("is not empty when the only materials failed to parse", () => {
    const catalog = catalogFixture({
      materials: 1,
      materialParse: [{ parse_status: "解析失败", parse_error: "读取失败，可重试" }],
    });
    const model = buildResearchOverview({ catalog, candidates: [] });
    expect(model.empty).toBe(false);
    expect(model.readyMaterialCount).toBe(0);
    expect(model.failedMaterials).toHaveLength(1);
  });

  it("handles a missing catalog without throwing", () => {
    const model = buildResearchOverview({ catalog: null, candidates: [] });
    expect(model.empty).toBe(true);
    expect(model.categoryCount).toBe(0);
    expect(model.coveragePercent).toBe(0);
  });

  it("summarizes refinement partitions and keeps parse failures out of extraction failures", () => {
    const catalog = catalogFixture({
      materials: 7,
      materialParse: [
        {},
        {},
        {},
        {},
        {},
        { parse_status: "解析失败", parse_error: "读取失败" },
        { parse_status: "解析中" },
      ],
    });
    const now = new Date("2026-12-26T02:00:00.000Z");
    let extraction = recordExtractionStart(emptyExtractionStore(), "MAT-001", {
      now,
      trigger: "manual",
    });
    extraction = recordExtractionFailure(extraction, {
      materialId: "MAT-002",
      reason: "助手暂时不可用",
      retryable: true,
      now,
    });
    extraction = recordExtractionFailure(extraction, {
      materialId: "MAT-006",
      reason: "服务端未配置模型，助手不可用",
      retryable: false,
      now,
    });
    extraction = recordExtractionFailure(extraction, {
      materialId: "MAT-003",
      reason: "服务端未配置模型，助手不可用",
      retryable: false,
      now,
    });
    const model = buildResearchOverview({
      catalog,
      candidates: [],
      extraction,
      pendingDraftCounts: new Map([["MAT-004", 2]]),
    });
    expect(model.refinement).toEqual({
      readyCount: 5,
      extractedCount: 1,
      draftPendingCount: 1,
      extractingCount: 1,
      failedRetryableCount: 1,
      failedManualCount: 1,
      unextractedReadyCount: 0,
      notExtractableCount: 0,
      parseFailedCount: 1,
      parsingCount: 1,
    });
    expect(model.refinement.readyCount).toBe(
      model.refinement.extractedCount +
        model.refinement.draftPendingCount +
        model.refinement.extractingCount +
        model.refinement.failedRetryableCount +
        model.refinement.failedManualCount +
        model.refinement.unextractedReadyCount +
        model.refinement.notExtractableCount,
    );
    expect(
      model.refinement.readyCount + model.refinement.parseFailedCount + model.refinement.parsingCount,
    ).toBe(model.materialCount);
    // The parse-failed material (MAT-006) is counted only as a parse failure.
    expect(model.failedMaterials.map((item) => item.id)).toEqual(["MAT-006"]);
  });

  it("defaults the refinement summary to an empty extraction store", () => {
    const model = buildResearchOverview({
      catalog: catalogFixture({ materials: 2 }),
      candidates: [],
    });
    expect(model.refinement.readyCount).toBe(2);
    expect(model.refinement.extractedCount).toBe(2);
    expect(model.refinement.failedRetryableCount).toBe(0);
  });
});

describe("formatResearchUpdatedAt", () => {
  it("formats an ISO timestamp as YYYY-MM-DD HH:mm", () => {
    expect(formatResearchUpdatedAt("2026-12-05T10:04:00Z")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("returns null for missing or invalid timestamps", () => {
    expect(formatResearchUpdatedAt(null)).toBeNull();
    expect(formatResearchUpdatedAt("")).toBeNull();
    expect(formatResearchUpdatedAt("nope")).toBeNull();
  });
});
