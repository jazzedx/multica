import { describe, expect, it } from "vitest";
import type {
  KnowledgeBaseCategory,
  KnowledgeBaseEntry,
  KnowledgeDraft,
  ProjectKnowledgeBase,
} from "./model";
import type { DraftMaterialInput } from "./model";
import {
  ARBITRATION_CODES,
  DEFER_ARBITRATION_LABEL,
  DIFF_FIELD_LABELS,
  emptyReviewStore,
  applyReviewDecision,
  arbitrationOptions,
  buildAcceptPayload,
  buildArbitrationPayload,
  buildCandidateFacts,
  buildExtractionBatchSummary,
  buildMarkConflictPayload,
  buildProposalDiff,
  candidateFingerprint,
  collapseWhitespace,
  confidenceRank,
  conflictProposals,
  incrementalCandidates,
  isBatchAcceptable,
  latestExtractionBatchFromStore,
  mergeCandidateFacts,
  migrateLegacyDrafts,
  normalizeProposalTitle,
  parseStoredReviewStore,
  pendingProposalCount,
  pendingProposals,
  proposalConfidence,
  proposalFingerprint,
  proposalInExtractionBatch,
  researchReviewStorageKey,
  reviewHistory,
  serializeReviewStore,
} from "./review-model";
import type { CandidateFact, ChangeProposal, ReviewStore } from "./review-model";

function entry(overrides: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry {
  return {
    id: "BR-001",
    title: "退款规则",
    content: "7 天内可退款。",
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
    line: 0,
    issues: [],
    ...overrides,
  };
}

const CATEGORY_PREFIX: Record<string, string> = {
  business_process: "BP",
  business_rule: "BR",
  business_term: "TM",
  role: "RL",
  pain_goal: "PN",
  open_question: "OQ",
};

function category(key: string, title: string, entries: KnowledgeBaseEntry[]): KnowledgeBaseCategory {
  return {
    key,
    title,
    prefix: CATEGORY_PREFIX[key] ?? key.slice(0, 2).toUpperCase(),
    documents: [{ id: `doc-${key}`, title, revision: 3, folderId: null }],
    entries,
  };
}

function catalog(categories: KnowledgeBaseCategory[]): ProjectKnowledgeBase {
  return {
    projectId: "project-1",
    projectName: "支付中台",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: null, title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: null, title: "支付中台 (project-1)", parentId: null, exists: true },
      folders: {
        materials: { id: null, title: "01 原始素材", parentId: null, exists: true },
        knowledge: { id: null, title: "02 业务知识", parentId: null, exists: true },
        stages: { id: null, title: "03 阶段文档", parentId: null, exists: true },
        archive: { id: null, title: "04 复盘归档", parentId: null, exists: true },
      },
      indexDoc: null,
    },
    materials: [],
    knowledge: categories,
    archiveDocs: [],
    stageDocs: [],
    validationIssues: [],
  };
}

const MATERIAL_TEXT = "客户希望微信渠道也能查询订单。\n\n目前只支持 App 端查询，客户反馈等待时间较长。";

function material(overrides: Partial<DraftMaterialInput> = {}): DraftMaterialInput {
  return {
    materialId: "MAT-001",
    searchableText: MATERIAL_TEXT,
    relatedRequirements: ["MULT-1"],
    ...overrides,
  };
}

function draft(overrides: Partial<KnowledgeDraft> = {}): KnowledgeDraft {
  return {
    category: "business_rule",
    title: "渠道查询",
    content: "客户希望微信渠道也能查询订单",
    source: "MAT-001",
    ...overrides,
  };
}

function fact(overrides: Partial<CandidateFact> = {}): CandidateFact {
  return {
    id: "CF-001",
    materialId: "MAT-001",
    anchor: "p-01",
    evidenceRef: "MAT-001#p-01",
    quote: "客户希望微信渠道也能查询订单。",
    category: "business_rule",
    title: "渠道查询",
    content: "客户希望微信渠道也能查询订单",
    confidence: "高",
    createdAt: "2026-12-24T18:00:00Z",
    fingerprint: "MAT-001|p-01|business_rule|渠道查询|客户希望微信渠道也能查询订单",
    ...overrides,
  };
}

const NOW = "2026-12-24T18:30:00Z";

describe("normalisation and fingerprints", () => {
  it("collapses whitespace including full-width spaces and newlines", () => {
    expect(collapseWhitespace("  退款\n\u3000规则\t ")).toBe("退款 规则");
    expect(collapseWhitespace("")).toBe("");
    expect(collapseWhitespace("a  b")).toBe("a b");
  });

  it("normalises titles: full-width, case and repeated spaces", () => {
    expect(normalizeProposalTitle("  Refund   Policy ")).toBe("refund policy");
    expect(normalizeProposalTitle("Ｒｅｆｕｎｄ　规则")).toBe("refund 规则");
    expect(normalizeProposalTitle("退款规则")).toBe(normalizeProposalTitle(" 退款规则 "));
  });

  it("ranks confidence 高 > 中 > 低", () => {
    expect(confidenceRank("高")).toBeLessThan(confidenceRank("中"));
    expect(confidenceRank("中")).toBeLessThan(confidenceRank("低"));
  });

  it("keeps the candidate fingerprint stable and sensitive to every field", () => {
    const base = {
      materialId: "mat-001",
      anchor: "p-01",
      category: "business_rule",
      title: "渠道 查询",
      content: "客户希望微信渠道也能查询订单",
    };
    const same = candidateFingerprint({ ...base, materialId: "MAT-001", title: "渠道　查询" });
    expect(same).toBe(candidateFingerprint(base));
    expect(candidateFingerprint({ ...base, materialId: "MAT-002" })).not.toBe(same);
    expect(candidateFingerprint({ ...base, anchor: "p-02" })).not.toBe(same);
    expect(candidateFingerprint({ ...base, category: "business_process" })).not.toBe(same);
    expect(candidateFingerprint({ ...base, title: "其他" })).not.toBe(same);
    expect(candidateFingerprint({ ...base, content: "其他内容" })).not.toBe(same);
    // An empty anchor falls back to "-" instead of collapsing the field.
    expect(candidateFingerprint({ ...base, anchor: "" })).toBe(
      "MAT-001|-|business_rule|渠道 查询|客户希望微信渠道也能查询订单",
    );
  });

  it("fingerprints proposals by target and sorted candidate fingerprints", () => {
    const first = fact({ id: "CF-001", fingerprint: "fp-a" });
    const second = fact({ id: "CF-002", fingerprint: "fp-b" });
    const proposal = {
      target: { kind: "update" as const, categoryKey: "business_rule", entryId: "br-001" },
      candidateIds: ["CF-002", "CF-001"],
    };
    expect(proposalFingerprint(proposal, [first, second])).toBe("update:BR-001|fp-a,fp-b");
    expect(
      proposalFingerprint(
        { target: { kind: "new", categoryKey: "business_rule", title: " 新规则 " }, candidateIds: ["CF-001"] },
        [first],
      ),
    ).toBe("new:business_rule:新规则|fp-a");
  });
});

