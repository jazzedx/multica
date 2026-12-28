// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseKnowledgeBase, type EntryChangeInfo, type ProjectKnowledgeBase } from "./model";
import {
  KNOWLEDGE_COVERAGE_CATEGORIES,
  buildKnowledgeCoverage,
  deriveCoverageRefinement,
  resolveCoverageRefinement,
} from "./coverage-model";

const CATEGORY_META = [
  ["business_process", "业务流程", "BP"],
  ["business_rule", "业务规则", "BR"],
  ["business_term", "业务术语", "TM"],
  ["role_responsibility", "角色与职责", "RL"],
  ["pain_goal", "业务痛点与目标", "PN"],
  ["open_question", "待确认问题", "OQ"],
] as const;

interface EntrySeed {
  id: string;
  status: string;
  category: string;
  title?: string;
  content?: string;
  flowStage?: string;
  secondaryType?: string;
  keyPoints?: readonly string[];
}

interface MaterialSeed {
  status?: string;
  searchableText?: string;
  parseStatus?: string;
  parseError?: string;
  extracted?: boolean;
  attachments?: readonly unknown[];
}

function catalogFixture(
  options: { materials?: readonly MaterialSeed[]; entries?: readonly EntrySeed[] } = {},
): ProjectKnowledgeBase {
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
    materials: (options.materials ?? []).map((material, index) => ({
      doc_id: `doc-mat-${index + 1}`,
      doc_title: `MAT-00${index + 1} 访谈`,
      revision: 1,
      material_id: `MAT-00${index + 1}`,
      name: "访谈",
      material_type: "访谈纪要",
      source: "客户现场",
      collected_at: "2026-12-01",
      related_requirements: [],
      status: material.status ?? "已处理",
      searchable_text: material.searchableText ?? "客户希望支持导出。",
      parse_status: material.parseStatus,
      parse_error: material.parseError,
      extracted: material.extracted,
      attachments: material.attachments ?? [],
      issues: [],
    })),
    knowledge: CATEGORY_META.map(([key, title, prefix]) => ({
      key,
      title,
      prefix,
      documents: [{ id: `doc-${key}`, title, revision: 1 }],
      entries: entries
        .filter((entry) => entry.category === key)
        .map((entry) => ({
          id: entry.id,
          title: entry.title ?? entry.id,
          content: entry.content ?? "内容",
          source: "MAT-001",
          related_requirements: [],
          status: entry.status,
          flow_stage: entry.flowStage,
          secondary_type: entry.secondaryType,
          key_points: entry.keyPoints ?? [],
          line: 3,
          issues: [],
        })),
    })),
    stage_docs: [],
    archive_docs: [],
    validation_issues: [],
  };
  return parseKnowledgeBase(raw)!;
}

const EXTRACTED_MATERIAL: MaterialSeed = {
  status: "已处理",
  extracted: true,
  searchableText: "客户希望支持导出。",
};

/** Confirmed entries covering all 6 categories and all 21 standard outline items. */
const COMPLETE_ENTRIES: readonly EntrySeed[] = [
  { id: "RL-001", category: "role_responsibility", status: "已确认" },
  {
    id: "BP-001",
    category: "business_process",
    status: "已确认",
    flowStage: "AS-IS",
    title: "核心流程 异常例外 量级频次",
  },
  {
    id: "BP-002",
    category: "business_process",
    status: "已确认",
    flowStage: "TO-BE",
    title: "目标流程 收益指标",
  },
  {
    id: "BP-003",
    category: "business_process",
    status: "已确认",
    secondaryType: "系统",
    title: "系统清单",
  },
  {
    id: "BP-004",
    category: "business_process",
    status: "已确认",
    secondaryType: "数据对象",
    title: "数据对象",
  },
  { id: "BR-001", category: "business_rule", status: "已确认", title: "权限审批规则" },
  { id: "TM-001", category: "business_term", status: "已确认", title: "同义词缩写别名 口径差异" },
  { id: "PN-001", category: "pain_goal", status: "已确认", title: "痛点 目标指标 风险依赖" },
  { id: "OQ-001", category: "open_question", status: "已确认" },
];

const ONE_CONFIRMED_PER_CATEGORY: readonly EntrySeed[] = CATEGORY_META.map(([category]) => ({
  id: `${category}-1`,
  category,
  status: "已确认",
}));

function change(
  entry: Partial<EntryChangeInfo> & Pick<EntryChangeInfo, "change">,
): EntryChangeInfo {
  return {
    docId: "doc-br",
    revision: 2,
    versionNumber: 2,
    previousVersion: 1,
    changedFields: [],
    ...entry,
  };
}

