import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import { parseDocsCatalog } from "./model";
import {
  WORKSHOP_TEMPLATES,
  assembleWorkshopContext,
  buildLocalWorkshopBody,
  buildLocalWorkshopOutline,
  buildWorkshopAssistantMessage,
  buildWorkshopDocContent,
  checkWorkshopDocument,
  defaultWorkshopParams,
  inferWorkshopTemplate,
  parseWorkshopDocMeta,
  replaceWorkshopDocBody,
  setWorkshopDocStatus,
  validateWorkshopParams,
  workshopDiffLines,
  workshopDocBody,
  workshopDocsFromCatalog,
  workshopTemplate,
} from "./workshop-model";

function catalog() {
  return parseDocsCatalog({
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
        doc_id: "doc-prd",
        doc_title: "PRD - REQ-0241 补货",
        revision: 2,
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
        doc_id: "doc-weekly",
        doc_title: "阶段进展周报 - 项目一",
        revision: 3,
        category: "阶段交流材料",
        project: "项目一",
        related_requirements: [],
        version_note: "v3",
        source_knowledge_ids: [],
      },
      {
        doc_id: "doc-archive",
        doc_title: "复盘归档",
        revision: 1,
        category: "4A 架构",
        project: "项目一",
        related_requirements: [],
        version_note: "v1",
        source_knowledge_ids: [],
      },
    ],
    archive_docs: [],
    validation_issues: [],
  })!;
}

const ROWS: readonly WorkbenchRequirement[] = [
  {
    id: "REQ-0241",
    title: "跨端消息已读同步",
    group: "human",
    statusKey: "station_3",
    status: "PRD 定稿",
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
  {
    id: "REQ-0242",
    title: "门店盘点",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "期望",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: "issue-2",
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: "/acme/requirements/collab/issue-2",
  },
];

describe("workshop templates and params", () => {
  it("exposes only the three P0 templates and no research/minutes templates", () => {
    expect(WORKSHOP_TEMPLATES.map((entry) => entry.key)).toEqual([
      "progress_report",
      "requirement_confirmation",
      "review_decision",
    ]);
    expect(WORKSHOP_TEMPLATES.map((entry) => entry.category)).toEqual([
      "阶段交流材料",
      "业务沟通材料",
      "其他",
    ]);
    for (const template of WORKSHOP_TEMPLATES) {
      const text = `${template.label}${template.shortLabel}${template.description}`;
      expect(text).not.toContain("调研成稿");
      expect(text).not.toContain("会议纪要");
      expect(text).not.toContain("会议总结");
    }
  });

  it("infers a template from free-form instructions", () => {
    expect(inferWorkshopTemplate("生成本周阶段进展周报")).toBe("progress_report");
    expect(inferWorkshopTemplate("起草需求范围确认单")).toBe("requirement_confirmation");
    expect(inferWorkshopTemplate("记录评审结论与关键决策")).toBe("review_decision");
    expect(inferWorkshopTemplate("随便写点东西")).toBeNull();
  });

  it("validates required params and defaults", () => {
    const params = defaultWorkshopParams("requirement_confirmation");
    expect(params.scope).toBe("对外");
    expect(validateWorkshopParams(params)).toEqual([]);
    expect(validateWorkshopParams({ ...params, audience: " ", purpose: "" })).toEqual([
      "请填写受众。",
      "请填写用途。",
    ]);
  });
});

describe("workshop context assembly", () => {
  it("assembles confirmed/unconfirmed knowledge, OQ, requirements, stage docs with revision refs", () => {
    const params = defaultWorkshopParams("progress_report", { relatedRequirements: ["REQ-0241"] });
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      templateKey: "progress_report",
      params,
    });
    expect(context.requirements.map((entry) => entry.id)).toEqual(["REQ-0241"]);
    expect(context.knowledge.find((entry) => entry.id === "BR-001")?.confirmed).toBe(true);
    expect(context.knowledge.find((entry) => entry.id === "BP-001")?.confirmed).toBe(false);
    expect(context.openQuestions.map((entry) => entry.id)).toEqual(["OQ-001"]);
    expect(context.openQuestions[0]?.confirmed).toBe(false);
    expect(context.stageDocs.map((entry) => entry.ref)).toEqual(["doc-prd@2", "doc-ued@1"]);
    expect(context.materials.map((entry) => entry.id)).toEqual(["M-001"]);
    expect(context.gaps).toEqual([]);
  });

  it("does not dump the whole project: filters by selected requirements and template categories", () => {
    const params = defaultWorkshopParams("review_decision", { relatedRequirements: ["REQ-0242"] });
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      templateKey: "review_decision",
      params,
    });
    expect(context.requirements.map((entry) => entry.id)).toEqual(["REQ-0242"]);
    expect(context.knowledge).toEqual([]);
    expect(context.openQuestions).toEqual([]);
    expect(context.stageDocs).toEqual([]);
    expect(context.gaps).toContain("未找到相关阶段文档（PRD/UED/契约等）");
  });

  it("reports unknown related requirements as gaps", () => {
    const params = defaultWorkshopParams("progress_report", { relatedRequirements: ["REQ-9999"] });
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      templateKey: "progress_report",
      params,
    });
    expect(context.gaps).toContain("关联需求未找到：REQ-9999");
  });
});

