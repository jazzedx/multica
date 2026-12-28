// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  GAP_CATEGORY_SHORT_LABELS,
  STANDARD_OUTLINE,
  applyAutoMatches,
  buildClosureSummaries,
  buildFollowUpDocContent,
  buildFollowUpExport,
  buildFollowUpItems,
  buildOutlineCoverage,
  deriveGaps,
  followUpDocTitle,
  gapSourceLabel,
  markFollowUpAnswered,
  matchFollowUpMaterials,
  parseFollowUpDoc,
  revertFollowUpAnswer,
  type GapItem,
} from "./gap-model";
import type {
  EntryChangeInfo,
  KnowledgeBaseCategory,
  KnowledgeBaseEntry,
  KnowledgeBaseMaterial,
  ProjectKnowledgeBase,
} from "./model";

function entry(overrides: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry {
  return {
    id: "BR-001",
    title: "超期退货规则",
    content: "7 天内可退货",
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
    sourceMaterialIds: ["MAT-001"],
    line: 1,
    issues: [],
    ...overrides,
  };
}

function category(key: string, prefix: string, entries: KnowledgeBaseEntry[]): KnowledgeBaseCategory {
  return {
    key,
    title: key,
    prefix,
    documents: [{ id: `doc-${key}`, title: key, revision: 1, folderId: "f-know" }],
    entries,
  };
}

function catalog(knowledge: KnowledgeBaseCategory[], materials: KnowledgeBaseMaterial[] = []): ProjectKnowledgeBase {
  return {
    projectId: "p1",
    projectName: "华东仓储 WMS 升级",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: "f-root", title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: "f-project", title: "华东仓储 WMS 升级 (p1)", parentId: "f-root", exists: true },
      folders: {
        materials: { id: "f-mat", title: "01 原始素材", parentId: "f-project", exists: true },
        knowledge: { id: "f-know", title: "02 业务知识", parentId: "f-project", exists: true },
        stages: { id: "f-stage", title: "03 阶段文档", parentId: "f-project", exists: true },
        archive: { id: "f-arch", title: "04 复盘归档", parentId: "f-project", exists: true },
      },
      indexDoc: null,
    },
    materials,
    knowledge,
    archiveDocs: [],
    stageDocs: [],
    validationIssues: [],
  };
}

function material(overrides: Partial<KnowledgeBaseMaterial> = {}): KnowledgeBaseMaterial {
  return {
    docId: "doc-mat",
    docTitle: "MAT-001 访谈",
    revision: 1,
    materialId: "MAT-001",
    name: "访谈",
    materialType: "访谈纪要",
    source: "客户现场",
    collectedAt: "2026-12-01",
    relatedRequirements: [],
    status: "已处理",
    sourceDocIds: [],
    searchableText: "",
    attachments: [],
    issues: [],
    extracted: true,
    extractedEntryIds: [],
    ...overrides,
  };
}

describe("STANDARD_OUTLINE", () => {
  it("covers 7 groups and 21 items with stable ids", () => {
    expect(STANDARD_OUTLINE).toHaveLength(21);
    expect(new Set(STANDARD_OUTLINE.map((item) => item.groupId)).size).toBe(7);
    expect(new Set(STANDARD_OUTLINE.map((item) => item.id)).size).toBe(21);
    expect(STANDARD_OUTLINE.find((item) => item.id === "process_asis.core_flow")?.group).toBe(
      "业务流程（AS-IS）",
    );
    expect(STANDARD_OUTLINE.find((item) => item.id === "system_data.systems")?.secondaryType).toBe(
      "系统",
    );
  });
});

