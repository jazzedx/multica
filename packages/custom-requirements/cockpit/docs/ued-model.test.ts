// @vitest-environment node

import { describe, expect, it } from "vitest";
import { uedSlotsFromContent } from "./model";
import {
  diffUedDocuments,
  g4Precheck,
  generateUedDraftForRequirement,
  parseUedDocument,
  reviseUedFromFeedback,
  UED_STATE_DEFINITIONS,
} from "./ued-model";

const PRD_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-004、BP-001",
  "",
  "## 正文",
  "",
  "### REQ-001 超期退货特批申请",
  "- 优先级：P0",
  "- 关联规则：BR-004",
  "- 说明：超期 VIP 客户可申请特批",
  "- 字段：",
  "  - 申请金额 | 数值输入 | 必填，>0 | BR-004",
  "- 交互规则：",
  "  - IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限",
  "- 验收标准：",
  "  - 输入 6000 元时按钮置灰并提示超期金额超限",
  "",
  "### REQ-002 补充审批原因",
  "- 优先级：P1",
  "- 关联规则：BP-001",
  "- 字段：",
  "  - 审批原因 | 多行文本 | 必填 | BP-001",
  "- 验收标准：",
  "  - 未填写审批原因时阻止提交并提示必填",
  "",
].join("\n");

function generated() {
  return generateUedDraftForRequirement({
    requirementId: "REQ-0241",
    requirementTitle: "超期退货特批",
    projectName: "项目一",
    prd: { docId: "doc-prd", title: "PRD - REQ-0241 超期退货特批", revision: 3, content: PRD_CONTENT },
  });
}

describe("UED deterministic generation", () => {
  it("generates a parseable UED draft with per-REQ fields, interactions, states and upstream metadata", () => {
    const bundle = generated();
    expect(bundle.title).toBe("UED - REQ-0241 超期退货特批");
    expect(bundle.content).toContain("- 项目：项目一");
    expect(bundle.content).toContain("- 关联需求：REQ-0241");
    expect(bundle.content).toContain("- 文档类型：UED");
    expect(bundle.content).toContain("- 来源 REQ：REQ-001、REQ-002");
    expect(bundle.content).toContain("- 来源知识条目：");
    expect(bundle.content).toContain("BR-004");
    expect(bundle.content).toContain("BP-001");
    expect(bundle.content).toContain("- 上游 revision：PRD doc-prd@3");
    expect(bundle.content).toContain("- 生成方式：AI 草稿");

    expect(bundle.content).toContain("## REQ-001 超期退货特批申请");
    expect(bundle.content).toContain("- 字段：申请金额（数值输入，必填，>0） 关联 BR-004");
    expect(bundle.content).toContain(
      "- 交互：IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限",
    );
    expect(bundle.content).toContain("## REQ-002 补充审批原因");
    for (const definition of UED_STATE_DEFINITIONS) {
      expect(bundle.content).toContain(`- ${definition.label}：`);
    }
    expect(bundle.content).toContain("不适用：PRD 未定义交互拦截规则");

    const parsed = parseUedDocument(bundle.content);
    expect(parsed.blocks.map((block) => block.id)).toEqual(["REQ-001", "REQ-002"]);
    expect(parsed.upstreamDocId).toBe("doc-prd");
    expect(parsed.upstreamRevision).toBe(3);
    const slots = uedSlotsFromContent(bundle.content);
    expect(slots.map((slot) => slot.heading)).toEqual([
      "REQ-001 超期退货特批申请",
      "REQ-002 补充审批原因",
    ]);
  });

  it("writes parent L0 and split item backlinks for an L1 UED", () => {
    const bundle = generateUedDraftForRequirement({
      requirementId: "REQ-0242",
      requirementTitle: "子需求",
      projectName: "项目一",
      parentRequirement: "REQ-0241",
      prd: {
        docId: "doc-prd",
        title: "PRD - REQ-0242 子需求",
        revision: 3,
        content: PRD_CONTENT,
      },
    });
    expect(bundle.content).toContain("- 关联需求：REQ-0242");
    expect(bundle.content).toContain("- 父需求：REQ-0241");
    expect(bundle.content).toContain("- 拆分项：REQ-0242");
    expect(bundle.content).not.toContain("- 关联需求：REQ-0241");
  });

  it("passes G4 precheck when REQ/fields/interactions/states and upstream revision match", () => {
    const bundle = generated();
    const precheck = g4Precheck({
      uedContent: bundle.content,
      prdContent: PRD_CONTENT,
      prdDocId: "doc-prd",
      prdRevision: 3,
    });
    expect(precheck.problems).toEqual([]);
    expect(precheck.coveredReqCount).toBe(2);
    expect(precheck.prdReqCount).toBe(2);
    expect(precheck.stateSummary.pending).toBe(0);
    expect(precheck.stateSummary.missing).toBe(0);
    expect(precheck.stateSummary.covered + precheck.stateSummary.na).toBe(
      precheck.stateSummary.total,
    );
    expect(precheck.naStates.length).toBeGreaterThan(0);
    expect(precheck.upstream.stale).toBe(false);
  });
});

