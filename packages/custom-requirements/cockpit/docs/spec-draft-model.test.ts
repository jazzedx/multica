// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildAnalysisPackage } from "./analysis-model";
import { parseDocsCatalog } from "./model";
import { g3Precheck, generatePrdDraftForRequirement } from "./prd-model";
import { g4Precheck, generateUedDraftForRequirement } from "./ued-model";
import {
  buildPrdDraftFromAi,
  buildUedDraftFromAi,
  parseSpecDraftReply,
} from "./spec-draft-model";

const CATALOG = parseDocsCatalog({
  project_id: "p1",
  project_name: "项目一",
  exists: true,
  tree: {
    root_folder: { id: "f-root", title: "项目知识库" },
    project_folder: { id: "f-project", title: "项目一" },
    folders: {
      materials: { id: "f-materials", title: "01 原始素材" },
      knowledge: { id: "f-knowledge", title: "02 业务知识" },
      stages: { id: "f-stages", title: "03 阶段文档" },
      archive: { id: "f-archive", title: "04 复盘归档" },
    },
  },
  materials: [
    { doc_id: "doc-mat", doc_title: "MAT-001 访谈纪要", material_id: "MAT-001", name: "访谈纪要" },
  ],
  knowledge: [
    {
      key: "br",
      title: "业务规则",
      prefix: "BR",
      documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
      entries: [
        {
          id: "BR-001",
          title: "超期退货特批限额",
          content: "超期 VIP 客户金额不超过 5000 元可特批",
          related_requirements: ["REQ-0241"],
          status: "已确认",
        },
        {
          id: "BR-002",
          title: "超期 30 天禁用",
          content: "超期超过 30 天禁止申请",
          related_requirements: ["REQ-0241"],
          status: "已确认",
        },
      ],
    },
  ],
})!;

const DESCRIPTION = [
  "支持列表导出。",
  "",
  "## 来源追溯",
  "",
  "- 来源：客户",
  "- 素材：MAT-001",
  "- 知识条目：BR-001、BR-002",
  "",
  "## 范围",
  "",
  "- 列表导出",
  "",
  "## 排除项",
  "",
  "- 导入",
].join("\n");

function buildPackage() {
  return buildAnalysisPackage({
    requirementId: "REQ-0241",
    requirementTitle: "导出需求",
    issueId: "issue-1",
    description: DESCRIPTION,
    catalog: CATALOG,
    comments: [],
  });
}

const AI_PRD_BODY = [
  "## 来源引用",
  "- MAT-001《访谈纪要》（material）：客户希望列表导出",
  "",
  "## 待确认",
  "- 待确认：非功能指标需业务确认",
  "",
  "### REQ-001 列表导出",
  "- 优先级：P1",
  "- 关联规则：BR-001、BR-002",
  "- 说明：支持列表导出（来源：MAT-001）",
  "- 核心流程：",
  "  - 1. 选择条件并导出（来源：BR-001）",
  "- 异常流：",
  "  - 超期超过 30 天禁止申请（来源：BR-002）",
  "- 非功能：",
  "  - 性能：待确认",
  "- 字段：",
  "  - 申请金额 | 数值输入 | 必填，>0 | BR-001",
  "- 交互规则：",
  "  - IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限（来源：BR-001）",
  "- 验收标准：",
  "  - Given 申请金额超过 5000，When 点击提交，Then 禁用提交按钮并提示超限（来源：BR-001）",
  "  - Given 超期超过 30 天，When 发起申请，Then 禁止申请（来源：BR-002）",
  "",
].join("\n");

const AI_UED_BODY = [
  "## 来源引用",
  "- MAT-001《访谈纪要》（material）：客户希望列表导出",
  "",
  "## REQ-001 列表导出",
  "- 字段：申请金额（数值输入，必填，>0） 关联 BR-001",
  "- 交互：IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限",
  "- 验收：Given 申请金额超过 5000，When 点击提交，Then 禁用提交按钮并提示超限（来源：BR-001）",
  "- 状态覆盖：",
  "  - 正常：填写申请金额后提交成功（来源：BR-001）",
  "  - 空状态：必填项为空时提示必填（待确认）",
  "  - 加载中：提交处理中禁用提交按钮（待确认）",
  "  - 异常：超过 5000 时禁用提交并提示超限（来源：BR-001）",
  "  - 边界：申请金额恰好 5000 时允许提交（待确认）",
].join("\n");