describe("KNOWLEDGE_COVERAGE_CATEGORIES", () => {
  it("lists the six standard knowledge categories in catalog order", () => {
    expect(KNOWLEDGE_COVERAGE_CATEGORIES.map((category) => category.title)).toEqual([
      "业务流程",
      "业务规则",
      "业务术语",
      "角色与职责",
      "业务痛点与目标",
      "待确认问题",
    ]);
  });
});

describe("buildKnowledgeCoverage", () => {
  it("counts only confirmed entries as covered and separates pending review from missing", () => {
    const catalog = catalogFixture({
      materials: [EXTRACTED_MATERIAL],
      entries: [
        { id: "BR-001", status: "已确认", category: "business_rule" },
        { id: "BR-002", status: "待确认", category: "business_rule" },
        { id: "OQ-001", status: "待确认", category: "open_question" },
        { id: "TM-001", status: "已废弃", category: "business_term" },
      ],
    });
    const coverage = buildKnowledgeCoverage({ catalog });

    expect(coverage.state).toBe("partial");
    expect(coverage.coveredCategories).toBe(1);
    expect(coverage.categoryCount).toBe(6);
    expect(coverage.pendingReviewCategories).toBe(1);
    expect(coverage.missingCategories).toEqual([
      "business_process",
      "business_term",
      "role_responsibility",
      "pain_goal",
    ]);
    expect(coverage.percent).toBe(17);
    expect(coverage.canShowFull).toBe(false);
    expect(coverage.categoryCoverage.find((item) => item.key === "business_rule")).toMatchObject({
      title: "业务规则",
      count: 2,
      confirmedCount: 1,
      pendingReviewCount: 1,
      state: "covered",
      covered: true,
    });
    expect(coverage.categoryCoverage.find((item) => item.key === "open_question")).toMatchObject({
      count: 1,
      confirmedCount: 0,
      pendingReviewCount: 1,
      state: "pending_review",
      covered: false,
    });
    expect(coverage.categoryCoverage.find((item) => item.key === "business_term")).toMatchObject({
      count: 0,
      state: "missing",
      covered: false,
    });
  });

  it("never counts a conflicted entry as covered", () => {
    const catalog = catalogFixture({
      materials: [EXTRACTED_MATERIAL],
      entries: [{ id: "BR-001", status: "待确认", category: "business_rule" }],
    });
    const changes = { "BR-001": change({ change: "conflict", conflict: true }) };
    const coverage = buildKnowledgeCoverage({ catalog, changes });

    expect(coverage.coveredCategories).toBe(0);
    expect(coverage.pendingReviewCategories).toBe(1);
    const businessRule = coverage.categoryCoverage.find((item) => item.key === "business_rule");
    expect(businessRule?.state).toBe("pending_review");
  });

  it("is complete only when all six categories are confirmed, the outline is covered and no material blocks", () => {
    const catalog = catalogFixture({
      materials: [EXTRACTED_MATERIAL],
      entries: COMPLETE_ENTRIES,
    });
    const coverage = buildKnowledgeCoverage({ catalog });

    expect(coverage.state).toBe("complete");
    expect(coverage.percent).toBe(100);
    expect(coverage.coveredCategories).toBe(6);
    expect(coverage.pendingReviewCategories).toBe(0);
    expect(coverage.missingCategories).toEqual([]);
    expect(coverage.outline).toMatchObject({ covered: 21, total: 21, missing: 0, percent: 100 });
    expect(coverage.outline.groups).toHaveLength(7);
    expect(coverage.refinement.blocking).toBe(0);
    expect(coverage.canShowFull).toBe(true);
  });

  it("exposes the outline percent and 7 group progress bars as the primary caliber", () => {
    const catalog = catalogFixture({
      materials: [EXTRACTED_MATERIAL],
      entries: COMPLETE_ENTRIES,
    });
    const coverage = buildKnowledgeCoverage({ catalog });

    expect(coverage.outline.percent).toBe(100);
    expect(coverage.outline.groups.map((group) => group.groupId)).toEqual([
      "role_org",
      "process_asis",
      "process_tobe",
      "system_data",
      "rules",
      "terms",
      "pain_goal",
    ]);
    for (const group of coverage.outline.groups) {
      expect(group.covered).toBe(group.total);
      expect(group.percent).toBe(100);
    }
  });

  it("keeps the outline percent below 100 whenever the state is not complete", () => {
    const catalog = catalogFixture({
      materials: [EXTRACTED_MATERIAL],
      entries: ONE_CONFIRMED_PER_CATEGORY,
    });
    const coverage = buildKnowledgeCoverage({ catalog });

    expect(coverage.state).toBe("partial");
    expect(coverage.outline.percent).toBeLessThan(100);
    expect(coverage.outline.missing).toBeGreaterThan(0);
  });

  it("degrades to pending when a material is still unextracted, even with full confirmed knowledge", () => {
    const catalog = catalogFixture({
      materials: [
        {
          status: "待处理",
          extracted: false,
          searchableText: "客户访谈记录。",
        },
      ],
      entries: COMPLETE_ENTRIES,
    });
    const coverage = buildKnowledgeCoverage({ catalog });

    expect(coverage.state).toBe("pending");
    expect(coverage.canShowFull).toBe(false);
    expect(coverage.refinement.unextracted).toBe(1);
    expect(coverage.refinement.blocking).toBe(1);
    expect(coverage.coveredCategories).toBe(6);
  });

  it("degrades to partial when the standard outline still has missing items", () => {
    const catalog = catalogFixture({
      materials: [EXTRACTED_MATERIAL],
      entries: ONE_CONFIRMED_PER_CATEGORY,
    });
    const coverage = buildKnowledgeCoverage({ catalog });

    expect(coverage.coveredCategories).toBe(6);
    expect(coverage.outline.missing).toBeGreaterThan(0);
    expect(coverage.state).toBe("partial");
    expect(coverage.canShowFull).toBe(false);
  });

  it("derives parsing, parse-failed, unextracted and not-extractable material counts", () => {
    const catalog = catalogFixture({
      materials: [
        { parseStatus: "解析中" },
        { parseStatus: "导入中" },
        { parseStatus: "解析失败", parseError: "读取失败，可重试" },
        { status: "待处理", extracted: false, searchableText: "   " },
        { status: "待处理", extracted: false, searchableText: "有正文但未提炼" },
        EXTRACTED_MATERIAL,
      ],
    });
    const refinement = deriveCoverageRefinement(catalog);

    expect(refinement).toEqual({
      parsing: 2,
      parseFailed: 1,
      unextracted: 1,
      extracting: 0,
      extractionFailed: 0,
      notExtractable: 1,
      blocking: 5,
    });
    expect(buildKnowledgeCoverage({ catalog }).state).toBe("pending");
  });

  it("handles a missing or empty catalog as empty", () => {
    const coverage = buildKnowledgeCoverage({ catalog: null });

    expect(coverage.state).toBe("empty");
    expect(coverage.percent).toBe(0);
    expect(coverage.coveredCategories).toBe(0);
    expect(coverage.categoryCount).toBe(0);
    expect(coverage.pendingReviewCategories).toBe(0);
    expect(coverage.missingCategories).toEqual([]);
    expect(coverage.categoryCoverage).toEqual([]);
    expect(coverage.outline).toMatchObject({ covered: 0, total: 21, missing: 21, percent: 0 });
    expect(coverage.outline.groups).toHaveLength(7);
    expect(coverage.canShowFull).toBe(false);
  });
});

