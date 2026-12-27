// @vitest-environment node

import { describe, expect, it } from "vitest";
import { formatG3RiskNote } from "./spec-workspace-model";
import {
  artifactKindForCategory,
  buildG3SoftRisks,
  buildInlineDiff,
  buildInlineDocumentView,
  buildInlineSources,
  deriveArtifactStatus,
  gateForArtifactKind,
  inlineGateBarState,
  inlineSourceSummary,
  parseGateComments,
  parseGateDecisions,
  parseGateDocuments,
  parseG3RiskNote,
  selectInlineArtifacts,
} from "./inline-artifact-model";
import type { DocsCatalog } from "./model";

function catalog(): DocsCatalog {
  return {
    projectId: "p1",
    projectName: "项目一",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: "root", title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: "proj", title: "项目一", parentId: "root", exists: true },
      folders: {
        materials: { id: "m", title: "01 原始素材", parentId: "proj", exists: true },
        knowledge: { id: "k", title: "02 业务知识", parentId: "proj", exists: true },
        stages: { id: "s", title: "03 阶段文档", parentId: "proj", exists: true },
        archive: { id: "a", title: "04 复盘归档", parentId: "proj", exists: true },
      },
      indexDoc: null,
    },
    materials: [
      {
        docId: "doc-mat",
        docTitle: "M-001 访谈纪要",
        materialId: "M-001",
        name: "访谈纪要",
        status: "已处理",
        source: "客户访谈",
      },
    ],
    knowledge: [
      {
        key: "biz",
        title: "业务流程",
        prefix: "BIZ",
        documents: [],
        entries: [
          {
            id: "BIZ-001",
            title: "门店补货流程",
            content: "店长提交补货单",
            condition: "",
            action: "",
            exception: "",
            flowSteps: "提交 → 审核",
            flowException: "",
            constraintCategory: "",
            constraintImpact: "",
            source: "素材：M-001",
            relatedRequirements: ["REQ-0241"],
            status: "待确认",
            sourceDocIds: [],
            sourceMaterialIds: ["M-001"],
            line: 1,
            issues: [],
          },
        ],
      },
      {
        key: "oq",
        title: "待确认问题",
        prefix: "OQ",
        documents: [],
        entries: [
          {
            id: "OQ-001",
            title: "支付方式？",
            content: "待业务确认",
            condition: "",
            action: "",
            exception: "",
            flowSteps: "",
            flowException: "",
            constraintCategory: "",
            constraintImpact: "",
            source: "需求：REQ-0241",
            relatedRequirements: ["REQ-0241"],
            status: "待确认",
            sourceDocIds: [],
            sourceMaterialIds: [],
            line: 1,
            issues: [],
          },
        ],
      },
    ],
    stageDocs: [
      {
        docId: "doc-prd",
        docTitle: "REQ-0241 PRD",
        revision: 2,
        category: "PRD",
        project: "项目一",
        relatedRequirements: ["REQ-0241"],
        versionNote: "v2",
        sourceKnowledgeIds: ["BIZ-001"],
        issues: [],
      },
      {
        docId: "doc-ued",
        docTitle: "REQ-0241 UED",
        revision: 1,
        category: "UED",
        project: "项目一",
        relatedRequirements: ["REQ-0241"],
        versionNote: "v1",
        sourceKnowledgeIds: [],
        issues: [],
      },
      {
        docId: "doc-contract",
        docTitle: "REQ-0241 契约与决策",
        revision: 3,
        category: "契约与决策",
        project: "项目一",
        relatedRequirements: ["REQ-0241"],
        versionNote: "v3",
        sourceKnowledgeIds: [],
        issues: [],
      },
    ],
    validationIssues: [],
  };
}

const PRD_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：v2",
  "- 来源知识条目：BIZ-001",
  "",
  "## 正文",
  "",
  "### REQ-001 超期退货特批申请",
  "- 优先级：P0",
  "- 业务规则：超期 VIP 客户金额 ≤ 5000 可特批",
  "- 验收标准：输入 6000 元时按钮置灰并提示",
  "- GWT-01：Given 客户超期 When 输入 6000 Then 按钮置灰",
  "",
].join("\n");

const UED_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：UED",
  "",
  "## 正文",
  "",
  "## 超期退货特批申请",
  "- 字段：申请金额",
  "- 交互规则：金额超限禁用提交",
  "",
].join("\n");

const CONTRACT_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：契约与决策",
  "",
  "## 正文",
  "",
  "### 接口",
  "- POST /api/requirements/refund 创建退款申请",
  "- GET /api/requirements/REQ-0241 查询需求",
  "",
].join("\n");

