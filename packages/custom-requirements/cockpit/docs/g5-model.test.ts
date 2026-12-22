// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { AnalysisPackage } from "./analysis-model";
import type { DocsCatalog } from "./model";
import {
  analyzeArchitectureImpact,
  architectureImpactComment,
  buildArchitectureUpdate,
  buildHandoffManifest,
  diffArchitectureDocuments,
  diffContractDocuments,
  g5Precheck,
  generateArchitectureBaselineDraft,
  generateContractDraftForRequirement,
  parseArchitectureImpact,
  parseContractDocument,
  parseHandoffMarker,
  reviseContractFromFeedback,
} from "./g5-model";

const PRD_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-001",
  "",
  "## 正文",
  "",
  "### REQ-001 列表导出",
  "- 优先级：P1",
  "- 关联规则：BR-001",
  "- 说明：导出审批流",
  "- 字段：",
  "  - 导出范围 | 下拉选择 | 必填；选项：全部、已审批 | BR-001",
  "- 交互规则：",
  "  - IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
  "- 验收标准：",
  "  - 导出列表仅包含已审批订单",
  "",
].join("\n");

const UED_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：UED",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-001",
  "- 来源 REQ：REQ-001",
  "- 上游 revision：PRD doc-prd@2",
  "- 生成方式：AI 草稿",
  "",
  "## 正文",
  "",
  "## REQ-001 列表导出",
  "- 字段：导出范围（下拉选择，必填；选项：全部、已审批） 关联 BR-001",
  "- 交互：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
  "- 验收：导出列表仅包含已审批订单",
  "- 状态覆盖：",
  "  - 正常：导出列表仅包含已审批订单",
  "  - 空状态：必填项为空时阻止提交并提示必填：导出范围",
  "  - 加载中：提交处理中禁用提交按钮并展示加载态，防止重复提交",
  "  - 异常：触发拦截时按交互规则提示：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
  "  - 边界：按字段校验约束拦截：导出范围（必填；选项：全部、已审批）",
  "",
].join("\n");

function makeCatalog(entries: DocsCatalog["knowledge"][number]["entries"]): DocsCatalog {
  const folder = (id: string, title: string) => ({
    id,
    title,
    parentId: null,
    exists: true,
  });
  return {
    projectId: "p1",
    projectName: "项目一",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: folder("folder-root", "项目知识库"),
      projectFolder: folder("folder-project", "项目一"),
      folders: {
        materials: folder("folder-materials", "01 原始素材"),
        knowledge: folder("folder-knowledge", "02 业务知识"),
        stages: folder("folder-stages", "03 阶段文档"),
        archive: folder("folder-archive", "04 复盘归档"),
      },
      indexDoc: null,
    },
    materials: [],
    knowledge: [
      {
        key: "business_rule",
        title: "业务规则",
        prefix: "BR",
        documents: [],
        entries,
      },
    ],
    stageDocs: [],
    validationIssues: [],
  };
}

const CATALOG = makeCatalog([
  {
    id: "BR-001",
    title: "导出审批约束",
    content: "仅已审批订单可导出",
    condition: "",
    action: "",
    exception: "",
    flowSteps: "",
    flowException: "",
    constraintCategory: "",
    constraintImpact: "",
    source: "素材：M-001",
    relatedRequirements: ["REQ-0241"],
    status: "已确认",
    sourceDocIds: [],
    sourceMaterialIds: [],
    line: 1,
    issues: [],
  },
]);

const PACKAGE: AnalysisPackage = {
  requirementId: "REQ-0241",
  requirementTitle: "跨端消息已读同步",
  issueId: "issue-REQ-0241",
  trace: {
    present: true,
    source: "客户",
    materials: ["M-001"],
    knowledge: ["BR-001", "OQ-001"],
    stageDocs: [],
    feedback: "",
    directInputBy: "",
    note: "",
  },
  materials: [],
  knowledge: [
    { id: "BR-001", title: "导出审批约束", status: "已确认", found: true, categoryKey: "business_rule" },
  ],
  openQuestions: [],
  stageDocs: [],
  scope: {
    scope: ["列表导出"],
    exclusions: ["不包含审批流改造"],
    scopeRecorded: true,
    exclusionsRecorded: true,
    dispositions: {},
  },
  gaps: [],
};