describe("buildCandidateFacts", () => {
  it("anchors a verbatim quote and formats the evidence reference", () => {
    const result = buildCandidateFacts({
      material: material(),
      drafts: [draft({ quote: "目前只支持 App 端查询", confidence: "中" })],
      existing: [],
      decided: new Set(),
      startIndex: 0,
      now: NOW,
    });
    expect(result.nextIndex).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0]).toMatchObject({
      id: "CF-001",
      materialId: "MAT-001",
      anchor: "p-02",
      evidenceRef: "MAT-001#p-02",
      quote: "目前只支持 App 端查询",
      confidence: "中",
      createdAt: NOW,
    });
  });

  it("clears an unmatched quote and forces confidence 低", () => {
    const result = buildCandidateFacts({
      material: material(),
      drafts: [
        draft({ title: "改写引文", content: "客户需要微信查单", quote: "客户需要在微信上查询订单", confidence: "高" }),
        draft({ title: "无引文", content: "只有摘要没有引文" }),
      ],
      existing: [],
      decided: new Set(),
      startIndex: 0,
      now: NOW,
    });
    expect(result.facts).toHaveLength(2);
    expect(result.facts[0]).toMatchObject({ id: "CF-001", anchor: "", evidenceRef: "", confidence: "低" });
    expect(result.facts[1]).toMatchObject({ id: "CF-002", anchor: "", evidenceRef: "", confidence: "低" });
  });

  it("defaults a missing confidence to 中 when a quote is anchored", () => {
    const result = buildCandidateFacts({
      material: material(),
      drafts: [draft({ quote: "客户希望微信渠道也能查询订单。" })],
      existing: [],
      decided: new Set(),
      startIndex: 0,
      now: NOW,
    });
    expect(result.facts[0]!.confidence).toBe("中");
  });

  it("carries secondary type, flow stage and conflict markers", () => {
    const result = buildCandidateFacts({
      material: material(),
      drafts: [
        draft({
          category: "business_process",
          title: "订单查询流程",
          secondaryType: "系统",
          flowStage: "AS-IS",
          conflictWith: "br-001",
          conflictReason: "与现行页面矛盾",
          quote: "客户希望微信渠道也能查询订单。",
        }),
      ],
      existing: [],
      decided: new Set(),
      startIndex: 0,
      now: NOW,
    });
    expect(result.facts[0]).toMatchObject({
      secondaryType: "系统",
      flowStage: "AS-IS",
      conflictWith: "br-001",
      conflictReason: "与现行页面矛盾",
    });
  });

  it("skips fingerprints already present, already decided, or repeated in the batch", () => {
    const fingerprintFor = (title: string, content: string) =>
      candidateFingerprint({ materialId: "MAT-001", anchor: "", category: "business_rule", title, content });
    const existing = [fact({ fingerprint: fingerprintFor("重复", "已存在") })];
    const decided = new Set([fingerprintFor("已决定", "决策过")]);
    const drafts = [
      draft({ title: "重复", content: "已存在" }),
      draft({ title: "已决定", content: "决策过" }),
      draft({ title: "批内重复", content: "同一条" }),
      draft({ title: "批内重复", content: "同一条" }),
      draft({ title: "新条目", content: "新内容" }),
    ];
    const result = buildCandidateFacts({
      material: material(),
      drafts,
      existing,
      decided,
      startIndex: 7,
      now: NOW,
    });
    expect(result.facts.map((item) => [item.id, item.title])).toEqual([
      ["CF-008", "批内重复"],
      ["CF-009", "新条目"],
    ]);
    expect(result.nextIndex).toBe(9);
    expect(result.skipped).toBe(3);
  });

  it("skips an existing fingerprint computed with the same inputs", () => {
    const first = buildCandidateFacts({
      material: material(),
      drafts: [draft({ quote: "客户希望微信渠道也能查询订单。" })],
      existing: [],
      decided: new Set(),
      startIndex: 0,
      now: NOW,
    });
    const second = buildCandidateFacts({
      material: material(),
      drafts: [draft({ quote: "客户希望微信渠道也能查询订单。" })],
      existing: first.facts,
      decided: new Set(),
      startIndex: 1,
      now: NOW,
    });
    expect(second.facts).toEqual([]);
    expect(second.skipped).toBe(1);
    expect(second.nextIndex).toBe(1);
  });

  it("continues numbering from startIndex and trims the quote to 200 characters", () => {
    const longQuote = "客".repeat(260);
    const result = buildCandidateFacts({
      material: material({ searchableText: longQuote }),
      drafts: [draft({ title: "长引文", content: "长", quote: longQuote })],
      existing: [],
      decided: new Set(),
      startIndex: 2,
      now: NOW,
    });
    expect(result.facts[0]!.id).toBe("CF-003");
    expect(result.facts[0]!.quote).toHaveLength(200);
  });
});