describe("buildOutlineCoverage", () => {
  it("matches category, flow stage, secondary type and keywords; skips deprecated entries", () => {
    const knowledge = [
      category("business_process", "BP", [
        entry({ id: "BP-001", title: "门店退货流程", flowStage: "AS-IS", status: "已确认" }),
        entry({ id: "BP-002", title: "异常退货流程", content: "例外场景", flowStage: "AS-IS" }),
        entry({ id: "BP-003", title: "旧流程", flowStage: "AS-IS", status: "已废弃" }),
        entry({ id: "BP-004", title: "WMS 系统", flowStage: "AS-IS", secondaryType: "系统" }),
        entry({ id: "BP-005", title: "目标退货流程", flowStage: "TO-BE" }),
      ]),
      category("business_rule", "BR", [
        entry({ id: "BR-001", title: "退货规则", status: "已确认" }),
      ]),
      category("open_question", "OQ", [
        entry({ id: "OQ-001", title: "发票规则", status: "待确认" }),
      ]),
    ];
    const coverage = buildOutlineCoverage(catalog(knowledge));
    const item = (id: string) =>
      coverage.groups
        .flatMap((group) => group.items)
        .find((candidate) => candidate.item.id === id)!;

    expect(item("process_asis.core_flow").entryIds).toEqual(["BP-001", "BP-002", "BP-004"]);
    expect(item("process_asis.core_flow").entryRefs).toEqual([
      { id: "BP-001", title: "门店退货流程" },
      { id: "BP-002", title: "异常退货流程" },
      { id: "BP-004", title: "WMS 系统" },
    ]);
    expect(item("process_asis.exceptions").entryIds).toEqual(["BP-002"]);
    expect(item("process_asis.volume").covered).toBe(false);
    expect(item("system_data.systems").entryIds).toEqual(["BP-004"]);
    expect(item("process_tobe.target_flow").entryIds).toEqual(["BP-005"]);
    expect(item("rules.key_rules").entryIds).toEqual(["BR-001"]);
    // OQ entries never cover business outline items.
    expect(item("terms.definitions").covered).toBe(false);
    // Group and total percentages are rounded.
    const asis = coverage.groups.find((group) => group.groupId === "process_asis")!;
    expect(asis.covered).toBe(2);
    expect(asis.total).toBe(3);
    expect(asis.percent).toBe(67);
    expect(coverage.covered).toBeGreaterThan(0);
    expect(coverage.missing.every((missing) => !missing.covered)).toBe(true);
  });

  it("returns 0% and every item missing without a catalog", () => {
    const coverage = buildOutlineCoverage(null);
    expect(coverage.covered).toBe(0);
    expect(coverage.percent).toBe(0);
    expect(coverage.missing).toHaveLength(21);
  });
});

describe("deriveGaps", () => {
  it("derives missing, conflict and customer-confirmation items", () => {
    const knowledge = [
      category("business_rule", "BR", [
        entry({
          id: "BR-001",
          title: "先进先出口径",
          conflict: "两种说法不一致",
          evidenceRefs: ["MAT-001", "MAT-002"],
          status: "待确认",
        }),
        entry({
          id: "BR-002",
          title: "已确认规则",
          status: "已确认",
        }),
      ]),
      category("open_question", "OQ", [
        entry({ id: "OQ-001", title: "发票类型", content: "电子发票还是纸质发票？", status: "待确认" }),
        entry({
          id: "OQ-002",
          title: "待客户确认：超期特批",
          content: "待客户确认",
          status: "待确认",
        }),
      ]),
    ];
    const changes: Record<string, EntryChangeInfo> = {
      "BR-001": {
        change: "conflict",
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: [],
        conflict: true,
        conflictReason: "服务端冲突原因",
      },
    };
    const gaps = deriveGaps(catalog(knowledge), changes);

    expect(gaps.missing).toHaveLength(19);
    expect(gaps.missing[0]!.id).toBe("GAP-M-role_org.responsibility");
    expect(gaps.missing[0]!.reason).toContain("未覆盖");
    expect(gaps.missing[0]!.basis).toContain("提纲覆盖度");

    expect(gaps.conflicts).toHaveLength(1);
    expect(gaps.conflicts[0]!.id).toBe("GAP-C-BR-001");
    expect(gaps.conflicts[0]!.reason).toBe("两种说法不一致");
    expect(gaps.conflicts[0]!.refs).toContain("MAT-001");

    expect(gaps.customers).toHaveLength(1);
    expect(gaps.customers[0]!.id).toBe("GAP-Q-OQ-001");
    expect(gaps.customers[0]!.reason).toBe("电子发票还是纸质发票？");
    expect(gaps.customers[0]!.question).toContain("电子发票还是纸质发票？");
  });

  it("marks conflict items deferred to customer and excludes the deferred OQ", () => {
    const knowledge = [
      category("business_rule", "BR", [
        entry({
          id: "BR-001",
          title: "先进先出口径",
          arbitration: "待客户确认",
          conflict: "两种说法不一致",
        }),
      ]),
      category("open_question", "OQ", [
        entry({ id: "OQ-003", title: "待客户确认：先进先出口径", status: "待确认" }),
      ]),
    ];
    const changes: Record<string, EntryChangeInfo> = {
      "BR-001": {
        change: "conflict",
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: [],
        conflict: true,
      },
    };
    const gaps = deriveGaps(catalog(knowledge), changes);
    expect(gaps.conflicts).toHaveLength(1);
    expect(gaps.conflicts[0]!.deferred).toBe(true);
    expect(gaps.customers).toHaveLength(0);
  });

  it("uses the change conflict reason when the entry has no conflict note", () => {
    const knowledge = [
      category("business_rule", "BR", [entry({ id: "BR-009", title: "规则" })]),
    ];
    const changes: Record<string, EntryChangeInfo> = {
      "BR-009": {
        change: "conflict",
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: [],
        conflict: true,
        conflictReason: "跨材料口径冲突",
      },
    };
    const gaps = deriveGaps(catalog(knowledge), changes);
    expect(gaps.conflicts[0]!.reason).toBe("跨材料口径冲突");
  });
});