describe("inline artifact model", () => {
  it("classifies artifact kinds and maps each artifact to its gate", () => {
    expect(artifactKindForCategory("PRD")).toBe("prd");
    expect(artifactKindForCategory("UED")).toBe("ued");
    expect(artifactKindForCategory("契约与决策")).toBe("contract");
    expect(artifactKindForCategory("交付与培训")).toBe("stage-doc");
    expect(gateForArtifactKind("prd")).toBe("gate_3");
    expect(gateForArtifactKind("ued")).toBe("gate_4");
    expect(gateForArtifactKind("contract")).toBe("gate_5");
    expect(gateForArtifactKind("stage-doc")).toBeNull();
    expect(gateForArtifactKind("knowledge")).toBeNull();
  });

  it("selects real requirement artifacts and linked knowledge, with keyword fallback", () => {
    const selected = selectInlineArtifacts({
      catalog: catalog(),
      requirementId: "REQ-0241",
      message: "整理 PRD",
      intent: "requirement",
    });
    expect(selected.map((ref) => ref.kind)).toEqual([
      "prd",
      "ued",
      "contract",
      "knowledge",
      "knowledge",
    ]);
    expect(selected.map((ref) => ref.title)).toContain("REQ-0241 PRD");
    expect(selected.map((ref) => ref.key)).toContain("entry:BIZ-001");

    const keyword = selectInlineArtifacts({
      catalog: catalog(),
      requirementId: null,
      message: "生成接口契约",
      intent: "requirement",
    });
    expect(keyword[0]?.kind).toBe("contract");

    const empty = selectInlineArtifacts({
      catalog: null,
      requirementId: "REQ-0241",
      message: "PRD",
      intent: "requirement",
    });
    expect(empty).toEqual([]);
  });

  it("derives honest artifact status from version notes, knowledge status and gates", () => {
    const prd = selectInlineArtifacts({
      catalog: catalog(),
      requirementId: "REQ-0241",
      message: "",
      intent: "requirement",
    })[0]!;
    expect(deriveArtifactStatus({ ...prd, versionNote: "" }, [])).toBe("草稿");
    expect(deriveArtifactStatus({ ...prd, versionNote: "待评审" }, [])).toBe("待确认");
    expect(deriveArtifactStatus({ ...prd, versionNote: "已定稿" }, [])).toBe("已定稿");
    expect(deriveArtifactStatus({ ...prd, versionNote: "" }, ["gate_3"])).toBe("已定稿");
    const entry = catalog().knowledge[0]!.entries[0]!;
    expect(deriveArtifactStatus({ kind: "knowledge", versionNote: "待确认", entry }, [])).toBe(
      "待确认",
    );
    expect(
      deriveArtifactStatus({ kind: "knowledge", versionNote: "已确认", entry: { ...entry, status: "已确认" } }, []),
    ).toBe("已定稿");
  });

  it("extracts PRD rules and GWT, UED wireframe, contract API snippet and knowledge text", () => {
    const prd = buildInlineDocumentView("prd", PRD_CONTENT);
    expect(prd.rules[0]?.id).toBe("REQ-001");
    expect(prd.rules[0]?.rules).toContain("超期 VIP 客户金额 ≤ 5000 可特批");
    expect(prd.gwt[0]).toMatchObject({
      id: "GWT-01",
      given: "客户超期",
      when: "输入 6000",
      then: "按钮置灰",
    });
    expect(prd.summary).toContain("超期 VIP 客户");

    const ued = buildInlineDocumentView("ued", UED_CONTENT);
    expect(ued.wireframe[0]?.heading).toBe("超期退货特批申请");
    expect(ued.wireframe[0]?.items).toContain("字段：申请金额");

    const contract = buildInlineDocumentView("contract", CONTRACT_CONTENT);
    expect(contract.contractSnippet).toContain("POST /api/requirements/refund 创建退款申请");
  });

  it("resolves sources to real knowledge entries and materials and summarizes them", () => {
    const prd = selectInlineArtifacts({
      catalog: catalog(),
      requirementId: "REQ-0241",
      message: "",
      intent: "requirement",
    })[0]!;
    const sources = buildInlineSources({
      ref: prd,
      catalog: catalog(),
      content: PRD_CONTENT,
    });
    expect(sources.map((source) => source.id)).toEqual(["BIZ-001", "M-001"]);
    expect(sources[0]).toMatchObject({
      kind: "knowledge",
      title: "门店补货流程",
      status: "待确认",
      resolvable: true,
    });
    expect(sources[1]).toMatchObject({ kind: "material", title: "访谈纪要", resolvable: true });
    expect(inlineSourceSummary(prd, sources)).toBe("来源 2 项：BIZ-001、M-001");
    expect(inlineSourceSummary({ entry: undefined }, [])).toBe("来源：未标注");
  });

  it("computes a real line diff and aggregates G3 soft risks", () => {
    const diff = buildInlineDiff("第一行\n旧规则\n", "第一行\n新规则\n");
    expect(diff.summary).toBe("1 行新增、1 行删除");
    expect(diff.lines).toContainEqual({ type: "removed", text: "旧规则" });
    expect(diff.lines).toContainEqual({ type: "added", text: "新规则" });
    expect(diff.lines).toContainEqual({ type: "same", text: "第一行" });
    expect(buildInlineDiff("同样的内容", "同样的内容").summary).toBe("无内容差异");

    const risks = buildG3SoftRisks({ catalog: catalog(), requirementId: "REQ-0241" });
    expect(risks).toHaveLength(2);
    expect(risks.join("\n")).toContain("BIZ-001");
    expect(risks.join("\n")).toContain("OQ-001");
  });

  it("parses real gate approvals, signed records and G3 risk notes from timeline comments", () => {
    const risks = ["待确认知识 BIZ-001 尚未确认", "未决问题 OQ-001 尚未有处理结论"];
    const note = formatG3RiskNote(risks);
    expect(parseG3RiskNote(note)).toEqual(risks);
    const parsed = parseGateComments([
      { content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-18T01:00:00Z" },
      {
        content: `/note\n<!-- pipeline:gate gate=gate_3 -->\n\n人工门禁已通过。\n\n${note}`,
        created_at: "2026-12-18T02:00:00Z",
        actor_name: "张三",
      },
    ]);
    expect(parsed.approvedGates).toEqual(["gate_2", "gate_3"]);
    expect(parsed.records.gate_2).toMatchObject({
      signer: "当前成员",
      result: "已通过",
      approvedAt: "2026-12-18T01:00:00Z",
    });
    expect(parsed.records.gate_3).toMatchObject({ signer: "张三", result: "记录 2 项风险并通过" });
    expect(parsed.g3Risks).toEqual(risks);
    expect(inlineGateBarState({ approvedGates: ["gate_2"], gateId: "gate_3" })).toBe("pending");
    expect(inlineGateBarState({ approvedGates: ["gate_2"], gateId: "gate_4" })).toBe("locked");
    expect(inlineGateBarState({ approvedGates: ["gate_2"], gateId: "gate_2" })).toBe("passed");
  });

  it("binds parsed gate records to the document revisions they cite", () => {
    const content = [
      "/note",
      "<!-- pipeline:gate gate=gate_3 -->",
      "",
      "人工门禁「PRD 确认」已通过。",
      "",
      "依据文档：",
      "- PRD：《REQ-0241 PRD》（doc-prd）revision=2",
      "- UED：《REQ-0241 UED》（doc-ued）revision=1",
    ].join("\n");
    expect(parseGateDocuments(content)).toEqual([
      { kind: "PRD", docId: "doc-prd", title: "REQ-0241 PRD", revision: 2 },
      { kind: "UED", docId: "doc-ued", title: "REQ-0241 UED", revision: 1 },
    ]);
    const parsed = parseGateComments([
      { content, created_at: "2026-12-18T02:00:00Z", actor_name: "李四" },
    ]);
    expect(parsed.records.gate_3).toMatchObject({
      signer: "李四",
      result: "人工门禁「PRD 确认」已通过。",
      documents: [
        { kind: "PRD", docId: "doc-prd", title: "REQ-0241 PRD", revision: 2 },
        { kind: "UED", docId: "doc-ued", title: "REQ-0241 UED", revision: 1 },
      ],
    });
    expect(parsed.records.gate_3?.result).not.toContain("依据文档");
  });

  it("reads recorded gate choices and keeps legacy records without decisions", () => {
    const content = [
      "/note",
      "<!-- pipeline:gate gate=gate_3 -->",
      "",
      "人工门禁「PRD 确认」已通过。",
      "",
      "已确认项：",
      "- 范围是否包含移动端窄屏？ → 包含移动端",
      "- 未决问题 OQ-001「支付方式？」如何处理？ -> 关闭",
      "",
      "依据文档：",
      "- PRD：《REQ-0241 PRD》（doc-prd）revision=2",
    ].join("\n");
    const decisions = [
      { question: "范围是否包含移动端窄屏？", label: "包含移动端" },
      { question: "未决问题 OQ-001「支付方式？」如何处理？", label: "关闭" },
    ];
    expect(parseGateDecisions(content)).toEqual(decisions);
    const parsed = parseGateComments([
      { content, created_at: "2026-12-18T02:00:00Z", actor_name: "张三" },
    ]);
    expect(parsed.records.gate_3?.decisions).toEqual(decisions);
    expect(parsed.records.gate_3?.result).toBe("人工门禁「PRD 确认」已通过。");

    const legacy = parseGateComments([
      { content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-18T01:00:00Z" },
    ]);
    expect(legacy.records.gate_2?.decisions).toBeUndefined();
    expect(legacy.records.gate_2?.result).toBe("已通过");
  });
});