describe("mergeCandidateFacts", () => {
  const baseCatalog = () =>
    catalog([
      category("business_rule", "业务规则", [
        entry({
          id: "BR-001",
          title: "退款规则",
          content: "7 天内可退款。",
          status: "已确认",
          evidenceRefs: ["MAT-001#p-01"],
          keyPoints: ["7 天内可退款"],
        }),
      ]),
    ]);

  it("groups an update, a new page and a conflict proposal", () => {
    const candidates: CandidateFact[] = [
      fact({ id: "CF-001", title: "退款规则", content: "14 天内可退款", confidence: "高" }),
      fact({ id: "CF-002", title: "发票规则", content: "开票需 3 个工作日", confidence: "中", evidenceRef: "MAT-002#p-01", materialId: "MAT-002" }),
      fact({ id: "CF-003", title: "退款规则（冲突）", content: "退款 30 天内可退", conflictWith: "br-001", conflictReason: "天数矛盾" }),
    ];
    const result = mergeCandidateFacts({
      candidates,
      catalog: baseCatalog(),
      decided: new Set(),
      existingProposals: [],
      startIndex: 0,
      now: NOW,
    });
    // Ids follow group insertion order; the output order is conflict → update → new.
    expect(result.proposals.map((item) => [item.id, item.kind])).toEqual([
      ["CP-003", "conflict"],
      ["CP-001", "update"],
      ["CP-002", "new"],
    ]);
    const [conflict, update, created] = result.proposals;
    expect(update!.target).toEqual({
      kind: "update",
      entryId: "BR-001",
      categoryKey: "business_rule",
      docId: "doc-business_rule",
    });
    expect(update!.requiresReconfirm).toBe(true);
    expect(update!.proposed.title).toBe("退款规则");
    expect(update!.proposed.content).toBe("14 天内可退款");
    expect(created!.target).toEqual({ kind: "new", categoryKey: "business_rule", title: "发票规则" });
    expect(created!.requiresReconfirm).toBe(false);
    expect(created!.diff.removed).toEqual([]);
    expect(conflict!.target.entryId).toBe("BR-001");
    expect(conflict!.conflict).toMatchObject({
      existing: { entryId: "BR-001", title: "退款规则", content: "7 天内可退款。", evidenceRefs: ["MAT-001#p-01"] },
      incoming: { title: "退款规则（冲突）", content: "退款 30 天内可退", evidenceRefs: ["MAT-001#p-01"] },
      reason: "天数矛盾",
    });
    expect(conflict!.requiresReconfirm).toBe(true);
    expect(result.nextIndex).toBe(3);
  });

  it("defaults the conflict reason when none is given", () => {
    const result = mergeCandidateFacts({
      candidates: [fact({ conflictWith: "BR-001", title: "退款规则" })],
      catalog: baseCatalog(),
      decided: new Set(),
      existingProposals: [],
      startIndex: 0,
      now: NOW,
    });
    expect(result.proposals[0]!.conflict?.reason).toBe("新来源与现行页面口径不一致");
  });

  it("merges multiple sources with sorted evidence refs and de-duplicated quotes", () => {
    const candidates: CandidateFact[] = [
      fact({ id: "CF-001", materialId: "MAT-002", anchor: "p-03", evidenceRef: "MAT-002#p-03", quote: "第二次访谈", confidence: "中", title: "退款规则", content: "14 天内可退款" }),
      fact({ id: "CF-002", materialId: "MAT-001", anchor: "p-01", evidenceRef: "MAT-001#p-01", quote: "第一次访谈", confidence: "高", title: "退款规则", content: "7 天内可退款" }),
      fact({ id: "CF-003", materialId: "MAT-002", anchor: "p-03", evidenceRef: "MAT-002#p-03", quote: "第二次访谈", confidence: "中", title: "退款规则", content: "7 天内可退款" }),
      fact({ id: "CF-004", materialId: "MAT-001", anchor: "p-04", evidenceRef: "MAT-001#p-04", quote: "", confidence: "低", title: "退款规则", content: "7 天内可退款" }),
    ];
    const result = mergeCandidateFacts({
      candidates,
      catalog: catalog([]),
      decided: new Set(),
      existingProposals: [],
      startIndex: 0,
      now: NOW,
    });
    const proposal = result.proposals[0]!;
    expect(proposal.proposed.title).toBe("退款规则");
    // Highest confidence first.
    expect(proposal.proposed.content).toBe("7 天内可退款");
    expect(proposal.proposed.evidenceRefs).toEqual([
      "MAT-001#p-01",
      "MAT-001#p-04",
      "MAT-002#p-03",
    ]);
    expect(proposal.sources).toEqual([
      { materialId: "MAT-001", quotes: [{ quote: "第一次访谈", evidenceRef: "MAT-001#p-01" }, { quote: "", evidenceRef: "MAT-001#p-04" }] },
      { materialId: "MAT-002", quotes: [{ quote: "第二次访谈", evidenceRef: "MAT-002#p-03" }] },
    ]);
    expect(proposal.proposed.keyPoints).toEqual(["7 天内可退款", "14 天内可退款"]);
    expect(proposal.proposed.details).toBe("7 天内可退款\n14 天内可退款");
    expect(proposal.candidateIds).toEqual(["CF-002", "CF-001", "CF-003", "CF-004"]);
  });

  it("takes the first non-empty secondary type and flow stage", () => {
    const result = mergeCandidateFacts({
      candidates: [
        fact({ id: "CF-001", title: "流程", category: "business_process", secondaryType: undefined, flowStage: "TO-BE", confidence: "低" }),
        fact({ id: "CF-002", title: "流程", category: "business_process", secondaryType: "系统", flowStage: "AS-IS", confidence: "高" }),
      ],
      catalog: catalog([]),
      decided: new Set(),
      existingProposals: [],
      startIndex: 0,
      now: NOW,
    });
    expect(result.proposals[0]!.proposed.secondaryType).toBe("系统");
    expect(result.proposals[0]!.proposed.flowStage).toBe("AS-IS");
  });

  it("filters decided candidates and reuses the id of a pending proposal for the same group", () => {
    const candidates: CandidateFact[] = [
      fact({ id: "CF-001", title: "退款规则", content: "14 天内可退款", fingerprint: "fp-decided" }),
      fact({ id: "CF-002", title: "退款规则", content: "14 天内可退款", fingerprint: "fp-open" }),
    ];
    const existingProposal: ChangeProposal = {
      id: "CP-007",
      target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001", docId: "doc-business_rule" },
      kind: "update",
      candidateIds: ["CF-001"],
      sources: [],
      diff: { added: [], removed: [] },
      proposed: { title: "退款规则", content: "7 天内可退款", keyPoints: [], details: "", evidenceRefs: [] },
      status: "待审核",
      requiresReconfirm: true,
      fingerprint: "old",
    };
    const result = mergeCandidateFacts({
      candidates,
      catalog: baseCatalog(),
      decided: new Set(["fp-decided"]),
      existingProposals: [existingProposal],
      startIndex: 1,
      now: NOW,
    });
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]!.id).toBe("CP-007");
    expect(result.proposals[0]!.candidateIds).toEqual(["CF-002"]);
    expect(result.nextIndex).toBe(1);
  });

  it("treats a deprecated page as absent and matches titles case-insensitively", () => {
    const result = mergeCandidateFacts({
      candidates: [
        fact({ id: "CF-001", title: "旧规则", content: "已废弃内容", fingerprint: "fp-1" }),
        fact({ id: "CF-002", title: "refund policy", content: "新内容", fingerprint: "fp-2" }),
      ],
      catalog: catalog([
        category("business_rule", "业务规则", [
          entry({ id: "BR-001", title: "旧规则", status: "已废弃" }),
          entry({ id: "BR-002", title: "Refund Policy", status: "待确认" }),
        ]),
      ]),
      decided: new Set(),
      existingProposals: [],
      startIndex: 0,
      now: NOW,
    });
    const kinds = result.proposals.map((item) => [item.kind, item.target.kind, item.target.entryId ?? ""]);
    expect(kinds).toContainEqual(["new", "new", ""]);
    expect(kinds).toContainEqual(["update", "update", "BR-002"]);
  });

  it("orders proposals of the same kind by highest confidence, then id", () => {
    const result = mergeCandidateFacts({
      candidates: [
        fact({ id: "CF-001", title: "低置信规则", content: "内容一", confidence: "低" }),
        fact({ id: "CF-002", title: "高置信规则", content: "内容二", confidence: "高" }),
        fact({ id: "CF-003", title: "中置信规则", content: "内容三", confidence: "中" }),
        fact({ id: "CF-004", title: "另一高置信规则", content: "内容四", confidence: "高" }),
      ],
      catalog: catalog([]),
      decided: new Set(),
      existingProposals: [],
      startIndex: 0,
      now: NOW,
    });
    expect(result.proposals.map((item) => item.id)).toEqual(["CP-002", "CP-004", "CP-003", "CP-001"]);
  });

  it("does not mark a pending target page for reconfirmation", () => {
    const result = mergeCandidateFacts({
      candidates: [fact({ title: "退款规则" })],
      catalog: catalog([category("business_rule", "业务规则", [entry({ id: "BR-001", title: "退款规则", status: "待确认" })])]),
      decided: new Set(),
      existingProposals: [],
      startIndex: 0,
      now: NOW,
    });
    expect(result.proposals[0]!.requiresReconfirm).toBe(false);
  });
});

