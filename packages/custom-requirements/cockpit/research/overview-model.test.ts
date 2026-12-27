// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseKnowledgeBase, type EntryChangeInfo } from "./model";
import { buildResearchOverview, formatResearchUpdatedAt, researchProjectDocIds } from "./overview-model";
import {
  formatOverviewActivityTime,
  formatResearchOverviewUpdatedAt,
  parseOverviewTimestamp,
  projectLeadDisplayName,
} from "./overview-model";
import { REQUIREMENT_STATE_PROPERTY_NAME, REQUIREMENT_STATE_OPTIONS } from "./requirement-model";
import type { IssueProperty } from "@multica/core/types";

interface FixtureOptions {
  materials?: number;
  /** Per-material evidence-layer fields, index-aligned with the materials. */
  materialParse?: readonly {
    parse_status?: string;
    parse_error?: string;
    status?: string;
    extracted?: boolean;
    searchable_text?: string;
    parse_updated_at?: string;
  }[];
  entries?: readonly {
    id: string;
    status: string;
    category: string;
    title?: string;
    content?: string;
    source?: string;
    flow_stage?: string;
    secondary_type?: string;
    key_points?: readonly string[];
    updated_at?: string;
    confirmed_at?: string;
    confirmed_by?: string;
    arbitrated_at?: string;
    arbitration?: string;
    conflict?: string;
    source_material_ids?: readonly string[];
    change_log?: readonly { at: string; actor: string; action: string; summary: string }[];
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
          source: entry.source ?? "MAT-001",
          related_requirements: [],
          status: entry.status,
          flow_stage: entry.flow_stage,
          secondary_type: entry.secondary_type,
          key_points: entry.key_points,
          line: 3,
          issues: [],
          updated_at: entry.updated_at,
          confirmed_at: entry.confirmed_at,
          confirmed_by: entry.confirmed_by,
          arbitrated_at: entry.arbitrated_at,
          arbitration: entry.arbitration,
          conflict: entry.conflict,
          source_material_ids: entry.source_material_ids,
          change_log: entry.change_log,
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
    expect(model.coverage.outline).toMatchObject({ covered: 21, total: 21, missing: 0, percent: 100 });
    expect(model.coverage.outline.groups).toHaveLength(7);
    expect(model.outline).toBe(model.coverage.outline);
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

const STATE_DEFINITIONS: readonly IssueProperty[] = [
  {
    id: "prop-state",
    workspace_id: "ws-1",
    name: REQUIREMENT_STATE_PROPERTY_NAME,
    type: "select",
    config: {
      options: Object.values(REQUIREMENT_STATE_OPTIONS).map((option) => ({
        ...option,
        color: "#000000",
      })),
    },
    position: 0,
    archived: false,
    created_at: "",
    updated_at: "",
  },
];

describe("buildResearchOverview knowledge and pending summaries", () => {
  it("splits knowledge states into confirmed, pendingReview, conflict and deprecated", () => {
    const catalog = catalogFixture({
      materials: 1,
      entries: [
        { id: "BR-001", status: "已确认", category: "business_rule" },
        { id: "BR-002", status: "待确认", category: "business_rule" },
        { id: "BR-003", status: "待确认", category: "business_rule" },
        { id: "BR-004", status: "已废弃", category: "business_rule" },
      ],
    });
    const changes: Record<string, EntryChangeInfo> = {
      "BR-003": {
        change: "conflict",
        conflict: true,
        conflictReason: "两种口径不一致",
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: ["content"],
      },
    };
    const model = buildResearchOverview({ catalog, changes, candidates: [] });
    expect(model.knowledgeStates).toEqual({
      confirmed: 1,
      pendingReview: 1,
      conflict: 1,
      deprecated: 1,
    });
    expect(model.knowledgeCount).toBe(3);
    expect(model.confirmedKnowledgeCount).toBe(1);
    expect(model.pendingCount).toBe(1);
    expect(model.conflictCount).toBe(1);
  });

  it("deduplicates pending totals across proposals, conflicts and customer questions", () => {
    const catalog = catalogFixture({
      materials: 1,
      materialParse: [{ parse_status: "已解析", parse_updated_at: "2026-12-20T08:00:00Z" }],
      entries: [
        { id: "BR-001", status: "待确认", category: "business_rule", title: "先进先出" },
        {
          id: "OQ-001",
          status: "待确认",
          category: "open_question",
          title: "发票规则",
          content: "电子发票待确认",
        },
      ],
    });
    const changes: Record<string, EntryChangeInfo> = {
      "BR-001": {
        change: "conflict",
        conflict: true,
        conflictReason: "访谈说按入库时间，手册写按批号",
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: ["content"],
      },
    };
    const proposals = [
      {
        id: "p1",
        kind: "update" as const,
        status: "待审核",
        target: { kind: "update" as const, entryId: "BR-001", title: "先进先出" },
        sources: [{ materialId: "MAT-001" }],
        proposed: { title: "先进先出（修订）" },
        conflict: {
          existing: { content: "按入库时间" },
          incoming: { content: "按批号" },
        },
      },
      {
        id: "p2",
        kind: "update" as const,
        status: "待审核",
        target: { kind: "update" as const, entryId: "OQ-001" },
        sources: [{ materialId: "MAT-001" }],
      },
      {
        id: "p3",
        kind: "new" as const,
        status: "待审核",
        target: { kind: "new" as const, title: "波次拣货" },
        sources: [{ materialId: "MAT-001" }, { materialId: "MAT-999" }],
        proposed: { title: "术语：波次拣货" },
      },
      {
        id: "p4",
        kind: "update" as const,
        status: "已接受",
        target: { kind: "update" as const, entryId: "BR-001" },
        sources: [],
      },
    ];
    const model = buildResearchOverview({
      catalog,
      changes,
      candidates: [],
      proposals,
    });

    expect(model.pending).toEqual({
      total: 3,
      candidateFacts: 3,
      conflicts: 1,
      customerConfirmations: 1,
    });
    expect(model.pendingReviewCount).toBe(3);

    // review → conflict → material → gaps
    expect(model.todos.map((todo) => todo.kind)).toEqual(["review", "conflict", "gaps"]);
    const review = model.todos[0]!;
    expect(review.kind).toBe("review");
    if (review.kind === "review") {
      expect(review.count).toBe(3);
      expect(review.materialNames).toEqual(["访谈"]);
      expect(review.targetTitles).toEqual(["先进先出（修订）", "发票规则", "术语：波次拣货"]);
    }
    const conflict = model.todos[1]!;
    expect(conflict.kind).toBe("conflict");
    if (conflict.kind === "conflict") {
      expect(conflict).toMatchObject({
        entryId: "BR-001",
        entryTitle: "先进先出",
        materialName: "访谈",
        existingSummary: "按入库时间",
        incomingSummary: "按批号",
      });
    }
    const gaps = model.todos[2]!;
    expect(gaps).toMatchObject({
      kind: "gaps",
      customerCount: 1,
      conflictCount: 1,
    });
  });

  it("falls back to the legacy pendingReviewCount and X+Y+Z when proposals are omitted", () => {
    const catalog = catalogFixture({
      materials: 1,
      entries: [
        { id: "BR-001", status: "待确认", category: "business_rule", title: "先进先出" },
      ],
    });
    const changes: Record<string, EntryChangeInfo> = {
      "BR-001": {
        change: "conflict",
        conflict: true,
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: ["content"],
      },
    };
    const model = buildResearchOverview({
      catalog,
      changes,
      candidates: [],
      pendingReviewCount: 2,
    });
    expect(model.pending).toEqual({
      total: 3,
      candidateFacts: 2,
      conflicts: 1,
      customerConfirmations: 0,
    });
  });

  it("truncates conflict summaries to 80 characters and falls back to entry content", () => {
    const longContent = "很长的内容".repeat(30);
    const catalog = catalogFixture({
      materials: 1,
      entries: [
        {
          id: "BR-001",
          status: "待确认",
          category: "business_rule",
          title: "先进先出",
          content: longContent,
          source_material_ids: ["MAT-001"],
        },
      ],
    });
    const changes: Record<string, EntryChangeInfo> = {
      "BR-001": {
        change: "conflict",
        conflict: true,
        conflictReason: "原".repeat(120),
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: ["content"],
      },
    };
    const model = buildResearchOverview({ catalog, changes, candidates: [] });
    const conflict = model.todos.find((todo) => todo.kind === "conflict");
    expect(conflict).toBeTruthy();
    if (conflict?.kind === "conflict") {
      expect(conflict.materialName).toBe("访谈");
      expect(Array.from(conflict.existingSummary)).toHaveLength(80);
      expect(Array.from(conflict.incomingSummary)).toHaveLength(80);
    }
  });
});

describe("buildResearchOverview requirement states", () => {
  function stateProperties(stateId: string) {
    return { "prop-state": stateId };
  }

  it("aggregates six requirement states and counts missing definitions as 候选", () => {
    const states = REQUIREMENT_STATE_OPTIONS;
    const model = buildResearchOverview({
      catalog: catalogFixture({ materials: 1 }),
      candidates: [
        { id: "REQ-1", title: "一", properties: stateProperties(states.候选.id) },
        { id: "REQ-2", title: "二", properties: stateProperties(states.待确认.id) },
        { id: "REQ-3", title: "三", properties: stateProperties(states.已确认.id) },
        { id: "REQ-4", title: "四", properties: stateProperties(states.已排期.id) },
        { id: "REQ-5", title: "五", properties: stateProperties(states.已实现.id) },
        { id: "REQ-6", title: "六", properties: stateProperties(states.已拒绝.id) },
        { id: "REQ-7", title: "无属性" },
        { id: "REQ-8", title: "未知值", properties: stateProperties("unknown-option") },
      ],
      requirementDefinitions: STATE_DEFINITIONS,
    });
    expect(model.requirementStates).toEqual({
      候选: 3,
      待确认: 1,
      已确认: 1,
      已排期: 1,
      已实现: 1,
      已拒绝: 1,
    });
    expect(model.candidateCount).toBe(8);
    expect(model.confirmedRequirementCount).toBe(1);
  });

  it("falls back to 候选 when no definitions are supplied", () => {
    const model = buildResearchOverview({
      catalog: catalogFixture({ materials: 1 }),
      candidates: [{ id: "REQ-1", title: "一", properties: { "prop-state": "anything" } }],
    });
    expect(model.requirementStates["候选"]).toBe(1);
    expect(model.confirmedRequirementCount).toBe(0);
  });
});

describe("buildResearchOverview activity feed", () => {
  it("derives knowledge, material, requirement and review records and dedupes them", () => {
    const changes: Record<string, EntryChangeInfo> = {
      "BR-004": {
        change: "added",
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: ["content"],
      },
    };
    const catalogWithExtra = catalogFixture({
      materials: 2,
      materialParse: [
        { parse_status: "已解析", parse_updated_at: "2026-12-20T08:00:00Z" },
        { parse_status: "解析失败", parse_updated_at: "2026-12-19T08:00:00Z" },
      ],
      entries: [
        {
          id: "BR-001",
          status: "已确认",
          category: "business_rule",
          title: "退款规则",
          change_log: [
            { at: "2026-12-25T10:40:00Z", actor: "张敏", action: "确认", summary: "已确认" },
          ],
          confirmed_at: "2026-12-25T10:40:30Z",
          confirmed_by: "张敏",
        },
        {
          id: "BR-002",
          status: "待确认",
          category: "business_rule",
          title: "发票规则",
          confirmed_at: "2026-12-24T09:00:00Z",
          confirmed_by: "李静",
          arbitrated_at: "2026-12-23T09:00:00Z",
          arbitration: "采用客户口径",
        },
        {
          id: "BR-003",
          status: "待确认",
          category: "business_rule",
          title: "库存盘点",
          updated_at: "2026-12-22T09:00:00Z",
        },
        {
          id: "BR-004",
          status: "待确认",
          category: "business_rule",
          title: "新增规则",
        },
      ],
    });
    const candidates = [
      {
        id: "REQ-004",
        title: "支持按波次批量拣货",
        description:
          "描述\n\n## 需求变更记录\n\n- 2026-12-21 09:30 · 张敏 · 状态：候选 → 待确认\n- 2026-12-21 10:30 · 李静 · 修改了验收标准\n",
        updatedAt: "2026-12-21T11:00:00Z",
      },
      {
        id: "REQ-005",
        title: "无变更记录",
        updatedAt: "2026-12-26T11:00:00Z",
      },
    ];
    const model = buildResearchOverview({
      catalog: catalogWithExtra,
      changes,
      candidates,
      docUpdatedAt: { "doc-br": "2026-12-25T12:00:00Z" },
      requirementDefinitions: STATE_DEFINITIONS,
      reviewRecords: [
        {
          id: "rec-1",
          at: "2026-12-16T08:00:00Z",
          actor: "王五",
          action: "accepted",
          entryId: "BR-002",
        },
        {
          id: "rec-2",
          at: "2026-12-23T12:00:00Z",
          actor: "王五",
          action: "arbitrated",
          entryId: "TM-999",
          decisionCode: "defer_customer",
        },
      ],
    });

    const actions = model.activity.map((item) => item.action);
    expect(actions).toContain("确认");
    expect(actions).toContain("裁决");
    expect(actions).toContain("更新");
    expect(actions).toContain("新增");
    expect(actions).toContain("材料");
    expect(actions).toContain("需求状态");
    expect(actions).toContain("需求变更");
    expect(actions).toContain("需求更新");

    // ConfirmedAt in the same minute as a changeLog record is deduped.
    const confirmItems = model.activity.filter(
      (item) => item.action === "确认" && item.subject === "「退款规则」",
    );
    expect(confirmItems).toHaveLength(1);

    // The persisted BR-002 review record is skipped; the unknown entry falls back.
    const reviewItems = model.activity.filter((item) => item.kind === "review");
    expect(reviewItems).toHaveLength(1);
    expect(reviewItems[0]).toMatchObject({
      action: "裁决",
      subject: "TM-999",
      result: "待客户确认",
    });

    // Sorted descending by time.
    const times = model.activity.map((item) => parseOverviewTimestamp(item.at)!);
    const sorted = [...times].sort((left, right) => right - left);
    expect(times).toEqual(sorted);
  });

  it("caps the activity feed at 10 items and ignores invalid timestamps", () => {
    const entries = Array.from({ length: 12 }, (_, index) => ({
      id: `BR-${String(index + 1).padStart(3, "0")}`,
      status: "已确认",
      category: "business_rule",
      title: `规则${index + 1}`,
      updated_at: `2026-12-${String(index + 1).padStart(2, "0")}T08:00:00Z`,
    }));
    entries.push({
      id: "BR-999",
      status: "已确认",
      category: "business_rule",
      title: "非法时间",
      updated_at: "not-a-date",
    } as never);
    const catalog = catalogFixture({ materials: 1, entries });
    const model = buildResearchOverview({ catalog, candidates: [] });
    expect(model.activity).toHaveLength(10);
    expect(model.activity.some((item) => item.subject.includes("非法时间"))).toBe(false);
    expect(model.activity[0]?.at).toBe("2026-12-12T08:00:00.000Z");
  });
});

describe("overview time formatting and project lead", () => {
  const now = new Date(2026, 11, 27, 10, 0, 0);

  it("parses ISO and local timestamps and rejects invalid values", () => {
    const iso = parseOverviewTimestamp("2026-12-27T01:00:00Z");
    expect(iso).toBe(Date.parse("2026-12-27T01:00:00Z"));
    const local = new Date(2026, 11, 27, 9, 30).getTime();
    expect(parseOverviewTimestamp("2026-12-27 09:30")).toBe(local);
    expect(parseOverviewTimestamp("")).toBeNull();
    expect(parseOverviewTimestamp(null)).toBeNull();
    expect(parseOverviewTimestamp("2026-13-40 25:61")).toBeNull();
    expect(parseOverviewTimestamp("nope")).toBeNull();
  });

  it("formats header updated time relative to local calendar days", () => {
    expect(formatResearchOverviewUpdatedAt(new Date(2026, 11, 27, 9, 5).toISOString(), now)).toBe(
      "今天 09:05",
    );
    expect(formatResearchOverviewUpdatedAt(new Date(2026, 11, 26, 9, 5).toISOString(), now)).toBe(
      "昨天 09:05",
    );
    expect(formatResearchOverviewUpdatedAt(new Date(2026, 10, 5, 9, 5).toISOString(), now)).toBe(
      "11-05 09:05",
    );
    expect(formatResearchOverviewUpdatedAt(new Date(2025, 11, 5, 9, 5).toISOString(), now)).toBe(
      "2025-12-05 09:05",
    );
    expect(formatResearchOverviewUpdatedAt(null, now)).toBeNull();
    expect(formatResearchOverviewUpdatedAt("nope", now)).toBeNull();
  });

  it("formats activity times relative to local calendar days", () => {
    expect(formatOverviewActivityTime(new Date(2026, 11, 27, 9, 5).toISOString(), now)).toBe(
      "09:05",
    );
    expect(formatOverviewActivityTime(new Date(2026, 11, 26, 9, 5).toISOString(), now)).toBe(
      "昨天",
    );
    expect(formatOverviewActivityTime(new Date(2026, 10, 5, 9, 5).toISOString(), now)).toBe(
      "11-05",
    );
    expect(formatOverviewActivityTime(new Date(2025, 10, 5, 9, 5).toISOString(), now)).toBe(
      "2025-11-05",
    );
    expect(formatOverviewActivityTime("nope", now)).toBeNull();
  });

  it("resolves the project lead display name", () => {
    const members = [{ user_id: "u1", name: "张敏" }];
    expect(projectLeadDisplayName({ lead_type: "member", lead_id: "u1" }, members)).toBe("张敏");
    expect(projectLeadDisplayName({ lead_type: "member", lead_id: "u2" }, members)).toBeNull();
    expect(projectLeadDisplayName({ lead_type: "agent", lead_id: "a1" }, members)).toBe("智能体");
    expect(projectLeadDisplayName({ lead_type: null, lead_id: null }, members)).toBeNull();
  });
});
describe("buildResearchOverview refinement passthrough", () => {
  it("preserves a full refinement summary and ignores partial coverage input", () => {
    const refinement = {
      readyCount: 3,
      extractedCount: 1,
      draftPendingCount: 1,
      extractingCount: 1,
      failedRetryableCount: 0,
      failedManualCount: 0,
      unextractedReadyCount: 0,
      notExtractableCount: 0,
      parseFailedCount: 0,
      parsingCount: 0,
    };
    const full = buildResearchOverview({
      catalog: catalogFixture({ materials: 3 }),
      candidates: [],
      refinement,
    });
    expect(full.refinement).toEqual(refinement);
    const partial = buildResearchOverview({
      catalog: catalogFixture({ materials: 3 }),
      candidates: [],
      refinement: { unextractedReadyCount: 2 },
    });
    expect(partial.refinement).toBeNull();
    expect(partial.coverage.refinement.unextracted).toBe(2);
  });
});