function sampleGaps(): GapItem[] {
  return [
    {
      id: "GAP-M-process_asis.core_flow",
      kind: "missing",
      title: "核心业务流程",
      reason: "提纲「业务流程（AS-IS） · 核心业务流程」未覆盖",
      basis: "组覆盖度 0%",
      refs: ["提纲:process_asis.core_flow"],
      outlineItemId: "process_asis.core_flow",
      question: "关于「业务流程（AS-IS） · 核心业务流程」：目前核心业务流程是怎么做的？",
    },
    {
      id: "GAP-C-BR-001",
      kind: "conflict",
      title: "先进先出口径",
      reason: "两种说法不一致",
      basis: "知识页「BR-001」有显式冲突信号",
      refs: ["BR-001", "MAT-002"],
      entryId: "BR-001",
      question: "关于「先进先出口径」：两种说法不一致，实际以哪个为准？在哪些场景适用？",
    },
    {
      id: "GAP-Q-OQ-001",
      kind: "customer",
      title: "发票类型",
      reason: "电子发票还是纸质发票？",
      basis: "待确认问题 OQ-001",
      refs: ["OQ-001"],
      entryId: "OQ-001",
      question: "关于「发票类型」：电子发票还是纸质发票？",
    },
  ];
}

describe("follow-up list generation and persistence", () => {
  it("numbers items P-01…, preserves ids and answer state on regeneration", () => {
    const gaps = sampleGaps();
    const first = buildFollowUpItems({ gaps });
    expect(first.map((item) => item.id)).toEqual(["P-01", "P-02", "P-03"]);
    expect(first[1]!.sourceRefs).toEqual(["BR-001", "MAT-002"]);

    const answered = markFollowUpAnswered({
      meta: { projectName: "项目", generatedAt: "2026-12-25", materialSnapshot: [], items: first, closure: [] },
      itemId: "P-02",
      materialId: "MAT-004",
      actor: "张敏",
      at: new Date(2026, 11, 25),
    });
    const regenerated = buildFollowUpItems({ gaps: [gaps[0]!, gaps[1]!], existing: answered.items });
    expect(regenerated[0]!.id).toBe("P-01");
    expect(regenerated[1]!.id).toBe("P-02");
    expect(regenerated[1]!.status).toBe("answered");
    expect(regenerated[1]!.answerMaterialId).toBe("MAT-004");
    // Unselected existing items stay after the selected ones.
    expect(regenerated.map((item) => item.id)).toEqual(["P-01", "P-02", "P-03"]);
    expect(regenerated[2]!.gapId).toBe("GAP-Q-OQ-001");

    const added = buildFollowUpItems({
      gaps: [sampleGaps()[2]!],
      existing: first,
    });
    expect(added.find((item) => item.gapId === "GAP-Q-OQ-001")?.id).toBe("P-03");
  });

  it("round-trips the doc content through parseFollowUpDoc", () => {
    const items = markFollowUpAnswered({
      meta: { projectName: "华东仓储 WMS 升级", generatedAt: "2026-12-25", materialSnapshot: ["MAT-001", "MAT-002"], items: buildFollowUpItems({ gaps: sampleGaps() }), closure: [], relatedRequirements: ["MULT-101"] },
      itemId: "P-02",
      materialId: "MAT-004",
      actor: "张敏",
      at: new Date(2026, 11, 25),
    });
    const content = buildFollowUpDocContent(items);
    expect(content).toContain("- 文档类型：追问清单");
    expect(content).toContain("- 项目：华东仓储 WMS 升级");
    expect(content).toContain("- 清单版本：v2");
    expect(content).toContain("- 状态/版本说明：v2 · 未回答 2 / 已回答 1");
    expect(content).toContain("- [ ] P-01 · 缺失项 ·");
    expect(content).toContain("- [x] P-02 · 冲突项 ·");
    expect(content).toContain("（已回答：MAT-004 · 2026-12-25）");
    expect(content).toContain("- 来源知识条目：");
    expect(content).toContain("BR-001");

    const parsed = parseFollowUpDoc(content);
    expect(parsed.projectName).toBe("华东仓储 WMS 升级");
    expect(parsed.generatedAt).toBe("2026-12-25");
    expect(parsed.materialSnapshot).toEqual(["MAT-001", "MAT-002"]);
    expect(parsed.relatedRequirements).toEqual(["MULT-101"]);
    expect(parsed.items).toHaveLength(3);
    expect(parsed.items[0]).toMatchObject({
      id: "P-01",
      gapId: "GAP-M-process_asis.core_flow",
      kind: "missing",
      status: "open",
      question: "关于「业务流程（AS-IS） · 核心业务流程」：目前核心业务流程是怎么做的？",
      sourceRefs: ["提纲:process_asis.core_flow"],
    });
    expect(parsed.items[1]).toMatchObject({
      id: "P-02",
      gapId: "GAP-C-BR-001",
      kind: "conflict",
      status: "answered",
      answerMaterialId: "MAT-004",
      answeredAt: "2026-12-25",
    });
    expect(parsed.items[2]).toMatchObject({
      gapId: "GAP-Q-OQ-001",
      kind: "customer",
      status: "open",
    });
    expect(parsed.formatVersion).toBe(2);
    expect(parsed.closure).toEqual([
      {
        date: "2026-12-25",
        itemId: "P-02",
        materialId: "MAT-004",
        note: "已在 MAT-004 找到回答",
        source: "manual",
        actor: "张敏",
      },
    ]);
  });

  it("parses an empty follow-up doc as empty lists and builds the export", () => {
    const emptyMeta = {
      projectName: "空项目",
      generatedAt: "2026-12-25",
      materialSnapshot: [],
      items: [],
      closure: [],
    };
    const content = buildFollowUpDocContent(emptyMeta);
    const parsed = parseFollowUpDoc(content);
    expect(parsed.items).toEqual([]);
    expect(parsed.closure).toEqual([]);

    const exportText = buildFollowUpExport({
      projectName: "华东仓储 WMS 升级",
      meta: { ...emptyMeta, items: buildFollowUpItems({ gaps: sampleGaps() }) },
    });
    expect(exportText).toContain("# 追问清单 - 华东仓储 WMS 升级");
    expect(exportText).toContain("- 生成日期：2026-12-25");
    expect(exportText).toContain("P-01 · 缺失项");
    expect(exportText).toContain("（来源：BR-001、MAT-002）");
    expect(followUpDocTitle("华东仓储 WMS 升级")).toBe("追问清单 - 华东仓储 WMS 升级");
  });

  it("marks one item answered and appends a closure record without touching other items", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() });
    const meta = {
      projectName: "项目",
      generatedAt: "2026-12-25",
      materialSnapshot: ["MAT-001"],
      items,
      closure: [],
    };
    const next = markFollowUpAnswered({
      meta,
      itemId: "P-03",
      materialId: "MAT-005",
      actor: "李雷",
      at: new Date(2026, 11, 26),
    });
    expect(next.items[0]).toEqual(items[0]);
    expect(next.items[2]).toMatchObject({
      status: "answered",
      answerMaterialId: "MAT-005",
      answeredAt: "2026-12-26",
    });
    expect(next.closure).toHaveLength(1);
    expect(next.closure[0]).toMatchObject({ itemId: "P-03", materialId: "MAT-005", actor: "李雷" });
    expect(markFollowUpAnswered({ meta, itemId: "P-99" })).toBe(meta);
  });
});