describe("buildProposalDiff", () => {
  it("lists every non-empty field as added for a new page", () => {
    const diff = buildProposalDiff({
      title: "发票规则",
      content: "开票需 3 个工作日",
      keyPoints: ["开票需 3 个工作日"],
      details: "开票需 3 个工作日",
      evidenceRefs: ["MAT-002#p-01"],
      secondaryType: "系统",
    });
    expect(diff.removed).toEqual([]);
    expect(diff.added.map((line) => line.field)).toEqual([
      "title",
      "content",
      "details",
      "secondaryType",
      "keyPoints",
      "evidenceRefs",
    ]);
    const byField = Object.fromEntries(diff.added.map((line) => [line.field, line]));
    expect(byField.evidenceRefs!.evidenceRefs).toEqual(["MAT-002#p-01"]);
    expect(byField.title!.evidenceRefs).toEqual(["MAT-002#p-01"]);
    expect(byField.keyPoints!.evidenceRefs).toEqual(["MAT-002#p-01"]);
  });

  it("diffs single-value and list fields against the current page", () => {
    const current = entry({
      title: "退款规则",
      content: "7 天内可退款。",
      details: "",
      keyPoints: ["7 天内可退款"],
      evidenceRefs: ["MAT-001#p-01", "MAT-001#p-02"],
      secondaryType: "系统",
    });
    const diff = buildProposalDiff(
      {
        title: "退款规则（新）",
        content: "7 天内可退款。",
        keyPoints: ["7 天内可退款", "需提供订单号"],
        details: "7 天内可退款。",
        evidenceRefs: ["MAT-001#p-01", "MAT-002#p-03"],
      },
      current,
    );
    expect(diff.added.map((line) => [line.field, line.text])).toEqual([
      ["title", "退款规则（新）"],
      ["details", "7 天内可退款。"],
      ["keyPoints", "需提供订单号"],
      ["evidenceRefs", "MAT-002#p-03"],
    ]);
    expect(diff.removed.map((line) => [line.field, line.text])).toEqual([
      ["title", "退款规则"],
      ["secondaryType", "系统"],
      ["evidenceRefs", "MAT-001#p-02"],
    ]);
    expect(diff.added.find((line) => line.field === "evidenceRefs")!.evidenceRefs).toEqual(["MAT-002#p-03"]);
    expect(diff.removed.find((line) => line.field === "evidenceRefs")!.evidenceRefs).toEqual(["MAT-001#p-02"]);
    expect(diff.added.find((line) => line.field === "title")!.evidenceRefs).toEqual(["MAT-001#p-01", "MAT-002#p-03"]);
  });

  it("returns an empty diff when nothing changed", () => {
    const current = entry({
      title: "退款规则",
      content: "7 天内可退款。",
      details: "7 天内可退款。",
      keyPoints: ["7 天内可退款"],
      evidenceRefs: ["MAT-001#p-01"],
    });
    const diff = buildProposalDiff(
      {
        title: "退款规则",
        content: "7 天内可退款。",
        keyPoints: ["7 天内可退款"],
        details: "7 天内可退款。",
        evidenceRefs: ["MAT-001#p-01"],
      },
      current,
    );
    expect(diff).toEqual({ added: [], removed: [] });
  });
});

describe("applyReviewDecision", () => {
  const seedStore = (): ReviewStore => ({
    ...emptyReviewStore(),
    candidates: [fact({ id: "CF-001", fingerprint: "fp-1" }), fact({ id: "CF-002", fingerprint: "fp-2" })],
    proposals: [
      {
        id: "CP-001",
        target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001", docId: "doc-business_rule" },
        kind: "update",
        candidateIds: ["CF-001"],
        sources: [],
        diff: { added: [], removed: [] },
        proposed: { title: "退款规则", content: "14 天内可退款", keyPoints: [], details: "", evidenceRefs: [] },
        status: "待审核",
        requiresReconfirm: false,
        fingerprint: "prop-1",
      },
      {
        id: "CP-002",
        target: { kind: "update", categoryKey: "business_rule", entryId: "BR-002", docId: "doc-business_rule" },
        kind: "conflict",
        candidateIds: ["CF-002"],
        sources: [],
        diff: { added: [], removed: [] },
        proposed: { title: "退款规则", content: "30 天内可退款", keyPoints: [], details: "", evidenceRefs: [] },
        status: "待审核",
        requiresReconfirm: false,
        fingerprint: "prop-2",
      },
    ],
  });

  it("maps each action to its proposal status and appends a record", () => {
    const store = seedStore();
    const accepted = applyReviewDecision(store, {
      proposalId: "CP-001",
      action: "accepted",
      actor: "张三",
      at: NOW,
      note: "确认无误",
    });
    expect(accepted.proposals.find((item) => item.id === "CP-001")!.status).toBe("已接受");
    expect(accepted.records).toHaveLength(1);
    expect(accepted.records[0]).toMatchObject({
      id: "RR-001",
      proposalId: "CP-001",
      action: "accepted",
      entryId: "BR-001",
      actor: "张三",
      at: NOW,
      note: "确认无误",
    });
    expect(accepted.decidedFingerprints).toContain("fp-1");
    expect(accepted.counters.record).toBe(1);

    const statusOf = (next: ReviewStore, id: string) => next.proposals.find((item) => item.id === id)!.status;
    expect(
      statusOf(applyReviewDecision(store, { proposalId: "CP-001", action: "modified", actor: "张三", at: NOW }), "CP-001"),
    ).toBe("已修改接受");
    expect(
      statusOf(applyReviewDecision(store, { proposalId: "CP-001", action: "rejected", actor: "张三", at: NOW }), "CP-001"),
    ).toBe("已驳回");
    expect(
      statusOf(
        applyReviewDecision(store, { proposalId: "CP-002", action: "marked_conflict", actor: "张三", at: NOW, note: "口径矛盾" }),
        "CP-002",
      ),
    ).toBe("已标记冲突");
  });

  it("keeps defer_customer undecided and marks other arbitration outcomes accepted", () => {
    const store = seedStore();
    const deferred = applyReviewDecision(store, {
      proposalId: "CP-002",
      action: "arbitrated",
      actor: "张三",
      at: NOW,
      note: "等客户答复",
      decisionCode: "defer_customer",
    });
    expect(deferred.proposals.find((item) => item.id === "CP-002")!.status).toBe("已标记冲突");
    expect(deferred.decidedFingerprints).toEqual([]);
    expect(deferred.records[0]!.decisionCode).toBe("defer_customer");

    const adopted = applyReviewDecision(store, {
      proposalId: "CP-002",
      action: "arbitrated",
      actor: "张三",
      at: NOW,
      decisionCode: "adopt_new",
    });
    expect(adopted.proposals.find((item) => item.id === "CP-002")!.status).toBe("已接受");
    expect(adopted.decidedFingerprints).toEqual(["fp-2"]);
    expect(adopted.records[0]!.decisionCode).toBe("adopt_new");
  });

  it("never mutates the input store and ignores an unknown proposal", () => {
    const store = seedStore();
    const snapshot = JSON.stringify(store);
    const next = applyReviewDecision(store, { proposalId: "CP-001", action: "accepted", actor: "张三", at: NOW });
    expect(next).not.toBe(store);
    expect(JSON.stringify(store)).toBe(snapshot);
    expect(applyReviewDecision(store, { proposalId: "CP-999", action: "accepted", actor: "张三", at: NOW })).toBe(store);
  });

  it("prunes candidates to pending references plus the latest 200", () => {
    const many = Array.from({ length: 205 }, (_, index) =>
      fact({ id: `CF-${String(index + 1).padStart(3, "0")}`, fingerprint: `fp-${index + 1}` }),
    );
    const store: ReviewStore = {
      ...emptyReviewStore(),
      candidates: many,
      proposals: [
        {
          id: "CP-001",
          target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001", docId: "doc-business_rule" },
          kind: "update",
          candidateIds: ["CF-001"],
          sources: [],
          diff: { added: [], removed: [] },
          proposed: { title: "退款规则", content: "14 天内可退款", keyPoints: [], details: "", evidenceRefs: [] },
          status: "待审核",
          requiresReconfirm: false,
          fingerprint: "prop-1",
        },
        {
          id: "CP-002",
          target: { kind: "update", categoryKey: "business_rule", entryId: "BR-002", docId: "doc-business_rule" },
          kind: "update",
          candidateIds: ["CF-002"],
          sources: [],
          diff: { added: [], removed: [] },
          proposed: { title: "发票规则", content: "开票需 3 个工作日", keyPoints: [], details: "", evidenceRefs: [] },
          status: "待审核",
          requiresReconfirm: false,
          fingerprint: "prop-2",
        },
      ],
    };
    const next = applyReviewDecision(store, { proposalId: "CP-002", action: "accepted", actor: "张三", at: NOW });
    const ids = next.candidates.map((item) => item.id);
    // CF-001 is still referenced by a pending proposal; CF-002 is decided and
    // falls back to the latest 200 window (CF-006..CF-205).
    expect(ids).toContain("CF-001");
    expect(ids).not.toContain("CF-002");
    expect(ids).toContain("CF-006");
    expect(ids).not.toContain("CF-005");
    expect(ids).toHaveLength(201);
  });

  it("drops the oldest records once more than 500 are kept", () => {
    const store = seedStore();
    const records = Array.from({ length: 500 }, (_, index) => ({
      id: `RR-${String(index + 1).padStart(3, "0")}`,
      proposalId: "CP-001",
      action: "rejected" as const,
      entryId: "BR-001",
      actor: "张三",
      at: NOW,
      note: "",
    }));
    const next = applyReviewDecision(
      { ...store, records, counters: { candidate: 2, proposal: 2, record: 500 } },
      { proposalId: "CP-001", action: "accepted", actor: "张三", at: NOW },
    );
    expect(next.records).toHaveLength(500);
    expect(next.records[0]!.id).toBe("RR-002");
    expect(next.records[499]!.id).toBe("RR-501");
    expect(next.records[499]!.action).toBe("accepted");
  });
});