describe("workshop metadata header and status", () => {
  const context = () =>
    assembleWorkshopContext({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      templateKey: "requirement_confirmation",
      params: defaultWorkshopParams("requirement_confirmation", {
        audience: "业务方",
        purpose: "确认范围",
        relatedRequirements: ["REQ-0241"],
      }),
    });

  it("writes the complete metadata header and parses it back", () => {
    const ctx = context();
    const content = buildWorkshopDocContent({
      projectName: "项目一",
      template: workshopTemplate("requirement_confirmation"),
      params: ctx.params,
      context: ctx,
      body: "## 一、确认范围\n- 内容（来源：BR-001）",
      status: "AI 草稿",
    });
    expect(content).toContain("- 文档类型：业务沟通材料");
    expect(content).toContain("- 文档模板：需求确认单 / 范围与排除确认");
    expect(content).toContain("- 受众：业务方");
    expect(content).toContain("- 可见范围：对外");
    expect(content).toContain("- 关联需求：REQ-0241");
    expect(content).toContain("- 来源知识条目：BR-001、BP-001、OQ-001");
    expect(content).toContain("- 依据阶段文档：doc-prd@2、doc-ued@1");
    expect(content).toContain("- 依据素材：M-001");
    expect(content).toContain("- 文档状态：AI 草稿");
    expect(content).toContain("- 生成方式：AI 对话生成");

    const meta = parseWorkshopDocMeta(content);
    expect(meta.status).toBe("AI 草稿");
    expect(meta.scope).toBe("对外");
    expect(meta.template).toBe("需求确认单 / 范围与排除确认");
    expect(meta.sourceKnowledgeIds).toEqual(["BR-001", "BP-001", "OQ-001"]);
    expect(meta.basisStageDocs).toEqual(["doc-prd@2", "doc-ued@1"]);
    expect(meta.basisMaterials).toEqual(["M-001"]);
    expect(meta.body).toBe("## 一、确认范围\n- 内容（来源：BR-001）");
  });

  it("moves status through AI 草稿 → 待审 → 已定稿 without touching the body", () => {
    const ctx = context();
    const initial = buildWorkshopDocContent({
      projectName: "项目一",
      template: workshopTemplate("requirement_confirmation"),
      params: ctx.params,
      context: ctx,
      body: "## 一、确认范围\n- 内容（来源：BR-001）",
      status: "AI 草稿",
    });
    const reviewing = setWorkshopDocStatus(initial, "待审");
    expect(parseWorkshopDocMeta(reviewing).status).toBe("待审");
    expect(parseWorkshopDocMeta(reviewing).versionNote).toContain("待审");
    expect(workshopDocBody(reviewing)).toBe(workshopDocBody(initial));
    const finalized = setWorkshopDocStatus(reviewing, "已定稿");
    expect(parseWorkshopDocMeta(finalized).status).toBe("已定稿");
    expect(parseWorkshopDocMeta(finalized).versionNote).toBe("已定稿 · v1");
    expect(workshopDocBody(finalized)).toBe(workshopDocBody(initial));
  });

  it("replaces only the body and keeps header fields", () => {
    const ctx = context();
    const initial = buildWorkshopDocContent({
      projectName: "项目一",
      template: workshopTemplate("requirement_confirmation"),
      params: ctx.params,
      context: ctx,
      body: "old body",
      status: "待审",
    });
    const next = replaceWorkshopDocBody(initial, "new body");
    expect(parseWorkshopDocMeta(next).body).toBe("new body");
    expect(parseWorkshopDocMeta(next).status).toBe("待审");
    expect(parseWorkshopDocMeta(next).audience).toBe("业务方");
  });
});