function generatedContract() {
  return generateContractDraftForRequirement({
    requirementId: "REQ-0241",
    requirementTitle: "跨端消息已读同步",
    projectName: "项目一",
    catalog: CATALOG,
    prd: { docId: "doc-prd", title: "PRD - REQ-0241", revision: 2, content: PRD_CONTENT },
    ued: { docId: "doc-ued", title: "UED - REQ-0241", revision: 1, content: UED_CONTENT },
  });
}

describe("4A architecture impact analysis", () => {
  it("detects architecture change when no baseline exists and drafts a four-chapter baseline", () => {
    const analysis = analyzeArchitectureImpact({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      prdContent: PRD_CONTENT,
      uedContent: UED_CONTENT,
      baseline: null,
    });
    expect(analysis.changed).toBe(true);
    expect(analysis.dimensions.map((entry) => entry.label)).toEqual([
      "业务架构",
      "应用架构",
      "数据架构",
      "技术架构",
    ]);
    expect(analysis.dimensions.find((entry) => entry.key === "data")?.points.join("")).toContain(
      "导出范围",
    );
    expect(analysis.dimensions.find((entry) => entry.key === "technology")?.points.length).toBeGreaterThan(0);
    expect(analysis.targetChapters).toContain("业务架构");
    expect(analysis.conclusion).toContain("4A 架构");

    const bundle = generateArchitectureBaselineDraft({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      projectName: "项目一",
      catalog: CATALOG,
      prd: { docId: "doc-prd", revision: 2, content: PRD_CONTENT },
      ued: { docId: "doc-ued", revision: 1, content: UED_CONTENT },
      analysis,
    });
    expect(bundle.title).toBe("4A 架构基线 - 项目一");
    expect(bundle.content).toContain("- 文档类型：4A 架构");
    expect(bundle.content).toContain("- 上游 revision：PRD doc-prd@2；UED doc-ued@1；需求 REQ-0241");
    expect(bundle.content).toContain("## 业务架构");
    expect(bundle.content).toContain("## 应用架构");
    expect(bundle.content).toContain("## 数据架构");
    expect(bundle.content).toContain("## 技术架构");
    expect(bundle.content).toContain("<!-- 4a:req REQ-0241 dimension=business -->");
    expect(bundle.content).toContain("- 插入位置：业务架构 > 需求 REQ-0241 架构影响");
  });

  it("reports no change when the baseline already covers the requirement facts", () => {
    const quietPrd = PRD_CONTENT.replace(/IF 导出范围[^\n]*/g, "校验失败时提示");
    const quietUed = UED_CONTENT.replace(/IF 导出范围[^\n]*/g, "校验失败时提示");
    const baselineContent = [
      "## 业务架构",
      "REQ-0241 跨端消息已读同步",
      "## 应用架构",
      "列表导出 导出范围 校验失败时提示",
      "## 数据架构",
      "导出范围",
      "## 技术架构",
      "审批流",
    ].join("\n");
    const analysis = analyzeArchitectureImpact({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      prdContent: quietPrd,
      uedContent: quietUed,
      baseline: { docId: "doc-arch", title: "4A 架构基线", revision: 1, content: baselineContent },
    });
    expect(analysis.changed).toBe(false);
    expect(analysis.targetChapters).toEqual([]);
    expect(analysis.conclusion).toContain("未检测到架构变更");
  });

  it("updates affected chapters without overwriting human content and is idempotent", () => {
    const existing = [
      "- 项目：项目一",
      "- 文档类型：4A 架构",
      "- 上游 revision：无",
      "",
      "## 业务架构",
      "人工编写的现状说明。",
      "",
      "## 数据架构",
      "人工数据架构约定。",
      "",
    ].join("\n");
    const analysis = analyzeArchitectureImpact({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      prdContent: PRD_CONTENT,
      uedContent: UED_CONTENT,
      baseline: { docId: "doc-arch", title: "4A 架构基线", revision: 1, content: existing },
    });
    const upstream = "PRD doc-prd@2；UED doc-ued@1；需求 REQ-0241";
    const updated = buildArchitectureUpdate({
      existingContent: existing,
      analysis,
      upstreamRevision: upstream,
    });
    expect(updated.changed).toBe(true);
    expect(updated.content).toContain("人工编写的现状说明。");
    expect(updated.content).toContain("人工数据架构约定。");
    expect(updated.content).toContain("- 上游 revision：PRD doc-prd@2；UED doc-ued@1；需求 REQ-0241");
    expect(updated.content).toContain("### 需求 REQ-0241 架构影响（AI 草稿）");
    expect(updated.targetChapters.length).toBeGreaterThan(0);

    const again = buildArchitectureUpdate({
      existingContent: updated.content,
      analysis,
      upstreamRevision: upstream,
    });
    expect(again.changed).toBe(false);
    const diff = diffArchitectureDocuments(existing, updated.content);
    expect(diff.previousAvailable).toBe(true);
    expect(diff.summary).toContain("更新章节：");
    expect(diff.addedBlocks.length).toBeGreaterThan(0);
  });

  it("persists and parses the architecture impact marker", () => {
    const analysis = analyzeArchitectureImpact({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      prdContent: PRD_CONTENT,
      uedContent: UED_CONTENT,
      baseline: null,
    });
    const comment = architectureImpactComment({
      analysis,
      prd: { docId: "doc-prd", revision: 2 },
      ued: { docId: "doc-ued", revision: 1 },
    });
    expect(comment).toContain("<!-- analysis:impact requirement=REQ-0241 changed=yes prd=doc-prd@2 ued=doc-ued@1 -->");
    const parsed = parseArchitectureImpact(
      [{ content: comment, created_at: "2026-12-18T00:00:00Z" }],
      "REQ-0241",
    );
    expect(parsed).toMatchObject({
      requirementId: "REQ-0241",
      changed: true,
      prdDocId: "doc-prd",
      prdRevision: 2,
      uedDocId: "doc-ued",
      uedRevision: 1,
    });
  });
});