describe("matchFollowUpMaterials", () => {
  it("matches open items against materials imported after the snapshot", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() });
    const materials = [
      material({ materialId: "MAT-001", searchableText: "旧材料里提到先进先出" }),
      material({
        materialId: "MAT-004",
        searchableText: "新访谈：门店的先进先出口径是按入库时间先进先出，实际以入库批次为准。",
      }),
      material({ materialId: "MAT-005", searchableText: "完全不相关的内容" }),
    ];
    const matches = matchFollowUpMaterials({
      items,
      materialSnapshot: ["MAT-001"],
      materials,
      gaps: sampleGaps(),
    });
    expect(matches).toHaveLength(1);
    expect(matches[0]!.itemId).toBe("P-02");
    expect(matches[0]!.materialId).toBe("MAT-004");
    expect(matches[0]!.quote).toContain("先进先出");
  });

  it("skips answered items, snapshot materials and treats an empty snapshot as all materials", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() }).map((item) =>
      item.id === "P-02" ? { ...item, status: "answered" as const } : item,
    );
    const materials = [
      material({ materialId: "MAT-001", searchableText: "核心业务流程说明" }),
      material({ materialId: "MAT-002", searchableText: "客户说明：发票类型是电子发票" }),
    ];
    const snapshotMatches = matchFollowUpMaterials({
      items,
      materialSnapshot: ["MAT-001"],
      materials,
      gaps: sampleGaps(),
    });
    // P-02 answered; MAT-001 is in the snapshot so only P-03 hits MAT-002.
    expect(snapshotMatches.map((match) => [match.itemId, match.materialId])).toEqual([
      ["P-03", "MAT-002"],
    ]);
    const allMatches = matchFollowUpMaterials({
      items,
      materialSnapshot: [],
      materials,
      gaps: sampleGaps(),
    });
    expect(allMatches.map((match) => [match.itemId, match.materialId])).toEqual([
      ["P-01", "MAT-001"],
      ["P-03", "MAT-002"],
    ]);
  });
});


