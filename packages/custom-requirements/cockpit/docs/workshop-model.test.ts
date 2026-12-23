import { describe, expect, it } from "vitest";
import type { ContractRecord } from "@multica/custom-omac/model";
import type { WorkbenchRequirement } from "../workbench-model";
import { STAGE_DOC_CATEGORIES, parseDocsCatalog } from "./model";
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
        doc_id: "doc-training",
        doc_title: "用户操作手册 - 项目一",
        revision: 1,
        category: "交付与培训",
        project: "项目一",
        related_requirements: [],
        version_note: "v1",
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
    archive_docs: [
      { id: "doc-archive-biz", title: "业务知识归档 - 项目一", revision: 2, folder_id: "folder-archive" },
      { id: "doc-archive-eng", title: "工程实践归档 - 项目一", revision: 1, folder_id: "folder-archive" },
    ],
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
  it("exposes the P0 templates and five P1 templates without research/minutes templates", () => {
    expect(WORKSHOP_TEMPLATES.map((entry) => entry.key)).toEqual([
      "progress_report",
      "requirement_confirmation",
      "review_decision",
      "change_notice",
      "solution_report",
      "user_manual",
      "acceptance_checklist",
      "release_announcement",
      "retro_summary",
    ]);
    expect(WORKSHOP_TEMPLATES.map((entry) => entry.category)).toEqual([
      "阶段交流材料",
      "业务沟通材料",
      "其他",
      "业务沟通材料",
      "阶段交流材料",
      "交付与培训",
      "交付与培训",
      "业务沟通材料",
      "业务沟通材料",
    ]);
    for (const template of WORKSHOP_TEMPLATES) {
      const text = `${template.label}${template.shortLabel}${template.description}`;
      expect(text).not.toContain("调研成稿");
      expect(text).not.toContain("会议纪要");
      expect(text).not.toContain("会议总结");
    }
  });

  it("exposes the new 交付与培训 category in the stage category list", () => {
    expect(STAGE_DOC_CATEGORIES).toContain("交付与培训");
  });

  it("infers a template from free-form instructions", () => {
    expect(inferWorkshopTemplate("生成本周阶段进展周报")).toBe("progress_report");
    expect(inferWorkshopTemplate("起草需求范围确认单")).toBe("requirement_confirmation");
    expect(inferWorkshopTemplate("记录评审结论与关键决策")).toBe("review_decision");
    expect(inferWorkshopTemplate("写一份变更说明与影响告知")).toBe("change_notice");
    expect(inferWorkshopTemplate("生成方案汇报材料")).toBe("solution_report");
    expect(inferWorkshopTemplate("生成用户操作手册与培训 FAQ")).toBe("user_manual");
    expect(inferWorkshopTemplate("整理验收清单和交付确认单")).toBe("acceptance_checklist");
    expect(inferWorkshopTemplate("起草上线公告")).toBe("release_announcement");
    expect(inferWorkshopTemplate("生成对外项目总结与复盘摘要")).toBe("retro_summary");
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

  it("lists workshop docs from the communication and delivery categories", () => {
    const docs = workshopDocsFromCatalog(catalog());
    expect(docs.map((doc) => doc.docId)).toEqual(["doc-weekly", "doc-training"]);
  });
});

const P1_PRD_CONTENT = [
  "### REQ-001 超期退货特批申请",
  "- 优先级：P0",
  "- 关联规则：BR-001",
  "- 说明：超期 VIP 客户可申请特批",
  "- 字段：",
  "  - 申请金额 | 数值输入 | 必填，>0 | BR-001",
  "- 交互规则：",
  "  - IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限",
  "- 验收标准：",
  "  - 输入 6000 元时按钮置灰并提示超期金额超限",
  "",
].join("\n");

const P1_PRD_PREVIOUS = P1_PRD_CONTENT.replace(
  "输入 6000 元时按钮置灰并提示超期金额超限",
  "旧标准：输入 6000 元时可提交",
);