describe("contract & ADR generation and parsing", () => {
  it("generates a 契约与决策 draft covering PRD REQ, data model, ADR and UED mapping", () => {
    const bundle = generatedContract();
    expect(bundle.title).toBe("契约与决策 - REQ-0241 跨端消息已读同步");
    expect(bundle.content).toContain("- 文档类型：契约与决策");
    expect(bundle.content).toContain("- 来源 REQ：REQ-001");
    expect(bundle.content).toContain("- 上游 revision：PRD doc-prd@2；UED doc-ued@1");
    expect(bundle.content).toContain("- 生成方式：AI 草稿");
    expect(bundle.content).toContain("## REQ-001 列表导出");
    expect(bundle.content).toContain("- 覆盖 UED 字段：导出范围");
    expect(bundle.content).toContain("  - IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围");
    expect(bundle.content).toContain("  - 输入：导出范围");
    expect(bundle.content).toContain("  - 输出：导出列表仅包含已审批订单");
    expect(bundle.content).toContain("  - 错误：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围");
    expect(bundle.content).toContain("  - 边界：必填；选项：全部、已审批");
    expect(bundle.content).toContain("  - 字段：导出范围 | 下拉选择 | 必填；选项：全部、已审批 | 关联 BR-001");
    expect(bundle.content).toContain("关键决策与替代方案（ADR）");
    expect(bundle.content).toContain("决策：按规则 BR-001「导出审批约束」");
    expect(bundle.content).toContain("- 待确认项：无");

    const parsed = parseContractDocument(bundle.content);
    expect(parsed.blocks.map((block) => block.id)).toEqual(["REQ-001"]);
    expect(parsed.blocks[0]?.coveredFields).toEqual(["导出范围"]);
    expect(parsed.blocks[0]?.coveredInteractions).toEqual([
      "IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
    ]);
    expect(parsed.blocks[0]?.dataFields[0]).toMatchObject({
      name: "导出范围",
      control: "下拉选择",
      validation: "必填；选项：全部、已审批",
    });
    expect(parsed.recordedPrdDocId).toBe("doc-prd");
    expect(parsed.recordedPrdRevision).toBe(2);
    expect(parsed.recordedUedDocId).toBe("doc-ued");
    expect(parsed.recordedUedRevision).toBe(1);
  });

  it("marks unconfirmed knowledge as pending instead of treating it as a conclusion", () => {
    const pendingCatalog = makeCatalog([
      { ...CATALOG.knowledge[0]!.entries[0]!, id: "BR-002", title: "待确认规则", status: "待确认" },
    ]);
    const prd = PRD_CONTENT.replace(/BR-001/g, "BR-002");
    const ued = UED_CONTENT.replace(/BR-001/g, "BR-002");
    const bundle = generateContractDraftForRequirement({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      projectName: "项目一",
      catalog: pendingCatalog,
      prd: { docId: "doc-prd", revision: 2, content: prd },
      ued: { docId: "doc-ued", revision: 1, content: ued },
    });
    expect(bundle.content).toContain("BR-002 状态为「待确认」（待确认，不作为定论）");
    expect(bundle.content).toContain("替代方案：待确认（候选规则/方案尚未确认，不作为定论）");
  });

  it("revises from feedback preserving human edits and diffs by REQ block", () => {
    const bundle = generatedContract();
    const edited = bundle.content.replace(
      "- 待确认项：无",
      "- 补充：人工补充：导出失败时记录日志\n- 待确认项：无",
    );
    const revised = reviseContractFromFeedback(edited, "REQ-001 补充：导出上限 500 条");
    expect(revised.changed).toBe(true);
    expect(revised.targetReqId).toBe("REQ-001");
    expect(revised.content).toContain("人工补充：导出失败时记录日志");
    expect(revised.content).toContain("- 补充：REQ-001 补充：导出上限 500 条");
    const diff = diffContractDocuments(bundle.content, revised.content);
    expect(diff.previousAvailable).toBe(true);
    expect(diff.changed).toEqual(["REQ-001"]);
    expect(diff.summary).toContain("修改 REQ-001");
    expect(diffContractDocuments(null, revised.content).summary).toBe("首个版本，无上一版差异");
  });
});