describe("MULT-269 gap related refs and prototype wording", () => {
  it("aligns missing, conflict and customer items with the prototype", () => {
    const knowledge = [
      category("business_rule", "BR", [
        entry({ id: "BR-001", title: "先进先出口径", conflict: "冲突说明" }),
      ]),
      category("open_question", "OQ", [
        entry({
          id: "OQ-001",
          title: "盘点频次与差异容忍度",
          content: "现状说月末手工盘点、差异大。\n第二行",
          status: "待确认",
          relatedRequirements: ["REQ-001"],
        }),
      ]),
    ];
    const changes: Record<string, EntryChangeInfo> = {
      "BR-001": {
        change: "conflict",
        docId: "doc-br",
        revision: 2,
        versionNumber: 2,
        previousVersion: 1,
        changedFields: [],
        conflict: true,
      },
    };
    const gaps = deriveGaps(catalog(knowledge), changes);
    const missing = gaps.missing[0]!;
    expect(missing.title).toBe("岗位与职责");
    expect(missing.reason).toBe(
      "没有任何材料涉及「岗位与职责」；提纲「角色与组织 · 岗位与职责」未覆盖。",
    );
    expect(missing.basis).toBe("提纲覆盖度 0%");
    expect(missing.related).toEqual({
      kind: "outline",
      label: "提纲",
      text: "角色与组织 · 岗位与职责",
      id: "role_org.responsibility",
    });

    const conflict = gaps.conflicts[0]!;
    expect(conflict.related).toEqual({
      kind: "entry",
      label: "规则",
      text: "先进先出口径",
      id: "BR-001",
    });
    expect(gapSourceLabel(conflict.related)).toBe("规则：先进先出口径");

    const customer = gaps.customers[0]!;
    expect(customer.reason).toBe("现状说月末手工盘点、差异大。");
    expect(customer.related).toEqual({
      kind: "entry",
      label: "待确认",
      text: "盘点频次与差异容忍度",
      id: "OQ-001",
    });
    expect(customer.secondaryRelated).toEqual({
      kind: "requirement",
      label: "需求",
      text: "REQ-001",
      id: "REQ-001",
    });
    expect(gapSourceLabel(customer.related, customer.secondaryRelated)).toBe(
      "待确认：盘点频次与差异容忍度 · 需求 REQ-001",
    );
    expect(gapSourceLabel(missing.related)).toBe("提纲：角色与组织 · 岗位与职责");

    expect(GAP_CATEGORY_SHORT_LABELS).toMatchObject({
      business_process: "流程",
      business_rule: "规则",
      business_term: "术语",
      role_responsibility: "角色",
      pain_goal: "痛点",
      open_question: "待确认",
    });
  });
});