function p1Snapshot() {
  return {
    docId: "doc-prd",
    title: "PRD - REQ-0241 补货",
    category: "PRD",
    revision: 2,
    content: P1_PRD_CONTENT,
    previousRevision: 1,
    previousContent: P1_PRD_PREVIOUS,
  };
}

function p1Contract(overrides: Partial<ContractRecord> = {}): ContractRecord {
  return {
    id: "cta",
    version: 1,
    wish: "实现补货特批",
    attachments: [],
    createdAt: 1,
    contractPath: "/tmp/contract.json",
    execution: "not_configured",
    sync: "disabled",
    parentIssueId: "issue-1",
    tasks: [
      {
        id: "TASK-1",
        title: "特批验收任务",
        role: "Worker",
        deps: [],
        stage: "review",
        acceptance: [
          {
            text: "超期特批验收",
            status: "passed",
            evidence: "https://cdn.example.com/demo.mp4",
          },
        ],
        logs: [],
      },
    ],
    ...overrides,
  };
}

function deliveredRows(): WorkbenchRequirement[] {
  return [
    {
      ...ROWS[0]!,
      statusKey: "released",
      status: "已发布",
      lifecycle: "released",
      lifecycleLabel: "已发布",
    },
    ROWS[1]!,
  ];
}

function p1Context(
  templateKey: Parameters<typeof defaultWorkshopParams>[0],
  overrides: Partial<Parameters<typeof assembleWorkshopContext>[0]> = {},
  params = defaultWorkshopParams(templateKey, { relatedRequirements: ["REQ-0241"] }),
) {
  return assembleWorkshopContext({
    projectName: "项目一",
    catalog: catalog(),
    requirements: deliveredRows(),
    templateKey,
    params,
    contracts: [p1Contract()],
    docSnapshots: [p1Snapshot()],
    ...overrides,
  });
}

function p1Content(templateKey: Parameters<typeof workshopTemplate>[0], context: ReturnType<typeof p1Context>) {
  const body = buildLocalWorkshopBody(context, buildLocalWorkshopOutline(context));
  const content = buildWorkshopDocContent({
    projectName: "项目一",
    template: workshopTemplate(templateKey),
    params: context.params,
    context,
    body,
    status: "AI 草稿",
  });
  return { body, content, meta: parseWorkshopDocMeta(content) };
}