describe("write payload builders", () => {
  const proposal = (overrides: Partial<ChangeProposal> = {}): ChangeProposal => ({
    id: "CP-001",
    target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001", docId: "doc-business_rule" },
    kind: "update",
    candidateIds: ["CF-001"],
    sources: [{ materialId: "MAT-001", quotes: [{ quote: "14 天内可退款", evidenceRef: "MAT-001#p-02" }] }],
    diff: { added: [], removed: [] },
    proposed: {
      title: "退款规则",
      content: "14 天内可退款",
      keyPoints: ["14 天内可退款"],
      details: "14 天内可退款",
      evidenceRefs: ["MAT-001#p-02"],
    },
    status: "待审核",
    requiresReconfirm: false,
    fingerprint: "prop-1",
    ...overrides,
  });

  const currentEntry = (overrides: Partial<KnowledgeBaseEntry> = {}) =>
    entry({
      id: "BR-001",
      title: "退款规则",
      content: "7 天内可退款",
      status: "已确认",
      evidenceRefs: ["MAT-001#p-01"],
      arbitration: "保留原规则",
      arbitratedAt: "2026-12-20T00:00:00Z",
      conflict: "口径不一致",
      source: "MAT-001",
      ...overrides,
    });

  it("builds an update payload that keeps the current status and unions evidence", () => {
    const payload = buildAcceptPayload(proposal({ requiresReconfirm: true }), {
      actor: "张三",
      now: NOW,
      existingIds: ["BR-001"],
      materials: [material()],
      confirmOverwrite: true,
      baseRevision: 3,
      catalog: catalog([]),
      currentEntry: currentEntry(),
    });
    expect(payload.categoryKey).toBe("business_rule");
    expect(payload.docId).toBe("doc-business_rule");
    expect(payload.baseRevision).toBe(3);
    expect(payload.requiresReconfirm).toBe(true);
    expect(payload.confirmOverwrite).toBe(true);
    expect(payload.entry).toMatchObject({
      id: "BR-001",
      title: "退款规则",
      content: "14 天内可退款",
      status: "已确认",
      source: "MAT-001",
      evidenceRefs: ["MAT-001#p-01", "MAT-001#p-02"],
      conflict: "口径不一致",
      arbitration: "保留原规则",
      updatedAt: NOW,
    });
    expect(payload.entry.relatedRequirements).toEqual(["MULT-1"]);
  });

  it("keeps the current page fields when an update proposal leaves them empty", () => {
    const current = currentEntry({
      secondaryType: "系统",
      flowStage: "AS-IS",
      keyPoints: ["7 天内可退款"],
      details: "现行详细说明",
      relatedRequirements: ["MULT-9"],
    });
    const payload = buildAcceptPayload(
      proposal({
        proposed: {
          title: "退款规则",
          content: "14 天内可退款",
          keyPoints: [],
          details: "",
          evidenceRefs: ["MAT-002#p-01"],
        },
      }),
      {
        actor: "张三",
        now: NOW,
        existingIds: ["BR-001"],
        materials: [],
        confirmOverwrite: false,
        baseRevision: 3,
        catalog: catalog([]),
        currentEntry: current,
      },
    );
    expect(payload.entry).toMatchObject({
      secondaryType: "系统",
      flowStage: "AS-IS",
      keyPoints: ["7 天内可退款"],
      details: "现行详细说明",
      relatedRequirements: ["MULT-9"],
    });
  });

  it("overrides the current optional fields when the proposal provides values", () => {
    const current = currentEntry({
      secondaryType: "系统",
      flowStage: "AS-IS",
      keyPoints: ["7 天内可退款"],
      details: "现行详细说明",
      relatedRequirements: ["MULT-9"],
    });
    const payload = buildAcceptPayload(
      proposal({
        proposed: {
          title: "退款规则",
          content: "14 天内可退款",
          keyPoints: ["14 天内可退款"],
          details: "新详细说明",
          secondaryType: "流程",
          flowStage: "TO-BE",
          evidenceRefs: ["MAT-002#p-01"],
        },
      }),
      {
        actor: "张三",
        now: NOW,
        existingIds: ["BR-001"],
        materials: [],
        confirmOverwrite: false,
        baseRevision: 3,
        catalog: catalog([]),
        currentEntry: current,
      },
    );
    expect(payload.entry).toMatchObject({
      secondaryType: "流程",
      flowStage: "TO-BE",
      keyPoints: ["14 天内可退款"],
      details: "新详细说明",
      relatedRequirements: ["MULT-9"],
    });
  });

  it("lets edited values override the proposal and rejects a missing title or content", () => {
    const payload = buildAcceptPayload(proposal(), {
      actor: "张三",
      now: NOW,
      existingIds: [],
      materials: [],
      confirmOverwrite: false,
      edited: { title: "退款规则（修订）", content: "14 天内可退款，需提供订单号" },
      baseRevision: 3,
      catalog: catalog([]),
      currentEntry: currentEntry(),
    });
    expect(payload.entry.title).toBe("退款规则（修订）");
    expect(payload.entry.content).toBe("14 天内可退款，需提供订单号");
    expect(() =>
      buildAcceptPayload(proposal({ proposed: { ...proposal().proposed, title: " " } }), {
        actor: "张三",
        now: NOW,
        existingIds: [],
        materials: [],
        confirmOverwrite: false,
        baseRevision: 1,
        catalog: catalog([]),
      }),
    ).toThrow("标题不能为空");
    expect(() =>
      buildAcceptPayload(proposal({ proposed: { ...proposal().proposed, content: "" } }), {
        actor: "张三",
        now: NOW,
        existingIds: [],
        materials: [],
        confirmOverwrite: false,
        baseRevision: 1,
        catalog: catalog([]),
      }),
    ).toThrow("摘要不能为空");
  });

  it("allocates an id and unions related requirements for a new page", () => {
    const newProposal = proposal({
      target: { kind: "new", categoryKey: "business_rule", title: "发票规则" },
      proposed: {
        title: "发票规则",
        content: "开票需 3 个工作日",
        keyPoints: ["开票需 3 个工作日"],
        details: "",
        evidenceRefs: ["MAT-002#p-01"],
      },
      sources: [{ materialId: "MAT-002", quotes: [{ quote: "开票需 3 个工作日", evidenceRef: "MAT-002#p-01" }] }],
    });
    const payload = buildAcceptPayload(newProposal, {
      actor: "张三",
      now: NOW,
      existingIds: ["BR-001", "BR-004"],
      materials: [
        material({ materialId: "MAT-001", relatedRequirements: ["MULT-1"] }),
        material({ materialId: "MAT-002", relatedRequirements: ["MULT-2"] }),
      ],
      confirmOverwrite: false,
      baseRevision: 1,
      catalog: catalog([category("business_rule", "业务规则", [entry({ id: "BR-002" })])]),
    });
    expect(payload.entry.id).toBe("BR-005");
    expect(payload.entry.status).toBe("待确认");
    expect(payload.entry.source).toBe("MAT-002");
    // Only materials the proposal draws on contribute related requirements (LLD §5.7).
    expect(payload.entry.relatedRequirements).toEqual(["MULT-2"]);
    expect(payload.entry.evidenceRefs).toEqual(["MAT-002#p-01"]);
    expect(payload.requiresReconfirm).toBe(false);
    expect(payload.confirmOverwrite).toBe(false);
  });

  it("builds a mark_conflict payload from the proposal and current entry", () => {
    const payload = buildMarkConflictPayload(proposal(), currentEntry(), {
      baseRevision: 4,
      note: "  新来源称 14 天内可退款  ",
    });
    expect(payload).toEqual({
      action: "mark_conflict",
      entryId: "BR-001",
      decision: "新来源称 14 天内可退款",
      categoryKey: "business_rule",
      baseRevision: 4,
    });
  });
});