describe("G5 precheck", () => {
  function validInput() {
    const contract = generatedContract();
    const impact = analyzeArchitectureImpact({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      prdContent: PRD_CONTENT,
      uedContent: UED_CONTENT,
      baseline: null,
    });
    const arch = generateArchitectureBaselineDraft({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      projectName: "项目一",
      catalog: CATALOG,
      prd: { docId: "doc-prd", revision: 2, content: PRD_CONTENT },
      ued: { docId: "doc-ued", revision: 1, content: UED_CONTENT },
      analysis: impact,
    });
    return {
      prd: { docId: "doc-prd", title: "PRD - REQ-0241", revision: 2, content: PRD_CONTENT },
      ued: { docId: "doc-ued", title: "UED - REQ-0241", revision: 1, content: UED_CONTENT },
      contract: { docId: "doc-contract", title: contract.title, revision: 1, content: contract.content },
      architecture: { docId: "doc-arch", title: arch.title, revision: 1, content: arch.content },
      registered: { prd: true, ued: true, contract: true, architecture: true },
      architectureChanged: true,
      pkg: PACKAGE,
    };
  }

  it("passes when PRD/UED/contract/4A are registered, covered and revision-consistent", () => {
    const precheck = g5Precheck(validInput());
    expect(precheck.problems).toEqual([]);
    expect(precheck.reqCoverage).toMatchObject({ total: 1, covered: 1, missing: [] });
    expect(precheck.fieldCoverage).toMatchObject({ total: 1, covered: 1 });
    expect(precheck.interactionCoverage).toMatchObject({ total: 1, covered: 1 });
    expect(precheck.dataModel.consistent).toBe(true);
    expect(precheck.architecture.required).toBe(true);
    expect(precheck.architecture.registered).toBe(true);
    expect(precheck.contract.upstream.stale).toBe(false);
  });

  it("does not require 4A when the architecture did not change", () => {
    const input = validInput();
    const precheck = g5Precheck({
      ...input,
      architecture: null,
      registered: { ...input.registered, architecture: false },
      architectureChanged: false,
    });
    expect(precheck.problems).toEqual([]);
    expect(precheck.architecture.required).toBe(false);
  });

  it("reports missing registration, coverage, data model, pending items and architecture revision", () => {
    const input = validInput();
    const brokenContract = input.contract.content
      .replace("- 覆盖 UED 字段：导出范围", "- 覆盖 UED 字段：无")
      .replace(
        "  - IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围\n- 接口/能力契约：",
        "- 接口/能力契约：",
      )
      .replace(
        "  - 字段：导出范围 | 下拉选择 | 必填；选项：全部、已审批 | 关联 BR-001",
        "  - 字段：其他字段 | 文本输入 | 必填 | 无",
      )
      .replace("- 待确认项：无", "- 待确认项：\n  - 错误提示文案待确认");
    const precheck = g5Precheck({
      ...input,
      contract: { ...input.contract, content: brokenContract },
      registered: { ...input.registered, contract: false, architecture: false },
      architecture: {
        ...input.architecture!,
        content: input.architecture!.content.replace(/^- 上游 revision：.*$/m, "- 上游 revision："),
      },
      pkg: {
        ...PACKAGE,
        knowledge: [
          ...PACKAGE.knowledge,
          { id: "BR-002", title: "未确认规则", status: "待确认", found: true, categoryKey: "business_rule" },
        ],
        openQuestions: [
          { id: "OQ-001", title: "导出频率限制？", status: "待确认", found: true, categoryKey: "business_rule" },
        ],
      },
    });
    const problems = precheck.problems.join("\n");
    expect(problems).toContain("契约确认预检：契约与决策尚未登记产物");
    expect(problems).toContain("契约确认预检：4A 架构尚未登记产物");
    expect(problems).toContain("契约确认预检：契约 REQ-001 缺少 UED 字段覆盖「导出范围」");
    expect(problems).toContain(
      "契约确认预检：契约 REQ-001 缺少 UED 交互覆盖「IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围」",
    );
    expect(problems).toContain("契约确认预检：契约 REQ-001 数据模型缺少字段「导出范围」");
    expect(problems).toContain("契约确认预检：契约 REQ-001 存在待确认项「错误提示文案待确认」");
    expect(problems).toContain("契约确认预检：待确认知识 BR-002 尚未确认或显式豁免");
    expect(problems).toContain("契约确认预检：未决问题 OQ-001 尚无处理结论或显式豁免");
    expect(precheck.dataModel.consistent).toBe(false);
    expect(precheck.pending.length).toBeGreaterThan(0);
  });

  it("flags stale upstream revisions for UED, contract and 4A", () => {
    const input = validInput();
    const precheck = g5Precheck({
      ...input,
      prd: { ...input.prd, revision: 3 },
      architecture: {
        ...input.architecture!,
        content: input.architecture!.content.replace("PRD doc-prd@2", "PRD doc-prd@1"),
      },
    });
    const problems = precheck.problems.join("\n");
    expect(problems).toContain(
      "契约确认预检：上游 PRD 已变更（UED 依据 revision 2，PRD 当前 revision 3），请重新生成或复核 UED",
    );
    expect(problems).toContain("契约确认预检：上游 PRD/UED 已变更");
    expect(problems).toContain("契约确认预检：4A 架构依据的上游 revision 已变更");
    expect(precheck.contract.upstream.stale).toBe(true);
    expect(precheck.architecture.stale).toBe(true);
  });

  it("treats dispositioned OQ / pending knowledge as explicit exemptions", () => {
    const input = validInput();
    const precheck = g5Precheck({
      ...input,
      pkg: {
        ...PACKAGE,
        knowledge: [
          ...PACKAGE.knowledge,
          { id: "BR-002", title: "未确认规则", status: "待确认", found: true, categoryKey: "business_rule" },
        ],
        openQuestions: [
          { id: "OQ-001", title: "导出频率限制？", status: "待确认", found: true, categoryKey: "business_rule" },
        ],
        scope: {
          ...PACKAGE.scope,
          dispositions: {
            "BR-002": { id: "BR-002", decision: "延后", owner: "张三", note: "下期处理" },
            "OQ-001": { id: "OQ-001", decision: "转需求", owner: "李四", note: "" },
          },
        },
      },
    });
    expect(precheck.problems).toEqual([]);
    expect(precheck.risks.join("\n")).toContain("BR-002");
    expect(precheck.risks.join("\n")).toContain("OQ-001");
  });
});

