import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import { parseDocsCatalog } from "./model";
import {
  WORKSHOP_VARIANTS,
  applyExternalRedaction,
  basisStaleReasons,
  buildVariantBody,
  buildVariantDraft,
  checkExternalRedaction,
  detectWorkshopDocStaleness,
  ensureUnconfirmedMarked,
  evaluateFinalizeGate,
  parseVariantMeta,
  rebuildVariantContent,
  redactExternalBody,
  setExternalRedactionAck,
  variantStaleCheck,
  workshopVariant,
} from "./variant-model";
import {
  assembleWorkshopContext,
  buildWorkshopDocContent,
  defaultWorkshopParams,
  parseWorkshopDocMeta,
  setWorkshopDocStatus,
  workshopTemplate,
} from "./workshop-model";

const REQUIRED_STATUS = "PRD 定稿";

const ROWS: WorkbenchRequirement[] = [
  {
    id: "REQ-0241",
    title: "跨端消息已读同步",
    group: "human",
    statusKey: "station_3",
    status: REQUIRED_STATUS,
    priority: "必达",
    specStatus: "draft",
    openQuestions: 1,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: "issue-1",
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: "/acme/requirements/collab/issue-1",
  },
];

function rawCatalog(masterRevision = 3) {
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
        documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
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
        ],
      },
      {
        key: "biz",
        title: "业务流程",
        prefix: "BP",
        documents: [{ id: "doc-bp", title: "业务流程", revision: 1 }],
        entries: [
          {
            id: "BP-001",
            title: "门店补货流程",
            content: "店长提交补货单",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "待确认",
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
        doc_id: "doc-master",
        doc_title: "阶段进展周报 - 项目一",
        revision: masterRevision,
        category: "阶段交流材料",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "AI 草稿 · v1",
        source_knowledge_ids: ["BR-001", "BP-001", "OQ-001"],
      },
      {
        doc_id: "doc-prd",
        doc_title: "REQ-0241 PRD",
        revision: 2,
        category: "PRD",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v2",
        source_knowledge_ids: ["BR-001"],
      },
    ],
    archive_docs: [
      { id: "doc-archive-biz", title: "业务知识归档 - 项目一", revision: 2, folder_id: "folder-archive" },
      { id: "doc-archive-eng", title: "工程实践归档 - 项目一", revision: 1, folder_id: "folder-archive" },
    ],
    validation_issues: [],
  };
}

function catalog(masterRevision = 3) {
  return parseDocsCatalog(rawCatalog(masterRevision))!;
}

function masterContent(): string {
  const context = assembleWorkshopContext({
    projectName: "项目一",
    catalog: catalog(),
    requirements: ROWS,
    templateKey: "progress_report",
    params: defaultWorkshopParams("progress_report", {
      relatedRequirements: ["REQ-0241"],
    }),
  });
  return buildWorkshopDocContent({
    projectName: "项目一",
    template: workshopTemplate("progress_report"),
    params: context.params,
    context,
    status: "待审",
    body: [
      "## 一、阶段概览",
      "- 项目：项目一（来源：REQ-0241）",
      "- 流程：门店补货 BP-001",
      "- 规则：补货上限 100 件（来源：BR-001）",
      "- 未决：OQ-001 支付方式",
      "- 风险：内部风险 见 MULT-123",
      "- 内部评论：张三反馈延期",
      "- 内部人员：负责人李四 手机号 13800000000",
      "- 缺失：待补充指标数据",
      "## 二、里程碑进展",
      "- 里程碑 M1 已完成（来源：doc-prd@2）",
      "- 里程碑 M2 进行中（来源：doc-prd@2）",
      "- 里程碑 M3 计划中（来源：doc-prd@2）",
    ].join("\n"),
  });
}

