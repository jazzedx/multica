// @vitest-environment node

import { describe, expect, it } from "vitest";
import { prdApprovalProblems } from "../../lifecycle";
import {
  analysisDecisionComment,
  buildAnalysisPackage,
} from "./analysis-model";
import { parseDocsCatalog } from "./model";
import {
  diffPrdDocuments,
  g3Precheck,
  generatePrdDraftForRequirement,
  repairPrdContent,
  revisePrdFromFeedback,
  stageDocHeaderField,
} from "./prd-model";
import { parsePrdSpec } from "./studio-model";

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
        {
          id: "BR-003",
          title: "退款审核人规则",
          content: "退款由店长复核",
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
          related_requirements: ["REQ-0241"],
          status: "待确认",
        },
      ],
    },
  ],
  stage_docs: [
    {
      doc_id: "doc-ued",
      doc_title: "UED - REQ-0241 导出需求",
      revision: 3,
      category: "UED",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "v1",
      source_knowledge_ids: ["BR-001"],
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
  "- 知识条目：BR-001、BR-002、BR-003、OQ-001",
  "- 阶段文档：[UED - REQ-0241 导出需求](mention://doc/doc-ued)",
  "",
  "## 范围",
  "",
  "- 列表导出",
  "- 超期特批申请",
  "",
  "## 排除项",
  "",
  "- 导入",
].join("\n");

function buildPackage(comments: { content: string; created_at: string }[] = []) {
  return buildAnalysisPackage({
    requirementId: "REQ-0241",
    requirementTitle: "导出需求",
    issueId: "issue-1",
    description: DESCRIPTION,
    catalog: CATALOG,
    comments,
  });
}

describe("PRD deterministic generation", () => {
  it("generates a parseable PRD draft covering scope, confirmed rules and metadata header", () => {
    const pkg = buildPackage();
    const bundle = generatePrdDraftForRequirement({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
      catalog: CATALOG,
      pkg,
    });
    expect(bundle.title).toBe("PRD - REQ-0241 导出需求");
    expect(bundle.content).toContain("- 项目：项目一");
    expect(bundle.content).toContain("- 关联需求：REQ-0241");
    expect(bundle.content).toContain("- 文档类型：PRD");
    expect(bundle.content).toContain("- 生成方式：AI 草稿");
    expect(bundle.content).toContain("- 来源知识条目：");
    expect(bundle.content).toContain("BR-001");
    expect(bundle.content).toContain("BR-002");
    expect(bundle.content).toContain("- 上游 revision：doc-ued@3");
    expect(stageDocHeaderField(bundle.content, "生成方式")).toBe("AI 草稿");
    expect(stageDocHeaderField(bundle.content, "上游 revision")).toBe("doc-ued@3");

    const spec = parsePrdSpec(bundle.content);
    expect(spec.requirements.length).toBeGreaterThanOrEqual(2);
    expect(prdApprovalProblems(bundle.content)).toEqual([]);

    const precheck = g3Precheck({ content: bundle.content, catalog: CATALOG, pkg });
    expect(precheck.problems).toEqual([]);
    expect(precheck.reqCount).toBe(spec.requirements.length);
    expect(precheck.acceptanceCovered).toBe(precheck.reqCount);
    expect(precheck.ruleTotal).toBe(2);
    expect(precheck.ruleCovered).toBe(2);
    expect(precheck.rulePercent).toBe(100);
    expect(precheck.risks.some((risk) => risk.includes("BR-003"))).toBe(true);
    expect(precheck.risks.some((risk) => risk.includes("OQ-001"))).toBe(true);
  });

  it("writes parent L0 and split item backlinks for an L1 PRD without widening related requirements", () => {
    const pkg = buildPackage();
    const bundle = generatePrdDraftForRequirement({
      requirementId: "REQ-0242",
      requirementTitle: "子需求",
      projectName: "项目一",
      catalog: CATALOG,
      pkg: {
        ...pkg,
        requirementId: "REQ-0242",
        requirementTitle: "子需求",
      },
      parentRequirement: "REQ-0241",
    });
    expect(bundle.title).toBe("PRD - REQ-0242 子需求");
    expect(bundle.content).toContain("- 关联需求：REQ-0242");
    expect(bundle.content).toContain("- 父需求：REQ-0241");
    expect(bundle.content).toContain("- 拆分项：REQ-0242");
    expect(bundle.content).not.toContain("- 关联需求：REQ-0241");
    expect(bundle.requirementId).toBe("REQ-0242");
  });

  it("omits backlinks for an L0 PRD", () => {
    const bundle = generatePrdDraftForRequirement({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
      catalog: CATALOG,
      pkg: buildPackage(),
    });
    expect(bundle.content).not.toContain("- 父需求：");
    expect(bundle.content).not.toContain("- 拆分项：");
  });
});

describe("G3 precheck", () => {
  it("fails on missing acceptance, uncovered confirmed rules and unknown references", () => {
    const content = [
      "- 项目：项目一",
      "- 相关需求：REQ-0241",
      "- 文档类型：PRD",
      "",
      "## 正文",
      "",
      "### REQ-001 列表导出",
      "- 优先级：P0",
      "- 关联规则：XX-999",
      "- 业务规则：导出仅限已审批订单",
      "",
    ].join("\n");
    const precheck = g3Precheck({ content, catalog: CATALOG, pkg: buildPackage() });
    expect(precheck.reqCount).toBe(1);
    expect(precheck.acceptanceCovered).toBe(0);
    expect(precheck.ruleTotal).toBe(2);
    expect(precheck.ruleCovered).toBe(0);
    expect(precheck.rulePercent).toBe(0);
    expect(precheck.uncoveredRules.map((rule) => rule.id)).toEqual(["BR-001", "BR-002"]);
    expect(precheck.unknownRefs).toEqual([{ reqId: "REQ-001", ref: "XX-999" }]);
    expect(precheck.problems).toContain("REQ-001 缺少可验证验收标准");
    expect(precheck.problems).toContain("PRD 确认预检：REQ-001 引用了不存在的资产 XX-999");
    expect(precheck.problems).toContain("PRD 确认预检：已确认规则 BR-001 未被 PRD 覆盖");
    expect(precheck.problems).toContain("PRD 确认预检：已确认规则 BR-002 未被 PRD 覆盖");
  });

  it("drops pending knowledge/OQ from risks once a disposition is recorded", () => {
    const decision = analysisDecisionComment({
      requirementId: "REQ-0241",
      scope: ["列表导出"],
      exclusions: [],
      exclusionsExplicit: true,
      dispositions: [
        { id: "BR-003", decision: "豁免", owner: "张三", note: "" },
        { id: "OQ-001", decision: "关闭", owner: "李四", note: "" },
      ],
    });
    const pkg = buildPackage([{ content: decision, created_at: "2026-12-17T00:00:00Z" }]);
    const bundle = generatePrdDraftForRequirement({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
      catalog: CATALOG,
      pkg,
    });
    const precheck = g3Precheck({ content: bundle.content, catalog: CATALOG, pkg });
    expect(precheck.problems).toEqual([]);
    expect(precheck.risks).toEqual([]);
  });
});

describe("PRD diff and revisions", () => {
  const BASE = [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：PRD",
    "- 生成方式：AI 草稿",
    "",
    "## 正文",
    "",
    "### REQ-001 列表导出",
    "- 优先级：P1",
    "- 关联规则：BR-001",
    "- 验收标准：",
    "  - 导出列表仅包含已审批订单",
    "",
  ].join("\n");

  it("summarizes added, changed and removed REQ blocks vs the previous revision", () => {
    expect(diffPrdDocuments(null, BASE)).toEqual({
      previousAvailable: false,
      added: [],
      removed: [],
      changed: [],
      summary: "首个版本，无上一版差异",
    });

    const next = [
      BASE.trimEnd(),
      "",
      "### REQ-002 超期特批申请",
      "- 优先级：P1",
      "- 关联规则：BR-002",
      "- 验收标准：",
      "  - 超期超过 30 天时禁止提交",
      "",
    ].join("\n");
    const addedDiff = diffPrdDocuments(BASE, next);
    expect(addedDiff.added).toEqual(["REQ-002"]);
    expect(addedDiff.changed).toEqual([]);
    expect(addedDiff.summary).toBe("新增 REQ-002");

    const changed = next.replace("- 优先级：P1\n- 关联规则：BR-002", "- 优先级：P0\n- 关联规则：BR-002");
    expect(diffPrdDocuments(next, changed).summary).toBe("修改 REQ-002");
  });

  it("revises from feedback without touching existing human-edited blocks", () => {
    const human = `${BASE.trimEnd()}\n- 说明：人工补充要求\n`;
    const revised = revisePrdFromFeedback(human, "补充 BR-002 的超期禁用规则");
    expect(revised.changed).toBe(true);
    expect(revised.requirement?.id).toBe("REQ-002");
    expect(revised.requirement?.ruleRefs).toEqual(["BR-002"]);
    expect(revised.content).toContain("- 说明：人工补充要求");
    expect(revised.content).toContain("### REQ-002 修订：补充 BR-002 的超期禁用规则");
    expect(prdApprovalProblems(revised.content)).toEqual([]);

    const diff = diffPrdDocuments(human, revised.content);
    expect(diff.added).toEqual(["REQ-002"]);
  });

  it("auto-repairs missing acceptance and uncovered confirmed rules but leaves unknown references", () => {
    const broken = [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：PRD",
      "",
      "## 正文",
      "",
      "### REQ-001 列表导出",
      "- 优先级：P1",
      "- 关联规则：XX-999",
      "- 业务规则：导出仅限已审批订单",
      "",
    ].join("\n");
    const repaired = repairPrdContent({ content: broken, catalog: CATALOG, pkg: buildPackage() });
    expect(repaired.changed).toBe(true);
    expect(repaired.content).toContain("- 关联规则：XX-999、BR-001、BR-002");
    expect(repaired.content).toContain("- 验收标准：");
    expect(repaired.remainingProblems).toEqual(["PRD 确认预检：REQ-001 引用了不存在的资产 XX-999"]);
    expect(prdApprovalProblems(repaired.content)).toEqual([]);

    const clean = repairPrdContent({
      content: generatePrdDraftForRequirement({
        requirementId: "REQ-0241",
        requirementTitle: "导出需求",
        projectName: "项目一",
        catalog: CATALOG,
        pkg: buildPackage(),
      }).content,
      catalog: CATALOG,
      pkg: buildPackage(),
    });
    expect(clean.changed).toBe(false);
    expect(clean.remainingProblems).toEqual([]);
  });
});