describe("G5 handoff manifest", () => {
  it("renders REQ→AC, UED states, doc links with revisions and exclusions into a marked comment", () => {
    const contract = generatedContract();
    const impact = analyzeArchitectureImpact({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      prdContent: PRD_CONTENT,
      uedContent: UED_CONTENT,
      baseline: null,
    });
    const arch = generateArchitectureBaselineDraft({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      projectName: "项目一",
      catalog: CATALOG,
      prd: { docId: "doc-prd", revision: 2, content: PRD_CONTENT },
      ued: { docId: "doc-ued", revision: 1, content: UED_CONTENT },
      analysis: impact,
    });
    const manifest = buildHandoffManifest({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      prd: { docId: "doc-prd", title: "PRD - REQ-0241", revision: 2, content: PRD_CONTENT },
      ued: { docId: "doc-ued", title: "UED - REQ-0241", revision: 1, content: UED_CONTENT },
      contract: { docId: "doc-contract", title: contract.title, revision: 1, content: contract.content },
      architecture: { docId: "doc-arch", title: arch.title, revision: 1, content: arch.content },
      architectureChanged: true,
      impact,
      pkg: PACKAGE,
      recordedDocuments: [
        { kind: "PRD", docId: "doc-prd", title: "PRD - REQ-0241", revision: 2 },
        { kind: "UED", docId: "doc-ued", title: "UED - REQ-0241", revision: 1 },
        { kind: "契约", docId: "doc-contract", title: contract.title, revision: 1 },
        { kind: "4A 架构", docId: "doc-arch", title: arch.title, revision: 1 },
      ],
    });
    expect(manifest.marker).toBe(
      "<!-- analysis:handoff requirement=REQ-0241 prd=doc-prd@2 ued=doc-ued@1 contract=doc-contract@1 arch=doc-arch@1 -->",
    );
    expect(manifest.comment).toContain(manifest.marker);
    expect(manifest.comment).toContain("REQ → AC 矩阵");
    expect(manifest.comment).toContain("REQ-001「列表导出」：导出列表仅包含已审批订单");
    expect(manifest.comment).toContain("UED 状态覆盖");
    expect(manifest.comment).toContain("正常=已覆盖");
    expect(manifest.comment).toContain("[PRD - REQ-0241](mention://doc/doc-prd)（doc-prd@2）");
    expect(manifest.comment).toContain("[UED - REQ-0241](mention://doc/doc-ued)（doc-ued@1）");
    expect(manifest.comment).toContain(`[${contract.title}](mention://doc/doc-contract)（doc-contract@1）`);
    expect(manifest.comment).toContain(`[${arch.title}](mention://doc/doc-arch)（doc-arch@1）`);
    expect(manifest.comment).toContain("架构变更（");
    expect(manifest.comment).toContain("排除项：不包含审批流改造");

    const parsed = parseHandoffMarker(
      [{ content: manifest.comment, created_at: "2026-12-18T01:00:00Z" }],
      "REQ-0241",
    );
    expect(parsed).toMatchObject({
      requirementId: "REQ-0241",
      prd: "doc-prd@2",
      ued: "doc-ued@1",
      contract: "doc-contract@1",
      architecture: "doc-arch@1",
    });
  });

  it("records no architecture reference when the architecture is unchanged", () => {
    const contract = generatedContract();
    const manifest = buildHandoffManifest({
      requirementId: "REQ-0241",
      requirementTitle: "跨端消息已读同步",
      prd: { docId: "doc-prd", title: "PRD - REQ-0241", revision: 2, content: PRD_CONTENT },
      ued: { docId: "doc-ued", title: "UED - REQ-0241", revision: 1, content: UED_CONTENT },
      contract: { docId: "doc-contract", title: contract.title, revision: 1, content: contract.content },
      architecture: null,
      architectureChanged: false,
      impact: null,
      pkg: PACKAGE,
    });
    expect(manifest.marker).toContain("arch=none");
    expect(manifest.comment).toContain("4A 架构：无架构变更");
    expect(manifest.comment).toContain("结论：无架构变更");
  });
});