describe("MULT-107 multi-version generation and desensitization", () => {
  it("configures three audience variants", () => {
    expect(WORKSHOP_VARIANTS.map((entry) => entry.label)).toEqual([
      "对内版",
      "客户版",
      "精简汇报版",
    ]);
    expect(workshopVariant("客户版")?.scope).toBe("对外");
    expect(workshopVariant("brief")?.label).toBe("精简汇报版");
    expect(workshopVariant("unknown")).toBeNull();
  });

  it("preserves internal info in the internal version but marks unconfirmed items 待确认", () => {
    const pending = new Set(["BP-001", "OQ-001"]);
    const marked = ensureUnconfirmedMarked(
      "## 一、阶段概览\n- 流程 BP-001\n- 来源：BR-001",
      pending,
    );
    expect(marked).toContain("- 流程 BP-001（待确认）");
    expect(marked).toContain("- 来源：BR-001");
    expect(marked).not.toContain("BR-001（待确认）");

    const draft = buildVariantDraft({
      masterDocId: "doc-master",
      masterRevision: 3,
      masterTitle: "阶段进展周报 - 项目一",
      masterContent: masterContent(),
      kind: "internal",
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
    });
    expect(draft.config.label).toBe("对内版");
    expect(draft.title).toBe("阶段进展周报 - 项目一（对内版）");
    const meta = parseWorkshopDocMeta(draft.content);
    expect(meta.variantLabel).toBe("对内版");
    expect(meta.sourceMaster).toBe("doc-master@3");
    expect(meta.scope).toBe("内部");
    expect(meta.audience).toBe("内部项目组");
    expect(meta.status).toBe("AI 草稿");
    expect(meta.body).toContain("内部风险");
    expect(meta.body).toContain("MULT-123");
    expect(meta.body).toContain("门店补货 BP-001（待确认）");
    expect(draft.content).toContain("- 可见范围：内部");
    expect(draft.content).toContain("- 生成方式：基于母版生成（对内版）");
  });

  it("detects and removes internal IDs, risks, comments, people and unconfirmed content in the customer version", () => {
    const draft = buildVariantDraft({
      masterDocId: "doc-master",
      masterRevision: 3,
      masterTitle: "阶段进展周报 - 项目一",
      masterContent: masterContent(),
      kind: "customer",
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
    });
    const meta = parseWorkshopDocMeta(draft.content);
    expect(meta.variantLabel).toBe("客户版");
    expect(meta.scope).toBe("对外");
    expect(meta.sourceMaster).toBe("doc-master@3");
    expect(meta.redactionAck).toBe(false);
    expect(draft.content).toContain("- 可见范围：对外");
    expect(meta.body).not.toMatch(/MULT-\d+/);
    expect(meta.body).not.toContain("内部风险");
    expect(meta.body).not.toContain("内部评论");
    expect(meta.body).not.toContain("手机号");
    expect(meta.body).not.toContain("待确认");
    expect(meta.body).not.toContain("待补充");
    expect(meta.body).not.toContain("BP-001");
    expect(meta.body).not.toContain("OQ-001");
    expect(meta.body).toContain("BR-001");
    expect(meta.body).toContain("里程碑 M1 已完成");
    expect(meta.body).toContain("对外版已脱敏处理");

    const check = checkExternalRedaction({
      meta,
      content: draft.content,
      catalog: catalog(),
    });
    expect(check.ok).toBe(true);
    expect(check.issues).toEqual([]);
  });

  it("identifies every external redaction issue category on a raw master", () => {
    const raw = masterContent();
    const meta = parseWorkshopDocMeta(raw);
    const result = checkExternalRedaction({ meta, content: raw, catalog: catalog() });
    expect(result.ok).toBe(false);
    const kinds = new Set(result.issues.map((issue) => issue.kind));
    expect(kinds.has("internal_id")).toBe(true);
    expect(kinds.has("internal_risk")).toBe(true);
    expect(kinds.has("internal_comment")).toBe(true);
    expect(kinds.has("internal_person")).toBe(true);
    expect(kinds.has("unconfirmed_item")).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes("MULT-123"))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes("OQ-001"))).toBe(true);

    const redacted = redactExternalBody(meta.body, new Set(["BP-001", "OQ-001"]));
    expect(redacted).not.toMatch(/MULT-\d+/);
    expect(redacted).not.toContain("待确认");
    const redactedBody = buildVariantBody(meta.body, "customer", new Set(["BP-001", "OQ-001"]));
    expect(redactedBody).toContain("BR-001");
  });

  it("requires redaction handling and a human confirmation before finalizing an external version", () => {
    const raw = masterContent();
    const meta = parseWorkshopDocMeta(raw);
    const blockedIssues = evaluateFinalizeGate({
      meta: { ...meta, scope: "对外" },
      content: raw,
      catalog: catalog(),
    });
    expect(blockedIssues.allowed).toBe(false);
    expect(blockedIssues.issues.length).toBeGreaterThan(0);
    expect(blockedIssues.reason).toContain("脱敏");

    const redacted = applyExternalRedaction(raw, catalog());
    const redactedMeta = parseWorkshopDocMeta(redacted);
    expect(redactedMeta.redactionAck).toBe(false);
    const needsAck = evaluateFinalizeGate({
      meta: { ...redactedMeta, scope: "对外" },
      content: redacted,
      catalog: catalog(),
    });
    expect(needsAck.allowed).toBe(false);
    expect(needsAck.issues).toEqual([]);
    expect(needsAck.reason).toContain("人工确认");

    const confirmed = setExternalRedactionAck(redacted, true);
    const confirmedMeta = parseWorkshopDocMeta(confirmed);
    expect(confirmedMeta.redactionAck).toBe(true);
    const allowed = evaluateFinalizeGate({
      meta: { ...confirmedMeta, scope: "对外" },
      content: confirmed,
      catalog: catalog(),
    });
    expect(allowed.allowed).toBe(true);

    const internal = evaluateFinalizeGate({ meta, content: raw, catalog: catalog() });
    expect(internal.allowed).toBe(true);
  });

  it("condenses the brief report version and caps bullets per section", () => {
    const draft = buildVariantDraft({
      masterDocId: "doc-master",
      masterRevision: 3,
      masterTitle: "阶段进展周报 - 项目一",
      masterContent: masterContent(),
      kind: "brief",
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
    });
    const meta = parseWorkshopDocMeta(draft.content);
    expect(meta.variantLabel).toBe("精简汇报版");
    expect(meta.scope).toBe("内部");
    const milestoneSection = meta.body.split("## 二、里程碑进展")[1] ?? "";
    expect(milestoneSection).toContain("M1");
    expect(milestoneSection).toContain("M2");
    expect(milestoneSection).not.toContain("M3");
    expect(meta.body).toContain("BP-001（待确认）");
  });

  it("parses variant metadata and detects basis staleness when the master or basis docs change", () => {
    const draft = buildVariantDraft({
      masterDocId: "doc-master",
      masterRevision: 3,
      masterTitle: "阶段进展周报 - 项目一",
      masterContent: masterContent(),
      kind: "customer",
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
    });
    const parsed = parseVariantMeta(draft.content);
    expect(parsed).toMatchObject({
      kind: "customer",
      label: "客户版",
      masterDocId: "doc-master",
      masterRevision: 3,
      sourceMaster: "doc-master@3",
    });
    expect(parseVariantMeta(masterContent())).toBeNull();

    const fresh = variantStaleCheck(draft.content, catalog(3), ROWS);
    expect(fresh.stale).toBe(false);

    const updated = variantStaleCheck(draft.content, catalog(4), ROWS);
    expect(updated.stale).toBe(true);
    expect(updated.reasons.join(" ")).toContain("来源母版已更新：doc-master@3 → @4");
    expect(updated.reasons.join(" ")).toContain("依据阶段文档已更新：doc-master@3 → @4");

    const changedRows = [{ ...ROWS[0]!, status: "已发布" }];
    const statusStale = variantStaleCheck(draft.content, catalog(3), changedRows);
    expect(statusStale.stale).toBe(true);
    expect(statusStale.reasons.join(" ")).toContain("关联需求状态已变化：REQ-0241 PRD 定稿 → 已发布");

    const missing = basisStaleReasons(
      { basisStageDocs: ["doc-missing@1"], basisArchiveDocs: ["doc-archive-biz@1"], requirementStatuses: [] },
      catalog(),
      ROWS,
    );
    expect(missing.join(" ")).toContain("依据阶段文档已不可用：doc-missing@1");
    expect(missing.join(" ")).toContain("依据归档文档已更新：doc-archive-biz@1 → @2");
  });

  it("rebuilds a stale variant from the latest master, preserving status and producing a diff", () => {
    const draft = buildVariantDraft({
      masterDocId: "doc-master",
      masterRevision: 3,
      masterTitle: "阶段进展周报 - 项目一",
      masterContent: masterContent(),
      kind: "customer",
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
    });
    const existing = setWorkshopDocStatus(draft.content, "待审");
    const updatedMaster = masterContent().replace("里程碑 M1 已完成", "里程碑 M1 已完成并通过评审");
    const rebuilt = rebuildVariantContent({
      existingContent: existing,
      existingDocId: "doc-variant",
      masterDocId: "doc-master",
      masterRevision: 4,
      masterTitle: "阶段进展周报 - 项目一",
      masterContent: updatedMaster,
      projectName: "项目一",
      catalog: catalog(4),
      requirements: ROWS,
    });
    expect(rebuilt).not.toBeNull();
    expect(rebuilt!.nextContent).toContain("里程碑 M1 已完成并通过评审");
    expect(rebuilt!.nextContent).toContain("- 来源母版：doc-master@4");
    expect(parseWorkshopDocMeta(rebuilt!.nextContent).status).toBe("待审");
    expect(rebuilt!.diff.some((line) => line.kind === "add")).toBe(true);
    expect(rebuilt!.diff.some((line) => line.kind === "remove")).toBe(true);
  });

  it("flags stale drafts whose recorded requirement status changed", () => {
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      templateKey: "progress_report",
      params: defaultWorkshopParams("progress_report", { relatedRequirements: ["REQ-0241"] }),
    });
    const content = buildWorkshopDocContent({
      projectName: "项目一",
      template: workshopTemplate("progress_report"),
      params: context.params,
      context,
      body: "## 一、阶段概览\n- 内容（来源：BR-001）",
      status: "AI 草稿",
    });
    expect(content).toContain(`- 需求状态快照：REQ-0241=${REQUIRED_STATUS}`);
    expect(detectWorkshopDocStaleness(content, catalog(), ROWS).stale).toBe(false);
    const stale = detectWorkshopDocStaleness(content, catalog(), [
      { ...ROWS[0]!, status: "已发布" },
    ]);
    expect(stale.stale).toBe(true);
    expect(stale.reasons.join(" ")).toContain("REQ-0241");
  });
});
