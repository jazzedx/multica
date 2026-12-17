// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseDocsCatalog, parseDocsKnowledgeChanges } from "./model";
import {
  buildCoverageReport,
  buildUedModel,
  controlKindForLabel,
  deriveAcceptance,
  evaluateUed,
  extractAssetIds,
  generatePrdDraft,
  generateStateDraft,
  generateUedDraft,
  nextReqId,
  parseInteractionRule,
  parsePrdSpec,
  parseSpecFieldLines,
  renderPrdSpec,
  renderSpecRequirement,
  renderUedExportHtml,
  replaceStageDocBody,
  splitSpecLines,
  studioAssets,
  studioDecisionDocs,
  syncChangedRules,
  upsertSpecRequirement,
  type PrdSpec,
  type SpecRequirement,
  type StudioAsset,
} from "./studio-model";

function rawCatalog() {
  return {
    project_id: "p1",
    project_name: "项目一",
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
    knowledge: [
      {
        key: "business_process",
        title: "业务流程",
        prefix: "BP",
        documents: [{ id: "doc-bp", title: "业务流程", revision: 1 }],
        entries: [
          {
            id: "BP-001",
            title: "超期退货特批流程",
            content: "提交特批申请后进入区域总经理审批",
            flow_steps: "提交申请 → 区域总经理审批 → 财务复核",
            flow_exception: "金额超限退回",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "已确认",
          },
        ],
      },
      {
        key: "business_rule",
        title: "业务规则",
        prefix: "BR",
        documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
        entries: [
          {
            id: "BR-004",
            title: "超期退货特批限额",
            content: "超期 VIP 客户金额 ≤ 5000 元可特批",
            condition: "超期",
            action: "金额 ≤ 5000 可特批",
            exception: "超过 5000 拒绝",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "已确认",
          },
          {
            id: "BR-005",
            title: "超期 30 天禁用",
            content: "超期超过 30 天禁止申请",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "待确认",
          },
          {
            id: "BR-006",
            title: "已废弃规则",
            content: "旧规则",
            source: "",
            related_requirements: [],
            status: "已废弃",
          },
        ],
      },
      {
        key: "business_term",
        title: "业务术语",
        prefix: "TM",
        documents: [],
        entries: [
          {
            id: "TM-001",
            title: "逆向退货",
            content: "客户退回已签收商品",
            source: "素材：M-001",
            status: "已确认",
          },
        ],
      },
      {
        key: "pain_goal",
        title: "业务痛点与目标",
        prefix: "PN",
        documents: [],
        entries: [
          {
            id: "PN-001",
            title: "时效约束",
            content: "7 天内完成退款",
            source: "素材：M-001",
            status: "待确认",
          },
        ],
      },
      {
        key: "open_question",
        title: "待确认问题",
        prefix: "OQ",
        documents: [],
        entries: [
          {
            id: "OQ-001",
            title: "退款方式？",
            content: "待确认",
            source: "",
            status: "待确认",
          },
        ],
      },
    ],
    stage_docs: [
      {
        doc_id: "doc-adr",
        doc_title: "ADR-001 超期审批决策",
        revision: 1,
        category: "契约与决策",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v1",
        source_knowledge_ids: [],
      },
    ],
    archive_docs: [],
    validation_issues: [],
  };
}

function catalogFixture() {
  const catalog = parseDocsCatalog(rawCatalog());
  if (!catalog) throw new Error("catalog parse failed");
  return catalog;
}

const STRUCTURED_REQ: SpecRequirement = {
  id: "REQ-001",
  title: "超期退货特批申请",
  priority: "P0",
  ruleRefs: ["BR-004", "BP-001"],
  description: "超期 VIP 客户可申请特批",
  fields: [
    { name: "申请金额", control: "数值输入", validation: "必填，>0", ruleRefs: ["BR-004"] },
    { name: "超期天数", control: "数值输入", validation: "必填，≥0", ruleRefs: ["BR-004"] },
  ],
  interactions: [
    "IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限",
    "IF 超期天数 > 30 -> 禁用提交按钮；提示：超期超过 30 天彻底禁用",
  ],
  acceptance: ["输入 6000 元时按钮置灰并提示超期金额超限"],
};