describe("conflict arbitration", () => {
  const conflictProposal = (): ChangeProposal => ({
    id: "CP-001",
    target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001", docId: "doc-business_rule" },
    kind: "conflict",
    candidateIds: ["CF-001"],
    sources: [{ materialId: "MAT-002", quotes: [{ quote: "14 天内可退款", evidenceRef: "MAT-002#p-01" }] }],
    diff: { added: [], removed: [] },
    proposed: {
      title: "退款规则",
      content: "14 天内可退款",
      keyPoints: ["14 天内可退款"],
      details: "14 天内可退款",
      evidenceRefs: ["MAT-002#p-01"],
    },
    status: "待审核",
    requiresReconfirm: false,
    conflict: {
      existing: { entryId: "BR-001", title: "退款规则", content: "7 天内可退款", evidenceRefs: ["MAT-001#p-01"] },
      incoming: { title: "退款规则", content: "14 天内可退款", evidenceRefs: ["MAT-002#p-01"] },
      reason: "天数矛盾",
    },
    fingerprint: "prop-1",
  });

  const conflictEntry = () =>
    entry({
      id: "BR-001",
      title: "退款规则",
      content: "7 天内可退款",
      status: "待确认",
      evidenceRefs: ["MAT-001#p-01"],
      conflict: "天数矛盾",
      source: "MAT-001",
    });

  it("offers the four arbitration options and never auto-confirms on defer_customer", () => {
    const options = arbitrationOptions(conflictProposal());
    expect(options.map((item) => item.code)).toEqual([...ARBITRATION_CODES]);
    expect(options.find((item) => item.code === "defer_customer")).toMatchObject({
      label: "转待客户确认",
      requiresEdit: false,
      confirmsEntry: false,
    });
    expect(options.find((item) => item.code === "merge_branch")!.requiresEdit).toBe(true);
    expect(options.filter((item) => item.code !== "defer_customer").every((item) => item.confirmsEntry)).toBe(true);
    expect(DEFER_ARBITRATION_LABEL).toBe("待客户确认");
  });

  it("builds keep_existing and defer_customer payloads without entries", () => {
    const keep = buildArbitrationPayload({
      proposal: conflictProposal(),
      entry: conflictEntry(),
      code: "keep_existing",
      note: "",
      baseRevision: 5,
      now: NOW,
    });
    expect(keep).toEqual({
      action: "arbitrate",
      decisionCode: "keep_existing",
      decision: "采用 A（现行结论）",
      entryId: "BR-001",
      categoryKey: "business_rule",
      baseRevision: 5,
      message: "采用 A（现行结论）",
    });
    expect(keep.entries).toBeUndefined();

    const defer = buildArbitrationPayload({
      proposal: conflictProposal(),
      entry: conflictEntry(),
      code: "defer_customer",
      note: "等客户答复",
      baseRevision: 5,
      now: NOW,
    });
    expect(defer.decisionCode).toBe("defer_customer");
    expect(defer.decision).toBe("待客户确认");
    expect(defer.message).toBe("等客户答复");
    expect(defer.entries).toBeUndefined();
  });

  it("builds adopt_new and merge_branch payloads with a merged entry", () => {
    const adopt = buildArbitrationPayload({
      proposal: conflictProposal(),
      entry: conflictEntry(),
      code: "adopt_new",
      note: "采用新来源",
      baseRevision: 5,
      now: NOW,
    });
    expect(adopt.decision).toBe("采用 B（新来源）");
    expect(adopt.message).toBe("采用新来源");
    expect(adopt.entries).toHaveLength(1);
    expect(adopt.entries![0]).toMatchObject({
      id: "BR-001",
      title: "退款规则",
      content: "14 天内可退款",
      conflict: "",
      evidenceRefs: ["MAT-001#p-01", "MAT-002#p-01"],
      status: "待确认",
      updatedAt: NOW,
    });

    const branch = buildArbitrationPayload({
      proposal: conflictProposal(),
      entry: conflictEntry(),
      code: "merge_branch",
      note: "分场景",
      branchText: "线上渠道 7 天，线下门店 14 天",
      baseRevision: 5,
      now: NOW,
    });
    expect(branch.decisionCode).toBe("merge_branch");
    expect(branch.decision).toBe("分场景保留");
    expect(branch.message).toBe("分场景");
    expect(branch.entries![0]!.condition).toBe("线上渠道 7 天，线下门店 14 天");
    expect(branch.entries![0]!.conflict).toBe("");
  });
});

describe("incremental candidates and legacy drafts", () => {
  it("drops decided fingerprints and candidates already covered by a page", () => {
    const store: ReviewStore = { ...emptyReviewStore(), decidedFingerprints: ["fp-decided"] };
    const candidates: CandidateFact[] = [
      fact({ id: "CF-001", fingerprint: "fp-decided", title: "退款规则", content: "7 天内可退款" }),
      fact({ id: "CF-002", fingerprint: "fp-covered", title: "退款规则", content: "7 天内可退款" }),
      fact({ id: "CF-003", fingerprint: "fp-new", title: "退款规则", content: "14 天内可退款" }),
      fact({ id: "CF-004", fingerprint: "fp-new-title", title: "发票规则", content: "7 天内可退款" }),
    ];
    const result = incrementalCandidates(
      candidates,
      store,
      catalog([category("business_rule", "业务规则", [entry({ id: "BR-001", title: "退款规则", content: "7 天内可退款" })])]),
    );
    expect(result.map((item) => item.id)).toEqual(["CF-003", "CF-004"]);
  });

  it("migrates legacy drafts into low-confidence candidates without anchors", () => {
    const result = migrateLegacyDrafts(
      [
        {
          categoryKey: "business_rule",
          id: "BR-001",
          title: "退款规则",
          content: "7 天内可退款",
          source: "mat-001",
          relatedRequirements: ["MULT-1"],
          status: "待确认",
        },
        {
          categoryKey: "business_rule",
          id: "BR-002",
          title: "冲突规则",
          content: "30 天内可退款",
          source: "MAT-002",
          relatedRequirements: [],
          status: "待确认",
          conflictWith: "BR-001",
          conflictReason: "天数矛盾",
        },
      ],
      [material()],
      NOW,
    );
    expect(result.nextIndex).toBe(2);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      id: "CF-001",
      materialId: "MAT-001",
      anchor: "",
      evidenceRef: "",
      quote: "",
      confidence: "低",
      createdAt: NOW,
    });
    expect(result.candidates[1]).toMatchObject({
      id: "CF-002",
      materialId: "MAT-002",
      conflictWith: "BR-001",
      conflictReason: "天数矛盾",
    });
    expect(result.candidates[0]!.fingerprint).toBe(
      candidateFingerprint({
        materialId: "MAT-001",
        anchor: "",
        category: "business_rule",
        title: "退款规则",
        content: "7 天内可退款",
      }),
    );
  });
});