describe("parseSpecDraftReply", () => {
  it("keeps an available AI draft with validated citations and pending items", () => {
    expect(
      parseSpecDraftReply(
        {
          available: true,
          body: "  ### REQ-001 列表导出  ",
          citations: [{ type: "material", id: "MAT-001", title: "访谈纪要", quote: "原文" }],
          pending: ["待确认：指标", "待确认：指标", "  "],
        },
        "prd",
      ),
    ).toEqual({
      available: true,
      kind: "prd",
      body: "### REQ-001 列表导出",
      citations: [{ type: "material", id: "MAT-001", title: "访谈纪要", quote: "原文" }],
      pending: ["待确认：指标"],
    });
  });

  it("reports unavailable responses with their reason", () => {
    expect(parseSpecDraftReply({ available: false, reason: "服务端未配置模型，助手不可用" }, "ued")).toEqual({
      available: false,
      reason: "服务端未配置模型，助手不可用",
    });
  });

  it("rejects malformed or empty bodies", () => {
    for (const raw of [null, "text", {}, { available: true }, { available: true, body: "   " }]) {
      const parsed = parseSpecDraftReply(raw, "prd");
      expect(parsed.available).toBe(false);
      if (!parsed.available) expect(parsed.reason.trim()).not.toBe("");
    }
  });
});

describe("AI draft bundles keep the stage doc contract", () => {
  it("wraps an AI PRD body with header, source and passes G3 precheck", () => {
    const pkg = buildPackage();
    const bundle = buildPrdDraftFromAi({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
      catalog: CATALOG,
      pkg,
      body: AI_PRD_BODY,
      citations: [{ type: "material", id: "MAT-001", title: "访谈纪要", quote: "" }],
    });
    expect(bundle.title).toBe("PRD - REQ-0241 导出需求");
    expect(bundle.content).toContain("- 文档类型：PRD");
    expect(bundle.content).toContain("- 生成方式：AI 草稿");
    expect(bundle.content).toContain("- 草稿来源：AI 模型生成");
    expect(bundle.content).toContain("Given 申请金额超过 5000");
    expect(bundle.sourceKnowledgeIds).toContain("BR-001");
    expect(bundle.content).toContain("## 来源引用");
    const precheck = g3Precheck({ content: bundle.content, catalog: CATALOG, pkg });
    expect(precheck.problems).toEqual([]);
    expect(precheck.reqCount).toBe(1);
    expect(precheck.ruleCovered).toBe(2);
  });

  it("wraps an AI UED body and passes G4 precheck", () => {
    const pkg = buildPackage();
    const prd = buildPrdDraftFromAi({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
      catalog: CATALOG,
      pkg,
      body: AI_PRD_BODY,
    });
    const ued = buildUedDraftFromAi({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
      catalog: CATALOG,
      prd: { docId: "doc-prd", title: "PRD - REQ-0241 导出需求", revision: 3, content: prd.content },
      body: AI_UED_BODY,
      citations: [{ type: "knowledge", id: "BR-001", title: "超期退货特批限额", quote: "" }],
    });
    expect(ued.content).toContain("- 文档类型：UED");
    expect(ued.content).toContain("- 草稿来源：AI 模型生成");
    expect(ued.content).toContain("- 上游 revision：PRD doc-prd@3");
    expect(ued.requirementIds).toEqual(["REQ-001"]);
    const precheck = g4Precheck({
      uedContent: ued.content,
      prdContent: prd.content,
      prdDocId: "doc-prd",
      prdRevision: 3,
    });
    expect(precheck.problems).toEqual([]);
    expect(precheck.stateSummary.pending).toBe(0);
    expect(precheck.stateSummary.missing).toBe(0);
  });

  it("marks the deterministic template fallback as 模板拼装", () => {
    const pkg = buildPackage();
    const prd = generatePrdDraftForRequirement({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
      catalog: CATALOG,
      pkg,
    });
    expect(prd.content).toContain("- 草稿来源：模板拼装");
    const ued = generateUedDraftForRequirement({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
      catalog: CATALOG,
      prd: { docId: "doc-prd", title: "PRD", revision: 3, content: prd.content },
    });
    expect(ued.content).toContain("- 草稿来源：模板拼装");
  });
});