const STRUCTURED_PRD = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：v1.2",
  "",
  "## 正文",
  "",
  renderSpecRequirement(STRUCTURED_REQ),
  "",
].join("\n");

describe("studio assets", () => {
  it("maps MOD/FLOW/RULE/CONST assets and skips deprecated entries", () => {
    const catalog = catalogFixture();
    const assets = studioAssets(catalog);
    expect(assets.map((asset) => asset.id)).toEqual(["BP-001", "BR-004", "BR-005", "TM-001", "PN-001"]);
    expect(assets.find((asset) => asset.id === "BP-001")).toMatchObject({
      domain: "flow",
      locked: true,
      steps: ["提交申请", "区域总经理审批", "财务复核"],
    });
    expect(assets.find((asset) => asset.id === "BR-005")).toMatchObject({
      domain: "rule",
      locked: false,
      status: "待确认",
    });
    expect(assets.some((asset) => asset.id === "BR-006")).toBe(false);
    expect(assets.some((asset) => asset.id === "OQ-001")).toBe(false);
    expect(studioDecisionDocs(catalog).map((doc) => doc.docTitle)).toEqual([
      "ADR-001 超期审批决策",
    ]);
  });

  it("parses structured entry fields and change records", () => {
    const catalog = catalogFixture();
    const bp = catalog.knowledge[0]?.entries[0];
    expect(bp?.flowSteps).toBe("提交申请 → 区域总经理审批 → 财务复核");
    expect(bp?.flowException).toBe("金额超限退回");
    const asset = studioAssets(catalog).find((entry) => entry.id === "BR-004");
    expect(asset?.summary).toContain("条件：超期");

    const changes = parseDocsKnowledgeChanges({
      project_id: "p1",
      entries: {
        "BR-004": {
          change: "revised",
          doc_id: "doc-br",
          revision: 3,
          version_number: 3,
          previous_version: 2,
          changed_fields: ["content"],
        },
        bad: { change: "unknown" },
      },
    });
    expect(changes?.entries["BR-004"]?.change).toBe("revised");
    expect(changes?.entries["BR-004"]?.changedFields).toEqual(["content"]);
    expect(changes?.entries.bad).toBeUndefined();
    expect(parseDocsKnowledgeChanges(null)).toBeNull();
  });

  it("extracts asset IDs while ignoring requirement IDs", () => {
    expect(extractAssetIds("关联 BR-004、BP-001 与 REQ-0241，另见 RULE-99")).toEqual([
      "BR-004",
      "BP-001",
      "RULE-99",
    ]);
  });
});