describe("resolveCoverageRefinement", () => {
  it("overlays MULT-251 refinement summary fields and re-sums blocking counts", () => {
    const catalog = catalogFixture({ materials: [] });
    const summary = {
      parsingCount: 1,
      parseFailedCount: 2,
      unextractedReadyCount: 3,
      extractingCount: 1,
      failedRetryableCount: 2,
      failedManualCount: 1,
      notExtractableCount: 0,
    };
    const refinement = resolveCoverageRefinement(catalog, summary);

    expect(refinement).toEqual({
      parsing: 1,
      parseFailed: 2,
      unextracted: 3,
      extracting: 1,
      extractionFailed: 3,
      notExtractable: 0,
      blocking: 10,
    });

    const coverage = buildKnowledgeCoverage({ catalog, refinement: summary });
    expect(coverage.state).toBe("pending");
    expect(coverage.canShowFull).toBe(false);
  });

  it("falls back to catalog-derived counts for fields the refinement summary omits", () => {
    const catalog = catalogFixture({
      materials: [
        { status: "待处理", extracted: false, searchableText: "有正文但未提炼" },
      ],
    });
    const refinement = resolveCoverageRefinement(catalog, { parsingCount: 0 });

    expect(refinement.parsing).toBe(0);
    expect(refinement.unextracted).toBe(1);
    expect(refinement.blocking).toBe(1);
  });

  it("derives counts from the catalog when no refinement summary is supplied", () => {
    const catalog = catalogFixture({
      materials: [{ parseStatus: "解析失败", parseError: "无法读取文本层" }],
    });
    expect(resolveCoverageRefinement(catalog)).toEqual(deriveCoverageRefinement(catalog));
    expect(resolveCoverageRefinement(catalog, null).parseFailed).toBe(1);
  });
});