describe("G4 precheck", () => {
  it("reports missing REQ, missing field/interaction, missing states and pending/na problems", () => {
    const bundle = generated();
    const broken = bundle.content
      .replace("## REQ-002 补充审批原因", "## REQ-009 其他")
      .replace("- 字段：申请金额（数值输入，必填，>0） 关联 BR-004", "- 字段：其他字段（文本输入，无额外校验）")
      .replace("- 交互：IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限", "- 交互：无")
      .replace("  - 加载中：提交处理中禁用提交按钮并展示加载态，防止重复提交", "  - 加载中：待补充")
      .replace("  - 异常：触发拦截时按交互规则提示：IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限", "  - 异常：不适用")
      .replace(/^ {2}- 边界：.*$/m, "");
    const precheck = g4Precheck({
      uedContent: broken,
      prdContent: PRD_CONTENT,
      prdDocId: "doc-prd",
      prdRevision: 3,
    });
    const problems = precheck.problems.join("\n");
    expect(problems).toContain("设计确认预检：UED 缺少 REQ-002 区块");
    expect(problems).toContain("设计确认预检：UED 包含 PRD 未定义的 REQ-009 区块");
    expect(problems).toContain("设计确认预检：REQ-001 缺少字段规格「申请金额」");
    expect(problems).toContain(
      "设计确认预检：REQ-001 缺少交互规则「IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限」",
    );
    expect(problems).toContain("设计确认预检：REQ-001 状态「加载中」待补充");
    expect(problems).toContain("设计确认预检：REQ-001 状态「异常」标注不适用但缺少理由");
    expect(problems).toContain("设计确认预检：REQ-001 缺少状态「边界」");
    expect(precheck.pendingStates).toContainEqual({
      reqId: "REQ-001",
      state: "加载中",
      raw: "待补充",
    });
    expect(precheck.missingReqIds).toContain("REQ-002");
    expect(precheck.extraReqIds).toContain("REQ-009");
  });

  it("flags stale upstream PRD revision and missing metadata", () => {
    const bundle = generated();
    const stale = g4Precheck({
      uedContent: bundle.content,
      prdContent: PRD_CONTENT,
      prdDocId: "doc-prd",
      prdRevision: 4,
    });
    expect(stale.upstream.stale).toBe(true);
    expect(stale.upstream.recordedRevision).toBe(3);
    expect(stale.upstream.currentRevision).toBe(4);
    expect(stale.problems).toContain(
      "设计确认预检：上游 PRD 已变更（UED 依据 revision 3，PRD 当前 revision 4），请重新生成或对比差异",
    );

    const withoutHeader = g4Precheck({
      uedContent: bundle.content.replace(/^- 上游 revision：.*$\n?/m, ""),
      prdContent: PRD_CONTENT,
      prdDocId: "doc-prd",
      prdRevision: 3,
    });
    expect(withoutHeader.upstream.stale).toBe(false);
    expect(withoutHeader.problems).toContain("设计确认预检：UED 缺少上游 PRD revision 记录");
  });
});

describe("UED revision and diff", () => {
  it("revises one state line from feedback without overwriting human edits and summaries the diff", () => {
    const bundle = generated();
    const humanEdited = bundle.content.replace(
      "  - 正常：输入 6000 元时按钮置灰并提示超期金额超限",
      "  - 正常：输入 6000 元时按钮置灰并提示超期金额超限（人工保留）",
    );
    const revised = reviseUedFromFeedback(humanEdited, "REQ-002 加载中状态：提交时展示加载提示并禁用按钮");
    expect(revised.changed).toBe(true);
    expect(revised.targetReqId).toBe("REQ-002");
    expect(revised.revisedState).toBe("loading");
    expect(revised.content).toContain("人工保留");
    const parsed = parseUedDocument(revised.content);
    const block = parsed.blocks.find((item) => item.id === "REQ-002");
    expect(block?.states.loading?.raw).toBe("提交时展示加载提示并禁用按钮");
    expect(block?.states.normal?.raw).not.toBe("");

    const diff = diffUedDocuments(humanEdited, revised.content);
    expect(diff.previousAvailable).toBe(true);
    expect(diff.changed).toEqual(["REQ-002"]);
    expect(diff.stateChanges).toContain("REQ-002 加载中");
    expect(diff.summary).toContain("修改 REQ-002");

    const appended = reviseUedFromFeedback(revised.content, "补充说明：保持提交按钮启用");
    expect(appended.changed).toBe(true);
    expect(appended.content).toContain("- 补充：补充说明：保持提交按钮启用");

    expect(diffUedDocuments(null, revised.content).summary).toBe("首个版本，无上一版差异");
  });
});