describe("review store persistence", () => {
  it("builds per-workspace, per-project storage keys", () => {
    expect(researchReviewStorageKey("ws-1", "project-1")).toBe(
      "multica.custom-requirements.research.review:ws-1:project-1",
    );
    expect(researchReviewStorageKey("ws-1", "project-1")).not.toBe(researchReviewStorageKey("ws-1", "project-2"));
  });

  it("round-trips a store through serialize and parse", () => {
    const store: ReviewStore = {
      version: 1,
      candidates: [fact({ id: "CF-001", fingerprint: "fp-1" })],
      proposals: [
        {
          id: "CP-001",
          target: { kind: "new", categoryKey: "business_rule", title: "发票规则" },
          kind: "new",
          candidateIds: ["CF-001"],
          sources: [{ materialId: "MAT-001", quotes: [{ quote: "引文", evidenceRef: "MAT-001#p-01" }] }],
          diff: {
            added: [{ field: "title", text: "发票规则", evidenceRefs: ["MAT-001#p-01"] }],
            removed: [],
          },
          proposed: {
            title: "发票规则",
            content: "开票需 3 个工作日",
            keyPoints: ["开票需 3 个工作日"],
            details: "",
            evidenceRefs: ["MAT-001#p-01"],
            secondaryType: "系统",
          },
          status: "待审核",
          requiresReconfirm: false,
          fingerprint: "prop-1",
        },
      ],
      records: [
        { id: "RR-001", proposalId: "CP-001", action: "rejected", entryId: "BR-001", actor: "张三", at: NOW, note: "重复" },
        {
          id: "RR-002",
          proposalId: "CP-001",
          action: "arbitrated",
          entryId: "BR-001",
          actor: "张三",
          at: NOW,
          note: "",
          decisionCode: "defer_customer",
        },
      ],
      decidedFingerprints: ["fp-1"],
      counters: { candidate: 1, proposal: 1, record: 2 },
    };
    expect(parseStoredReviewStore(serializeReviewStore(store))).toEqual(store);
  });

  it("returns an empty store for missing, malformed or foreign versions", () => {
    expect(parseStoredReviewStore(null)).toEqual(emptyReviewStore());
    expect(parseStoredReviewStore(undefined)).toEqual(emptyReviewStore());
    expect(parseStoredReviewStore("")).toEqual(emptyReviewStore());
    expect(parseStoredReviewStore("{not json")).toEqual(emptyReviewStore());
    expect(parseStoredReviewStore(JSON.stringify({ version: 2, candidates: [], proposals: [] }))).toEqual(
      emptyReviewStore(),
    );
    expect(parseStoredReviewStore("[]")).toEqual(emptyReviewStore());
  });

  it("drops malformed candidates, proposals and records instead of crashing", () => {
    const parsed = parseStoredReviewStore(
      JSON.stringify({
        version: 1,
        candidates: [
          { id: "CF-001", fingerprint: "fp-1", confidence: "未知" },
          { id: "", fingerprint: "fp-x" },
          "not-an-object",
        ],
        proposals: [
          { id: "CP-001", fingerprint: "prop-1", target: { kind: "new", categoryKey: "business_rule" }, proposed: {}, status: "待审核", kind: "new" },
          { id: "CP-002", fingerprint: "prop-2", target: {}, proposed: {}, status: "未知状态", kind: "new" },
          { id: "CP-003", fingerprint: "prop-3", target: {}, proposed: {}, status: "待审核", kind: "bogus" },
        ],
        records: [
          { id: "RR-001", proposalId: "CP-001", action: "accepted" },
          { id: "RR-002", proposalId: "CP-001", action: "bogus" },
        ],
        decidedFingerprints: ["fp-1", 42],
        counters: { candidate: 3, proposal: 1, record: "x" },
      }),
    );
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.candidates[0]!.confidence).toBe("中");
    expect(parsed.proposals.map((item) => item.id)).toEqual(["CP-001"]);
    expect(parsed.records.map((item) => item.id)).toEqual(["RR-001"]);
    expect(parsed.decidedFingerprints).toEqual(["fp-1"]);
    expect(parsed.counters).toEqual({ candidate: 3, proposal: 1, record: 0 });
  });
});

describe("derived counts and history", () => {
  const store = (): ReviewStore => ({
    ...emptyReviewStore(),
    candidates: [
      fact({ id: "CF-001", fingerprint: "fp-1", confidence: "高", evidenceRef: "MAT-001#p-01" }),
      fact({ id: "CF-002", fingerprint: "fp-2", confidence: "低", evidenceRef: "" }),
    ],
    proposals: [
      {
        id: "CP-001",
        target: { kind: "new", categoryKey: "business_rule", title: "新规则" },
        kind: "new",
        candidateIds: ["CF-001"],
        sources: [],
        diff: { added: [], removed: [] },
        proposed: { title: "新规则", content: "内容", keyPoints: [], details: "", evidenceRefs: ["MAT-001#p-01"] },
        status: "待审核",
        requiresReconfirm: false,
        fingerprint: "prop-1",
      },
      {
        id: "CP-002",
        target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001" },
        kind: "conflict",
        candidateIds: ["CF-002"],
        sources: [],
        diff: { added: [], removed: [] },
        proposed: { title: "冲突", content: "内容", keyPoints: [], details: "", evidenceRefs: [] },
        status: "待审核",
        requiresReconfirm: false,
        fingerprint: "prop-2",
      },
      {
        id: "CP-003",
        target: { kind: "new", categoryKey: "business_rule", title: "已处理" },
        kind: "new",
        candidateIds: ["CF-001"],
        sources: [],
        diff: { added: [], removed: [] },
        proposed: { title: "已处理", content: "内容", keyPoints: [], details: "", evidenceRefs: [] },
        status: "已接受",
        requiresReconfirm: false,
        fingerprint: "prop-3",
      },
    ],
    records: [
      { id: "RR-001", proposalId: "CP-003", action: "accepted", entryId: "BR-009", actor: "张三", at: "2026-12-24T17:00:00Z", note: "" },
      { id: "RR-002", proposalId: "CP-003", action: "rejected", entryId: "BR-010", actor: "李四", at: "2026-12-24T18:00:00Z", note: "重复" },
    ],
    decidedFingerprints: ["fp-1"],
    counters: { candidate: 2, proposal: 3, record: 2 },
  });

  it("counts pending and conflicting proposals", () => {
    const current = store();
    expect(pendingProposals(current).map((item) => item.id)).toEqual(["CP-001", "CP-002"]);
    expect(conflictProposals(current).map((item) => item.id)).toEqual(["CP-002"]);
    expect(pendingProposalCount(current)).toBe(2);
  });

  it("returns review history newest first with action and entry filters", () => {
    const current = store();
    expect(reviewHistory(current).map((item) => item.id)).toEqual(["RR-002", "RR-001"]);
    expect(reviewHistory(current, { action: "accepted" }).map((item) => item.id)).toEqual(["RR-001"]);
    expect(reviewHistory(current, { action: "all", entryId: "BR-010" }).map((item) => item.id)).toEqual(["RR-002"]);
    expect(reviewHistory(current, { action: "rejected", entryId: "BR-009" })).toEqual([]);
  });

  it("marks batch-acceptable proposals and reports the best confidence", () => {
    const current = store();
    const [open, conflict, decided] = current.proposals;
    expect(isBatchAcceptable(open!, current.candidates)).toBe(true);
    expect(isBatchAcceptable(conflict!, current.candidates)).toBe(false);
    expect(isBatchAcceptable(decided!, current.candidates)).toBe(true);
    expect(isBatchAcceptable({ ...open!, requiresReconfirm: true }, current.candidates)).toBe(false);
    expect(proposalConfidence(open!, current.candidates)).toBe("高");
    expect(proposalConfidence(conflict!, current.candidates)).toBe("低");
  });

  it("exposes the diff field labels used by the review UI", () => {
    expect(DIFF_FIELD_LABELS).toEqual({
      title: "标题",
      content: "摘要",
      keyPoints: "要点",
      details: "详细说明",
      evidenceRefs: "证据引用",
      secondaryType: "二级类型",
      flowStage: "流程阶段",
    });
  });
});