describe("structured PRD spec", () => {
  it("parses and renders structured REQ blocks with the original preamble", () => {
    const spec = parsePrdSpec(STRUCTURED_PRD);
    expect(spec.preamble).toContain("- 文档类型：PRD");
    expect(spec.requirements).toHaveLength(1);
    const requirement = spec.requirements[0]!;
    expect(requirement.id).toBe("REQ-001");
    expect(requirement.title).toBe("超期退货特批申请");
    expect(requirement.priority).toBe("P0");
    expect(requirement.ruleRefs).toEqual(["BR-004", "BP-001"]);
    expect(requirement.fields).toEqual(STRUCTURED_REQ.fields);
    expect(requirement.interactions).toEqual(STRUCTURED_REQ.interactions);
    expect(requirement.acceptance).toEqual(STRUCTURED_REQ.acceptance);

    const rendered = renderPrdSpec(spec);
    expect(rendered).toBe(STRUCTURED_PRD);
  });

  it("parses legacy PRD bullets without requiring fields", () => {
    const spec = parsePrdSpec(
      "### REQ-001 登录\n- 优先级：P0\n- 业务规则：验证码登录\n- 验收标准：输入正确验证码可登录\n",
    );
    expect(spec.requirements[0]).toMatchObject({
      id: "REQ-001",
      title: "登录",
      priority: "P0",
      fields: [],
      interactions: ["验证码登录"],
      acceptance: ["输入正确验证码可登录"],
    });
  });

  it("upserts requirements and derives the next REQ id", () => {
    const spec = parsePrdSpec(STRUCTURED_PRD);
    expect(nextReqId(spec)).toBe("REQ-002");
    const updated = upsertSpecRequirement(STRUCTURED_PRD, {
      ...STRUCTURED_REQ,
      priority: "P1",
      interactions: ["IF 申请金额 > 4000 -> 禁用提交按钮；提示：超期金额超限"],
    });
    expect(updated).toContain("优先级：P1");
    expect(updated).toContain("IF 申请金额 > 4000");
    expect(updated).not.toContain("IF 超期天数 > 30");
    expect(updated.match(/### REQ-/g)).toHaveLength(1);

    const appended = upsertSpecRequirement(updated, {
      ...STRUCTURED_REQ,
      id: "REQ-002",
      title: "补充需求",
    });
    expect(nextReqId(parsePrdSpec(appended))).toBe("REQ-003");
    expect(parsePrdSpec(appended).requirements.map((item) => item.id)).toEqual([
      "REQ-001",
      "REQ-002",
    ]);
  });

  it("parses inline field and line editors", () => {
    expect(parseSpecFieldLines("申请金额 | 数值输入 | 必填，>0 | BR-004\n\n说明 | 多行文本 | 必填")).toEqual([
      { name: "申请金额", control: "数值输入", validation: "必填，>0", ruleRefs: ["BR-004"] },
      { name: "说明", control: "多行文本", validation: "必填", ruleRefs: [] },
    ]);
    expect(splitSpecLines("第一行\n\n 第二行 \n")).toEqual(["第一行", "第二行"]);
  });
});

describe("UED wireframe evaluation", () => {
  it("infers control kinds from labels", () => {
    expect(controlKindForLabel("数值输入")).toBe("number");
    expect(controlKindForLabel("多行文本")).toBe("textarea");
    expect(controlKindForLabel("附件上传")).toBe("file");
    expect(controlKindForLabel("下拉选择")).toBe("select");
    expect(controlKindForLabel("单行文本")).toBe("text");
  });

  it("parses interaction rules into numeric conditions and prompts", () => {
    expect(parseInteractionRule("IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限")).toEqual({
      raw: "IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限",
      conditions: [{ operand: "申请金额", operator: ">", value: 5000 }],
      disable: true,
      message: "超期金额超限",
    });
    expect(parseInteractionRule("IF 申请金额 > 5000 且 超期天数 ≥ 30 -> 禁止提交")).toMatchObject({
      conditions: [
        { operand: "申请金额", operator: ">", value: 5000 },
        { operand: "超期天数", operator: ">=", value: 30 },
      ],
      disable: true,
      message: "不满足提交条件",
    });
    expect(parseInteractionRule("无条件文本")).toBeNull();
  });

  it("evaluates required, numeric, length, file and interaction rules", () => {
    const requirement: SpecRequirement = {
      ...STRUCTURED_REQ,
      fields: [
        ...STRUCTURED_REQ.fields,
        { name: "说明", control: "多行文本", validation: "必填，最多 10 字", ruleRefs: [] },
        { name: "证明附件", control: "附件上传", validation: "必填，仅支持 PDF、JPG", ruleRefs: [] },
      ],
    };
    const model = buildUedModel(requirement);
    expect(model.fields.find((field) => field.name === "说明")?.control).toBe("textarea");
    expect(model.fields.find((field) => field.name === "证明附件")?.control).toBe("file");

    const empty = evaluateUed(model, {
      申请金额: "",
      超期天数: "",
      说明: "",
      证明附件: "",
    });
    expect(empty.disabled).toBe(false);
    expect(empty.valid).toBe(false);
    expect(empty.fieldErrors.申请金额).toBe("申请金额为必填项");

    const blockedByAmount = evaluateUed(model, {
      申请金额: "6000",
      超期天数: "5",
      说明: "正常说明",
      证明附件: "proof.pdf",
    });
    expect(blockedByAmount.disabled).toBe(true);
    expect(blockedByAmount.notices).toContain("超期金额超限");
    expect(blockedByAmount.valid).toBe(false);

    const blockedByDays = evaluateUed(model, {
      申请金额: "3000",
      超期天数: "31",
      说明: "正常说明",
      证明附件: "proof.jpg",
    });
    expect(blockedByDays.disabled).toBe(true);
    expect(blockedByDays.notices).toContain("超期超过 30 天彻底禁用");

    const valid = evaluateUed(model, {
      申请金额: "3000",
      超期天数: "5",
      说明: "正常说明",
      证明附件: "proof.pdf",
    });
    expect(valid.valid).toBe(true);
    expect(valid.disabled).toBe(false);
    expect(valid.notices).toEqual([]);

    const invalid = evaluateUed(model, {
      申请金额: "abc",
      超期天数: "-1",
      说明: "这条说明明显超过了十个字",
      证明附件: "proof.exe",
    });
    expect(invalid.fieldErrors.申请金额).toBe("申请金额请输入数值");
    expect(invalid.fieldErrors.超期天数).toBe("超期天数需满足 ≥0");
    expect(invalid.fieldErrors.说明).toBe("说明最多输入 10 字");
    expect(invalid.fieldErrors.证明附件).toBe("证明附件仅支持 PDF/JPG 格式");

    const zero = evaluateUed(model, {
      申请金额: "0",
      超期天数: "5",
      说明: "正常",
      证明附件: "proof.pdf",
    });
    expect(zero.fieldErrors.申请金额).toBe("申请金额需满足 >0");
  });
});

describe("rule coverage gate", () => {
  it("reports covered and uncovered rules, unknown references and unconfirmed rules", () => {
    const catalog = catalogFixture();
    const spec = parsePrdSpec(STRUCTURED_PRD);
    const report = buildCoverageReport(catalog, spec);
    expect(report.total).toBe(2);
    expect(report.covered).toBe(1);
    expect(report.percent).toBe(50);
    expect(report.uncovered.map((item) => item.rule.id)).toEqual(["BR-005"]);
    expect(report.items.find((item) => item.rule.id === "BR-004")?.coveredBy).toEqual([
      "REQ-001",
    ]);
    expect(report.unlockedRules.map((rule) => rule.id)).toEqual(["BR-005"]);
    expect(report.unknownRefs).toEqual([]);
  });

  it("flags references to unknown assets and keeps empty catalogs at 100%", () => {
    const spec: PrdSpec = {
      preamble: "",
      requirements: [{ ...STRUCTURED_REQ, ruleRefs: ["BR-004", "RULE-99"] }],
    };
    const report = buildCoverageReport(catalogFixture(), spec);
    expect(report.unknownRefs).toEqual([{ reqId: "REQ-001", ref: "RULE-99" }]);

    const empty = buildCoverageReport(null, spec);
    expect(empty.total).toBe(0);
    expect(empty.percent).toBe(100);
  });
});

describe("draft generation and sync", () => {
  it("generates a PRD draft with derived fields and interactions from mounted assets", () => {
    const catalog = catalogFixture();
    const assets = studioAssets(catalog);
    const rule = assets.find((asset) => asset.id === "BR-004")!;
    const draft = generatePrdDraft({ preamble: "", requirements: [] }, [rule]);
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("prd");
    expect(draft?.requirement?.id).toBe("REQ-001");
    expect(draft?.requirement?.ruleRefs).toEqual(["BR-004"]);
    expect(draft?.requirement?.fields[0]).toMatchObject({
      name: "金额",
      control: "数值输入",
      validation: "必填，>0",
      ruleRefs: ["BR-004"],
    });
    expect(draft?.requirement?.interactions[0]).toBe(
      "IF 金额 > 5000 -> 禁用提交按钮；提示：金额不满足 BR-004 阈值",
    );
    expect(draft?.content).toContain("### REQ-001 超期退货特批限额");
    expect(draft?.requirement?.acceptance.length).toBeGreaterThan(0);

    const model = buildUedModel(draft!.requirement!);
    expect(evaluateUed(model, { 金额: "6000" }).disabled).toBe(true);
    expect(generatePrdDraft({ preamble: "", requirements: [] }, [])).toBeNull();
  });

  it("generates UED and state-machine drafts and acceptance criteria", () => {
    const catalog = catalogFixture();
    const assets = studioAssets(catalog);
    const spec = parsePrdSpec(STRUCTURED_PRD);
    const uedDraft = generateUedDraft(spec, "REQ-001");
    expect(uedDraft?.kind).toBe("ued");
    expect(uedDraft?.content).toContain("## REQ-001 超期退货特批申请");
    expect(uedDraft?.content).toContain("字段：申请金额");
    expect(uedDraft?.content).toContain("交互：IF 申请金额 > 5000");

    const flow = assets.find((asset) => asset.id === "BP-001")!;
    const stateDraft = generateStateDraft(catalog, [flow]);
    expect(stateDraft?.kind).toBe("state");
    expect(stateDraft?.content).toContain("提交申请 → 区域总经理审批 → 财务复核");
    expect(generateStateDraft(null, [])).toBeNull();

    const acceptance = deriveAcceptance(STRUCTURED_REQ);
    expect(acceptance).toContain("字段「申请金额」为空时阻止提交并提示必填");
    expect(
      acceptance.some((line) => line.includes("提交按钮禁用") && line.includes("超期金额超限")),
    ).toBe(true);
  });

  it("syncs changed rules into referencing requirements once", () => {
    const catalog = catalogFixture();
    const assets = studioAssets(catalog);
    const flow: StudioAsset = assets.find((asset) => asset.id === "BP-001")!;
    const spec: PrdSpec = { preamble: "", requirements: [STRUCTURED_REQ] };

    const first = syncChangedRules(spec, assets, ["BR-004"]);
    expect(first.updatedReqIds).toEqual(["REQ-001"]);
    expect(first.addedCount).toBeGreaterThan(0);
    const synced = first.spec.requirements[0]!;
    expect(synced.interactions.some((line) => line.includes("IF 金额 > 5000"))).toBe(true);

    const second = syncChangedRules(first.spec, assets, ["BR-004"]);
    expect(second.addedCount).toBe(0);
    expect(second.updatedReqIds).toEqual([]);

    const untouched = syncChangedRules(spec, [flow], ["BP-001"]);
    expect(untouched.updatedReqIds).toEqual([]);
    expect(untouched.addedCount).toBe(0);
  });
});

describe("doc body and HTML export helpers", () => {
  it("replaces the stage doc body while preserving the metadata header", () => {
    const content = "- 项目：项目一\n- 文档类型：UED\n\n## 正文\n\n旧内容\n";
    expect(replaceStageDocBody(content, "新内容")).toBe(
      "- 项目：项目一\n- 文档类型：UED\n\n## 正文\n\n新内容\n",
    );
    expect(replaceStageDocBody("无正文标题", "新内容")).toBe("新内容\n");
  });

  it("renders a standalone interactive HTML demo package", () => {
    const catalog = catalogFixture();
    const spec = parsePrdSpec(STRUCTURED_PRD);
    const model = buildUedModel(spec.requirements[0]!);
    const html = renderUedExportHtml(model, spec);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("超期退货特批申请");
    expect(html).toContain("申请金额");
    expect(html).toContain("超期金额超限");
    expect(html).toContain("var MODEL =");
    expect(html).toContain("REQ-001");
    expect(html).toContain("evaluate(values)");
    expect(catalog.projectId).toBe("p1");
  });
});