describe("MULT-106 P1 delivery and communication templates", () => {
  it("assembles change diffs, scope/exclusions and generates a change notice", () => {
    const params = defaultWorkshopParams("change_notice", {
      relatedRequirements: ["REQ-0241"],
      scopeItems: ["新增超期特批申请"],
      exclusionItems: ["不含结算模块"],
    });
    const context = p1Context("change_notice", {}, params);
    expect(context.scopeItems).toEqual(["新增超期特批申请"]);
    expect(context.exclusionItems).toEqual(["不含结算模块"]);
    expect(context.changeDiffs).toHaveLength(1);
    expect(context.changeDiffs[0]).toMatchObject({
      docId: "doc-prd",
      fromRevision: 1,
      toRevision: 2,
    });
    expect(context.changeDiffs[0]?.addedLines.join(" ")).toContain("按钮置灰");
    expect(context.changeDiffs[0]?.removedLines.join(" ")).toContain("旧标准");

    const { body, content, meta } = p1Content("change_notice", context);
    expect(body).toContain("新增：");
    expect(body).toContain("移除：");
    expect(body).toContain("新增超期特批申请");
    expect(body).toContain("不含结算模块");
    expect(body).toContain("BR-001");
    expect(body).toContain("待确认");
    expect(content).toContain("- 文档类型：业务沟通材料");
    expect(content).toContain("- 变更差异：doc-prd@1→2");
    expect(meta.template).toBe("变更说明与影响告知");
    const check = checkWorkshopDocument({ meta, content, catalog: catalog(), context });
    expect(check.ok).toBe(true);

    const message = buildWorkshopAssistantMessage({ mode: "body", context, outline: buildLocalWorkshopOutline(context) });
    expect(message).toContain("【新旧版本差异】");
    expect(message).toContain("revision 1 → 2");
    expect(message).toContain("【范围与排除项】");
    expect(message).toContain("不得编造");
  });

  it("generates an internal solution report and hides internal pending items in the external version", () => {
    const internalParams = defaultWorkshopParams("solution_report", {
      relatedRequirements: ["REQ-0241"],
      scope: "内部",
    });
    const internal = p1Context("solution_report", {}, internalParams);
    const internalDoc = p1Content("solution_report", internal);
    expect(internalDoc.body).toContain("BP-001");
    expect(internalDoc.body).toContain("待确认");
    expect(internalDoc.content).toContain("- 文档类型：阶段交流材料");
    expect(
      checkWorkshopDocument({
        meta: internalDoc.meta,
        content: internalDoc.content,
        catalog: catalog(),
        context: internal,
      }).ok,
    ).toBe(true);

    const externalParams = defaultWorkshopParams("solution_report", {
      relatedRequirements: ["REQ-0241"],
      scope: "对外",
    });
    const external = p1Context("solution_report", {}, externalParams);
    const externalDoc = p1Content("solution_report", external);
    expect(externalDoc.body).toContain("对外版提示");
    expect(externalDoc.body).toContain("待确认");
    expect(externalDoc.body).not.toContain("BP-001");
    expect(externalDoc.body).not.toContain("OQ-001");
    expect(
      checkWorkshopDocument({
        meta: externalDoc.meta,
        content: externalDoc.content,
        catalog: catalog(),
        context: external,
      }).ok,
    ).toBe(true);
    const message = buildWorkshopAssistantMessage({ mode: "outline", context: external });
    expect(message).toContain("对外版不得泄露内部未决项");
  });

  it("generates a user manual/FAQ with steps traceable to REQ and rules", () => {
    const context = p1Context("user_manual");
    expect(context.knowledge.map((entry) => entry.id)).toEqual(["BR-001", "BP-001"]);
    expect(context.prdRequirements).toHaveLength(1);
    expect(context.prdRequirements[0]).toMatchObject({
      reqId: "REQ-001",
      title: "超期退货特批申请",
      sourceRef: "doc-prd@2",
    });
    expect(context.prdRequirements[0]?.fields[0]?.name).toBe("申请金额");

    const { body, content, meta } = p1Content("user_manual", context);
    expect(body).toContain("步骤：超期退货特批申请（需求：REQ-001；来源：doc-prd@2）");
    expect(body).toContain("字段「申请金额」");
    expect(body).toContain("BR-001");
    expect(body).toContain("FAQ");
    expect(body).toContain("异常处理");
    expect(body).toContain("待确认");
    expect(content).toContain("- 文档类型：交付与培训");
    expect(meta.category).toBe("交付与培训");
    const check = checkWorkshopDocument({ meta, content, catalog: catalog(), context });
    expect(check.issues.filter((issue) => issue.kind === "unknown_source")).toEqual([]);
    expect(check.ok).toBe(true);
    const message = buildWorkshopAssistantMessage({ mode: "body", context });
    expect(message).toContain("【PRD REQ 与验收标准】");
    expect(message).toContain("REQ-001");
    expect(message).toContain("面向非技术受众");
  });

  it("assembles delivery evidence and release facts for the acceptance checklist", () => {
    const context = p1Context("acceptance_checklist");
    expect(context.deliveryEvidence).toHaveLength(1);
    expect(context.deliveryEvidence[0]).toMatchObject({
      requirementId: "REQ-0241",
      contractId: "cta",
      contractVersion: 1,
      evidenceKind: "video",
      evidenceUrl: "https://cdn.example.com/demo.mp4",
      ref: "cta@v1",
    });
    expect(context.releaseFacts[0]).toMatchObject({
      requirementId: "REQ-0241",
      released: true,
    });

    const { body, content, meta } = p1Content("acceptance_checklist", context);
    expect(body).toContain("验收标准：输入 6000 元时按钮置灰并提示超期金额超限");
    expect(body).toContain("https://cdn.example.com/demo.mp4");
    expect(body).toContain("已发布");
    expect(body).toContain("验收人 / 日期：（待确认）");
    expect(content).toContain("- 文档类型：交付与培训");
    const check = checkWorkshopDocument({ meta, content, catalog: catalog(), context });
    expect(check.issues.filter((issue) => issue.kind === "unknown_source")).toEqual([]);
    expect(check.ok).toBe(true);
    const message = buildWorkshopAssistantMessage({ mode: "body", context });
    expect(message).toContain("【交付证据与发布事实（研发工作台，只读引用）】");
    expect(message).toContain("https://cdn.example.com/demo.mp4");
    expect(message).toContain("不得复制或编造证据");
  });

  it("generates a release/delivery announcement leaving missing facts as 待补充", () => {
    const context = p1Context("release_announcement");
    expect(context.releaseFacts.some((fact) => fact.released)).toBe(true);
    const { body, content, meta } = p1Content("release_announcement", context);
    expect(body).toContain("上线/交付时间：（待补充");
    expect(body).toContain("支持渠道：（待补充");
    expect(body).toContain("已发布");
    expect(body).toContain("待确认");
    expect(content).toContain("- 文档类型：业务沟通材料");
    const check = checkWorkshopDocument({ meta, content, catalog: catalog(), context });
    expect(check.ok).toBe(true);
    const message = buildWorkshopAssistantMessage({ mode: "body", context });
    expect(message).toContain("上线 / 交付公告");
    expect(message).toContain("不得编造日期或渠道");
  });

  it("cites 04 复盘归档 and delivery facts for the external retro summary without copying archives", () => {
    const context = p1Context("retro_summary");
    expect(context.archiveDocs.map((source) => source.ref)).toEqual([
      "doc-archive-biz@2",
      "doc-archive-eng@1",
    ]);
    expect(context.releaseFacts.some((fact) => fact.released)).toBe(true);
    const { body, content, meta } = p1Content("retro_summary", context);
    expect(body).toContain("业务知识归档 - 项目一（依据：doc-archive-biz@2）");
    expect(body).toContain("工程实践归档 - 项目一（依据：doc-archive-eng@1）");
    expect(body).toContain("已发布");
    expect(body).not.toContain("归档正文");
    expect(content).toContain("- 文档类型：业务沟通材料");
    expect(content).toContain("- 文档模板：对外项目总结 / 复盘摘要");
    expect(content).toContain("- 依据归档：doc-archive-biz@2、doc-archive-eng@1");
    expect(content).not.toContain("04 复盘归档 中暂无归档文档");
    expect(meta.basisArchiveDocs).toEqual(["doc-archive-biz@2", "doc-archive-eng@1"]);
    const check = checkWorkshopDocument({ meta, content, catalog: catalog(), context });
    expect(check.issues.filter((issue) => issue.kind === "unknown_source")).toEqual([]);
    expect(check.ok).toBe(true);
    const message = buildWorkshopAssistantMessage({ mode: "body", context });
    expect(message).toContain("04 复盘归档（只读引用，不复制归档正文）");
    expect(message).toContain("doc-archive-biz@2");
    expect(message).toContain("不得复制归档正文");
  });

  it("flags a missing archive gap for the retro summary instead of fabricating citations", () => {
    const emptyCatalog = parseDocsCatalog({
      ...{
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
        materials: [],
        knowledge: [],
        stage_docs: [],
        archive_docs: [],
        validation_issues: [],
      },
    })!;
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: emptyCatalog,
      requirements: ROWS,
      templateKey: "retro_summary",
      params: defaultWorkshopParams("retro_summary"),
    });
    expect(context.archiveDocs).toEqual([]);
    expect(context.gaps.join(" ")).toContain("04 复盘归档 中暂无归档文档可引用");
    const body = buildLocalWorkshopBody(context);
    expect(body).toContain("待补充");
    expect(body).not.toContain("doc-archive-");
  });
});