describe("extraction batch summaries", () => {
  const fact = (overrides: Partial<CandidateFact> = {}): CandidateFact => ({
    id: "CF-001",
    materialId: "MAT-001",
    anchor: "p-01",
    evidenceRef: "MAT-001#p-01",
    quote: "报价需要审批。",
    category: "business_rule",
    title: "报价审批",
    content: "报价需要老板审批。",
    confidence: "高",
    createdAt: "2026-12-27T10:00:00.000Z",
    fingerprint: "f-1",
    ...overrides,
  });
  const change = (overrides: Partial<ChangeProposal> = {}): ChangeProposal => ({
    id: "CP-001",
    target: { kind: "new", categoryKey: "business_rule", title: "报价审批" },
    kind: "new",
    candidateIds: ["CF-001"],
    sources: [],
    diff: { added: [], removed: [] },
    proposed: { title: "报价审批", content: "内容", keyPoints: [], details: "", evidenceRefs: [] },
    status: "待审核",
    requiresReconfirm: false,
    fingerprint: "pfp-1",
    ...overrides,
  });
  const buildStore = (candidates: CandidateFact[], proposals: ChangeProposal[] = []): ReviewStore => ({
    ...emptyReviewStore(),
    candidates,
    proposals,
  });

  it("builds an applied batch keeping only committed candidates and matching proposal ids", () => {
    const committed = buildStore(
      [fact(), fact({ id: "CF-002", materialId: "MAT-002", createdAt: "2026-12-27T11:00:00.000Z" })],
      [
        change(),
        change({ id: "CP-002", candidateIds: ["CF-002"] }),
        change({ id: "CP-003", candidateIds: ["CF-001", "CF-002"] }),
      ],
    );
    const batch = buildExtractionBatchSummary({
      materialId: "mat-001",
      materialName: "客户访谈",
      at: "2026-12-27T10:00:00.000Z",
      outcome: "applied",
      addedCandidates: 1,
      addedProposals: 2,
      skipped: 3,
      candidateIds: ["CF-001", "CF-999"],
      store: committed,
      notice: "ok",
    });
    expect(batch.id).toBe("MAT-001@2026-12-27T10:00:00.000Z");
    expect(batch.materialId).toBe("MAT-001");
    expect(batch.candidateIds).toEqual(["CF-001"]);
    expect(batch.proposalIds).toEqual(["CP-001", "CP-003"]);
    expect(batch.addedCandidates).toBe(1);
    expect(batch.addedProposals).toBe(2);
    expect(batch.skipped).toBe(3);
  });

  it("keeps an empty batch without fabricating candidates", () => {
    const batch = buildExtractionBatchSummary({
      materialId: "MAT-001",
      materialName: "客户访谈",
      at: "2026-12-27T10:00:00.000Z",
      outcome: "empty",
      addedCandidates: 0,
      addedProposals: 0,
      skipped: 4,
      candidateIds: [],
      store: buildStore([]),
      notice: "没有新的候选事实",
    });
    expect(batch.candidateIds).toEqual([]);
    expect(batch.proposalIds).toEqual([]);
    expect(batch.skipped).toBe(4);
    expect(batch.outcome).toBe("empty");
  });

  it("derives the latest persisted batch for one material only", () => {
    const reviewStore = buildStore(
      [
        fact({ id: "CF-001", createdAt: "2026-12-27T09:00:00.000Z" }),
        fact({ id: "CF-002", createdAt: "2026-12-27T10:00:00.000Z" }),
        fact({ id: "CF-003", createdAt: "2026-12-27T10:00:00.000Z" }),
        fact({ id: "CF-004", materialId: "MAT-002", createdAt: "2026-12-27T11:00:00.000Z" }),
      ],
      [change(), change({ id: "CP-002", candidateIds: ["CF-003"] }), change({ id: "CP-003", candidateIds: ["CF-004"] })],
    );
    const batch = latestExtractionBatchFromStore(reviewStore, "MAT-001");
    expect(batch).not.toBeNull();
    expect(batch!.at).toBe("2026-12-27T10:00:00.000Z");
    expect(batch!.candidateIds).toEqual(["CF-002", "CF-003"]);
    expect(batch!.proposalIds).toEqual(["CP-002"]);
    expect(batch!.addedCandidates).toBe(2);
    expect(batch!.addedProposals).toBe(1);
    expect(latestExtractionBatchFromStore(reviewStore, "MAT-999")).toBeNull();
  });

  it("degrades cleanly when createdAt is missing or candidates were pruned", () => {
    const legacy = buildStore([fact({ createdAt: "" })]);
    expect(latestExtractionBatchFromStore(legacy, "MAT-001")).toBeNull();
    const pruned = buildExtractionBatchSummary({
      materialId: "MAT-001",
      materialName: "客户访谈",
      at: "2026-12-27T10:00:00.000Z",
      outcome: "applied",
      addedCandidates: 2,
      addedProposals: 1,
      skipped: 0,
      candidateIds: ["CF-001", "CF-002"],
      store: buildStore([fact()]),
      notice: "",
    });
    expect(pruned.candidateIds).toEqual(["CF-001"]);
    expect(pruned.proposalIds).toEqual([]);
  });

  it("matches proposals against a batch by candidate intersection", () => {
    const batch = buildExtractionBatchSummary({
      materialId: "MAT-001",
      materialName: "客户访谈",
      at: "2026-12-27T10:00:00.000Z",
      outcome: "applied",
      addedCandidates: 1,
      addedProposals: 1,
      skipped: 0,
      candidateIds: ["CF-001"],
      notice: "",
    });
    expect(proposalInExtractionBatch(change(), batch)).toBe(true);
    expect(proposalInExtractionBatch(change({ id: "CP-002", candidateIds: ["CF-002"] }), batch)).toBe(false);
    expect(proposalInExtractionBatch(change(), null)).toBe(false);
  });
});