describe("MULT-269 follow-up v2 serialization, auto matching and closure", () => {
  const materialWith = (overrides: Partial<KnowledgeBaseMaterial> = {}) =>
    material({
      materialId: "MAT-003",
      name: "访谈记录-03",
      docTitle: "MAT-003 访谈记录-03",
      searchableText: "无关内容。\n\n第二段：先进先出口径按入库时间，按批号顺序发料。",
      parseStatus: "已解析",
      ...overrides,
    });

  it("round-trips v2 answered items with anchor, source and material name", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() });
    const base = {
      projectName: "华东仓储 WMS 升级",
      generatedAt: "2026-12-27",
      materialSnapshot: ["MAT-001"],
      items,
      closure: [],
      relatedRequirements: ["MULT-101"],
    };
    const { meta, applied } = applyAutoMatches({
      meta: base,
      matches: [
        {
          itemId: "P-02",
          materialId: "MAT-003",
          anchor: "p-02",
          quote: "按入库时间先进先出",
          keyword: "先进先出",
        },
        {
          itemId: "P-02",
          materialId: "MAT-003",
          anchor: "p-03",
          quote: "重复匹配",
          keyword: "先进先出",
        },
      ],
      materials: [materialWith()],
      at: new Date(2026, 11, 27),
    });
    expect(applied.map((item) => item.id)).toEqual(["P-02"]);
    expect(meta.items[1]).toMatchObject({
      status: "answered",
      answerMaterialId: "MAT-003",
      answerAnchor: "p-02",
      answerSource: "auto",
      answeredAt: "2026-12-27",
      answerQuote: "按入库时间先进先出",
    });
    const content = buildFollowUpDocContent(meta);
    expect(content).toContain("- 清单版本：v2");
    expect(content).toContain("（已回答：MAT-003#p-02 · 2026-12-27 · 自动）");
    expect(content).toContain(
      "- 2026-12-27 · P-02 · 已在《访谈记录-03》中找到回答 · MAT-003#p-02 · 自动匹配",
    );

    const parsed = parseFollowUpDoc(content);
    expect(parsed.formatVersion).toBe(2);
    expect(parsed.items[1]).toMatchObject({
      status: "answered",
      answerMaterialId: "MAT-003",
      answerAnchor: "p-02",
      answerSource: "auto",
      answeredAt: "2026-12-27",
    });
    expect(parsed.closure[0]).toMatchObject({
      itemId: "P-02",
      materialId: "MAT-003",
      materialName: "访谈记录-03",
      answerAnchor: "p-02",
      source: "auto",
      note: "已在《访谈记录-03》中找到回答",
    });

    const exported = buildFollowUpExport({ projectName: "华东仓储 WMS 升级", meta });
    expect(exported).toContain("MAT-003#p-02");
    expect(exported).toContain("已在《访谈记录-03》中找到回答 · MAT-003#p-02 · 自动匹配");
  });

  it("round-trips closure records when material names contain separators", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() });
    const { meta } = applyAutoMatches({
      meta: {
        projectName: "项目",
        generatedAt: "2026-12-25",
        materialSnapshot: ["MAT-001"],
        items,
        closure: [],
      },
      matches: [
        {
          itemId: "P-02",
          materialId: "MAT-003",
          anchor: "p-02",
          quote: "先进先出",
          keyword: "先进先出",
        },
      ],
      materials: [materialWith({ name: "访谈 · 记录/A 03" })],
      at: new Date(2026, 11, 27),
    });
    const parsed = parseFollowUpDoc(buildFollowUpDocContent(meta));
    expect(parsed.items[1]).toMatchObject({
      status: "answered",
      answerMaterialId: "MAT-003",
      answerAnchor: "p-02",
    });
    expect(parsed.closure[0]).toMatchObject({
      itemId: "P-02",
      materialId: "MAT-003",
      materialName: "访谈 · 记录/A 03",
      answerAnchor: "p-02",
      source: "auto",
      note: "已在《访谈 · 记录/A 03》中找到回答",
    });
  });

  it("parses legacy v1 documents without losing fields or throwing", () => {
    const v1 = [
      "- 项目：旧项目",
      "- 关联需求：MULT-101",
      "- 文档类型：追问清单",
      "- 状态/版本说明：v1 · 未回答 0 / 已回答 1",
      "- 来源知识条目：BR-001",
      "- 生成日期：2026-12-26",
      "- 生成时素材：MAT-001",
      "",
      "## 正文",
      "",
      "## 追问清单",
      "",
      "- [x] P-01 · 冲突项 · 旧问句（来源：BR-001）（已回答：MAT-001 · 2026-12-26）",
      "",
      "## 闭环记录",
      "",
      "- 2026-12-26 · P-01 · 已在 MAT-001 找到回答 · 张敏",
      "",
    ].join("\n");
    const parsed = parseFollowUpDoc(v1);
    expect(parsed.formatVersion).toBeUndefined();
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({
      id: "P-01",
      gapId: "GAP-C-BR-001",
      status: "answered",
      answerMaterialId: "MAT-001",
      answeredAt: "2026-12-26",
      answerSource: "manual",
    });
    expect(parsed.items[0]!.answerAnchor).toBeUndefined();
    expect(parsed.closure).toEqual([
      {
        date: "2026-12-26",
        itemId: "P-01",
        materialId: "MAT-001",
        note: "已在 MAT-001 找到回答",
        actor: "张敏",
      },
    ]);
  });

  it("matches paragraph anchors and skips unparsed materials", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() });
    const matches = matchFollowUpMaterials({
      items,
      materialSnapshot: ["MAT-001"],
      materials: [materialWith()],
      gaps: sampleGaps(),
    });
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      itemId: "P-02",
      materialId: "MAT-003",
      anchor: "p-02",
    });
    expect(matches[0]!.quote).toContain("先进先出");
    expect(matches[0]!.keyword.length).toBeGreaterThanOrEqual(2);

    for (const parseStatus of ["导入中", "解析中", "解析失败"]) {
      expect(
        matchFollowUpMaterials({
          items,
          materialSnapshot: ["MAT-001"],
          materials: [materialWith({ parseStatus })],
          gaps: sampleGaps(),
        }),
      ).toEqual([]);
    }
  });

  it("applies auto matches without overwriting answered items and is idempotent", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() }).map((item) =>
      item.id === "P-01"
        ? {
            ...item,
            status: "answered" as const,
            answerMaterialId: "MAT-001",
            answeredAt: "2026-12-25",
            answerSource: "manual" as const,
          }
        : item,
    );
    const meta = {
      projectName: "项目",
      generatedAt: "2026-12-25",
      materialSnapshot: ["MAT-001"],
      items,
      closure: [],
    };
    const first = applyAutoMatches({
      meta,
      matches: [
        {
          itemId: "P-01",
          materialId: "MAT-003",
          anchor: "p-01",
          quote: "核心业务流程",
          keyword: "核心业务流程",
        },
        {
          itemId: "P-02",
          materialId: "MAT-003",
          anchor: "p-02",
          quote: "按入库时间先进先出",
          keyword: "先进先出",
        },
        {
          itemId: "P-02",
          materialId: "MAT-003",
          anchor: "p-03",
          quote: "重复",
          keyword: "先进先出",
        },
      ],
      materials: [materialWith()],
      at: new Date(2026, 11, 27),
    });
    expect(first.applied.map((item) => item.id)).toEqual(["P-02"]);
    expect(first.meta.items[0]).toMatchObject({
      status: "answered",
      answerMaterialId: "MAT-001",
      answerSource: "manual",
    });
    expect(first.meta.items[1]).toMatchObject({
      status: "answered",
      answerMaterialId: "MAT-003",
      answerAnchor: "p-02",
      answerSource: "auto",
    });
    expect(first.meta.closure).toHaveLength(1);

    const second = applyAutoMatches({
      meta: first.meta,
      matches: [
        {
          itemId: "P-02",
          materialId: "MAT-003",
          anchor: "p-02",
          quote: "按入库时间先进先出",
          keyword: "先进先出",
        },
      ],
      materials: [materialWith()],
      at: new Date(2026, 11, 27),
    });
    expect(second.applied).toEqual([]);
    expect(second.meta).toBe(first.meta);
  });

  it("reverts an answered item to open and records the revert closure", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() });
    const { meta } = applyAutoMatches({
      meta: {
        projectName: "项目",
        generatedAt: "2026-12-25",
        materialSnapshot: ["MAT-001"],
        items,
        closure: [],
      },
      matches: [
        {
          itemId: "P-02",
          materialId: "MAT-003",
          anchor: "p-02",
          quote: "按入库时间先进先出",
          keyword: "先进先出",
        },
      ],
      materials: [materialWith()],
      at: new Date(2026, 11, 27),
    });
    const reverted = revertFollowUpAnswer({
      meta,
      itemId: "P-02",
      actor: "张敏",
      at: new Date(2026, 11, 28),
    });
    const item = reverted.items.find((candidate) => candidate.id === "P-02")!;
    expect(item.status).toBe("open");
    expect(item.answerMaterialId).toBeUndefined();
    expect(item.answerAnchor).toBeUndefined();
    expect(item.answerSource).toBeUndefined();
    expect(item.answerQuote).toBeUndefined();
    expect(item.answeredAt).toBeUndefined();
    expect(reverted.closure.at(-1)).toMatchObject({
      date: "2026-12-28",
      itemId: "P-02",
      materialId: "MAT-003",
      materialName: "访谈记录-03",
      answerAnchor: "p-02",
      source: "manual",
      note: "已撤销《访谈记录-03》的回答",
      actor: "张敏",
    });
    const content = buildFollowUpDocContent(reverted);
    expect(content).toContain("撤销回答");
    const parsed = parseFollowUpDoc(content);
    expect(parsed.items.find((candidate) => candidate.id === "P-02")?.status).toBe("open");
    expect(parsed.closure.at(-1)).toMatchObject({
      itemId: "P-02",
      materialId: "MAT-003",
      answerAnchor: "p-02",
      source: "manual",
      note: "已撤销《访谈记录-03》的回答",
    });
    expect(revertFollowUpAnswer({ meta: reverted, itemId: "P-02" })).toBe(reverted);
  });

  it("summarises closure per material with catalog names and identifier fallback", () => {
    const items = buildFollowUpItems({ gaps: sampleGaps() });
    const answered = applyAutoMatches({
      meta: {
        projectName: "项目",
        generatedAt: "2026-12-25",
        materialSnapshot: ["MAT-001"],
        items,
        closure: [],
      },
      matches: [
        {
          itemId: "P-01",
          materialId: "MAT-003",
          anchor: "p-09",
          quote: "核心业务流程",
          keyword: "核心业务流程",
        },
        {
          itemId: "P-02",
          materialId: "MAT-003",
          anchor: "p-12",
          quote: "先进先出",
          keyword: "先进先出",
        },
      ],
      materials: [materialWith()],
      at: new Date(2026, 11, 27),
    }).meta;
    expect(buildClosureSummaries(answered, [materialWith()])).toEqual([
      {
        materialId: "MAT-003",
        materialName: "访谈记录-03",
        total: 3,
        answered: 2,
        anchors: [
          { itemId: "P-01", anchor: "p-09" },
          { itemId: "P-02", anchor: "p-12" },
        ],
      },
    ]);
    expect(buildClosureSummaries(answered, [])[0]).toMatchObject({
      materialId: "MAT-003",
      materialName: "MAT-003",
      total: 3,
      answered: 2,
    });
  });
});