describe("workshop local drafts and self-check", () => {
  const buildContext = () =>
    assembleWorkshopContext({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      templateKey: "progress_report",
      params: defaultWorkshopParams("progress_report", { relatedRequirements: ["REQ-0241"] }),
    });

  it("produces outline and deterministic body with citations, 待确认 and 待补充 placeholders", () => {
    const context = buildContext();
    const outline = buildLocalWorkshopOutline(context);
    expect(outline).toContain("一、阶段概览");
    expect(outline).toContain("受众：");
    const body = buildLocalWorkshopBody(context, outline);
    expect(body).toContain("（来源：BR-001）");
    expect(body).toContain("OQ-001");
    expect(body).toContain("待确认");
    expect(body).toContain("待补充");
    expect(body).toContain("doc-prd@2");
    expect(body).not.toMatch(/\d+%/);
  });

  it("flags missing sources, unconfirmed items and external sensitive info", () => {
    const meta = {
      project: "项目一",
      relatedRequirements: ["REQ-0241"],
      category: "业务沟通材料",
      versionNote: "AI 草稿 · v1",
      sourceKnowledgeIds: ["BR-001", "OQ-001"],
      template: "需求确认单 / 范围与排除确认",
      audience: "客户",
      purpose: "确认范围",
      scope: "对外",
      status: "AI 草稿" as const,
      basisMaterials: ["M-001"],
      basisStageDocs: ["doc-prd@2"],
      generationMethod: "AI 对话生成",
      body: "",
    };
    const missing = checkWorkshopDocument({
      meta,
      content: "## 一、确认范围\n- 范围说明，没有引用。",
    });
    expect(missing.issues.some((issue) => issue.kind === "missing_sources")).toBe(true);

    const unconfirmed = checkWorkshopDocument({
      meta,
      content: "## 一、确认范围\n- OQ-001 支付方式已确定（来源：OQ-001）",
      catalog: catalog(),
    });
    expect(unconfirmed.issues.some((issue) => issue.kind === "unconfirmed_item")).toBe(true);

    const sensitive = checkWorkshopDocument({
      meta,
      content: "## 一、确认范围\n- 见 MULT-123 内部风险（来源：BR-001）",
      catalog: catalog(),
    });
    expect(sensitive.issues.some((issue) => issue.kind === "sensitive_info" && issue.severity === "warning")).toBe(true);
    expect(sensitive.ok).toBe(false);

    const internal = checkWorkshopDocument({
      meta: { ...meta, scope: "内部" },
      content: "## 一、确认范围\n- 见 MULT-123 内部风险（来源：BR-001）",
      catalog: catalog(),
    });
    const internalSensitive = internal.issues.find((issue) => issue.kind === "sensitive_info");
    expect(internalSensitive?.severity).toBe("info");

    const clean = checkWorkshopDocument({
      meta,
      content: "## 一、确认范围\n- 范围说明（来源：BR-001）\n- OQ-001 待确认（来源：OQ-001）",
      catalog: catalog(),
    });
    expect(clean.issues).toEqual([]);
    expect(clean.ok).toBe(true);
  });

  it("flags unknown source references", () => {
    const result = checkWorkshopDocument({
      meta: {
        project: "项目一",
        relatedRequirements: [],
        category: "其他",
        versionNote: "AI 草稿 · v1",
        sourceKnowledgeIds: ["BR-001"],
        template: "",
        audience: "",
        purpose: "",
        scope: "内部",
        status: "AI 草稿",
        basisMaterials: [],
        basisStageDocs: [],
        generationMethod: "",
        body: "",
      },
      content: "- 内容（来源：BR-999）",
      catalog: catalog(),
    });
    expect(result.issues.some((issue) => issue.kind === "unknown_source")).toBe(true);
  });
});

describe("workshop diff and assistant prompt", () => {
  it("computes line-level add/remove/same diff", () => {
    const diff = workshopDiffLines("a\nb", "a\nc");
    expect(diff).toEqual([
      { kind: "same", text: "a" },
      { kind: "remove", text: "b" },
      { kind: "add", text: "c" },
    ]);
  });

  it("builds assistant prompts carrying params, sources and constraints", () => {
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      templateKey: "progress_report",
      params: defaultWorkshopParams("progress_report", {
        relatedRequirements: ["REQ-0241"],
        instruction: "突出里程碑",
      }),
    });
    const outlineMessage = buildWorkshopAssistantMessage({ mode: "outline", context });
    expect(outlineMessage).toContain("阶段进展周报 / 里程碑汇报");
    expect(outlineMessage).toContain("受众：内部项目组 / 管理层");
    expect(outlineMessage).toContain("突出里程碑");
    expect(outlineMessage).toContain("BR-001");
    expect(outlineMessage).toContain("doc-prd@2");
    expect(outlineMessage).toContain("待确认");
    expect(outlineMessage).toContain("不编造数据");

    const bodyMessage = buildWorkshopAssistantMessage({
      mode: "body",
      context,
      outline: "1. 一、阶段概览",
    });
    expect(bodyMessage).toContain("【已确认大纲】");
    expect(bodyMessage).toContain("1. 一、阶段概览");

    const reviseMessage = buildWorkshopAssistantMessage({
      mode: "revise",
      context,
      body: "旧正文",
      instruction: "补充风险",
    });
    expect(reviseMessage).toContain("旧正文");
    expect(reviseMessage).toContain("补充风险");
  });

  it("lists workshop docs from the three communication categories", () => {
    const docs = workshopDocsFromCatalog(catalog());
    expect(docs.map((doc) => doc.docId)).toEqual(["doc-weekly"]);
  });
});
