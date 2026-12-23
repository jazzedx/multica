// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  applyArtifactRevision,
  buildArtifactRevisionDraft,
  buildArtifactRevisionRequest,
  resolveRevisionTarget,
  withPendingRevisionStatus,
} from "./write-model";
import type { DocsCatalog } from "./model";

const PRD_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：v2",
  "- 来源知识条目：BIZ-001",
  "",
  "## 正文",
  "",
  "### REQ-001 列表导出",
  "- 优先级：P1",
  "- 关联规则：R-08",
  "- 业务规则：R-08 导出最多 1 万行",
  "- 验收标准：Given 已选择范围 When 点击导出 Then 生成文件",
  "",
  "### REQ-002 超期申请",
  "- 优先级：P2",
  "- 业务规则：超期超过 30 天禁止申请",
  "",
].join("\n");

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
    materials: [],
    knowledge: [
      {
        key: "oq",
        title: "待确认问题",
        prefix: "OQ",
        documents: [],
        entries: [
          {
            id: "OQ-001",
            title: "导出格式？",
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
    stageDocs: [],
    validationIssues: [],
  };
}

const REF = {
  kind: "prd" as const,
  title: "REQ-0241 PRD",
  kindLabel: "PRD",
  relatedRequirements: ["REQ-0241"],
  sourceKnowledgeIds: ["BIZ-001"],
};

describe("MULT-186 artifact revision write model", () => {
  it("resolves heading sections, rules inside sections and whole documents", () => {
    const rule = resolveRevisionTarget(PRD_CONTENT, "R-08");
    expect(rule?.mode).toBe("section");
    expect(rule?.sectionTitle).toBe("REQ-001 列表导出");
    expect(rule?.startLine).toBe(8);
    expect(rule?.endLine).toBe(12);

    const section = resolveRevisionTarget(PRD_CONTENT, "REQ-002");
    expect(section?.mode).toBe("section");
    expect(section?.sectionTitle).toBe("REQ-002 超期申请");

    const whole = resolveRevisionTarget(PRD_CONTENT, "");
    expect(whole?.mode).toBe("document");
    expect(resolveRevisionTarget(PRD_CONTENT, "NOT-THERE")).toBeNull();
  });

  it("builds a scoped prompt containing only the selected section and the instruction", () => {
    const result = buildArtifactRevisionRequest({
      kindLabel: "PRD",
      title: "REQ-0241 PRD",
      content: PRD_CONTENT,
      instruction: "改为最多 5000 行",
      target: "R-08",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.target.mode).toBe("section");
    expect(result.message).toContain("改为最多 5000 行");
    expect(result.message).toContain("REQ-001 列表导出");
    expect(result.message).not.toContain("超期超过 30 天禁止申请");
    expect(result.message.length).toBeLessThanOrEqual(3600);
  });

  it("rejects empty instructions, unknown targets and oversized whole-document rewrites", () => {
    const empty = buildArtifactRevisionRequest({
      kindLabel: "PRD",
      title: "PRD",
      content: PRD_CONTENT,
      instruction: "  ",
      target: "R-08",
    });
    expect(empty).toEqual({ ok: false, error: "请输入修改指令" });

    const missing = buildArtifactRevisionRequest({
      kindLabel: "PRD",
      title: "PRD",
      content: PRD_CONTENT,
      instruction: "改一下",
      target: "R-99",
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("R-99");

    const longDoc = `${PRD_CONTENT}\n${"补充内容".repeat(700)}\n`;
    const tooLong = buildArtifactRevisionRequest({
      kindLabel: "PRD",
      title: "PRD",
      content: longDoc,
      instruction: "整篇改写",
      target: "",
    });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.error).toContain("章节或规则");
  });

  it("applies the revised section only, preserves other sections and keeps the heading", () => {
    const target = resolveRevisionTarget(PRD_CONTENT, "R-08");
    expect(target).toBeTruthy();
    if (!target) return;
    const applied = applyArtifactRevision({
      content: PRD_CONTENT,
      target,
      revised: "- 优先级：P1\n- 关联规则：R-08\n- 业务规则：R-08 导出最多 5000 行\n- 验收标准：Given 已选择范围 When 点击导出 Then 生成文件",
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.content).toContain("### REQ-001 列表导出");
    expect(applied.content).toContain("导出最多 5000 行");
    expect(applied.content).toContain("### REQ-002 超期申请");
    expect(applied.content).toContain("超期超过 30 天禁止申请");

    const unchanged = applyArtifactRevision({
      content: PRD_CONTENT,
      target,
      revised: "```markdown\n### REQ-001 列表导出\n- 优先级：P1\n- 关联规则：R-08\n- 业务规则：R-08 导出最多 1 万行\n- 验收标准：Given 已选择范围 When 点击导出 Then 生成文件\n```",
    });
    expect(unchanged).toEqual({ ok: false, error: "AI 未生成任何修改，请调整指令后重试" });
  });

  it("builds a reviewable draft with real diff, pending status header, sources and catalog risks", () => {
    const result = buildArtifactRevisionDraft({
      ref: REF,
      catalog: catalog(),
      content: PRD_CONTENT,
      baseRevision: 2,
      target: "R-08",
      instruction: "改为最多 5000 行",
      revised:
        "- 优先级：P1\n- 关联规则：R-08\n- 业务规则：R-08 导出最多 5000 行（待确认）\n- 验收标准：Given 已选择范围 When 点击导出 Then 生成文件",
      citations: [{ type: "knowledge", id: "BR-001", title: "导出限额规则" }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { draft } = result;
    expect(draft.baseRevision).toBe(2);
    expect(draft.nextRevision).toBe(3);
    expect(draft.content).toContain("- 状态/版本说明：待确认 · v3");
    expect(draft.content).toContain("导出最多 5000 行");
    expect(draft.diff.added).toBeGreaterThan(0);
    expect(draft.diff.removed).toBeGreaterThan(0);
    expect(draft.changeSummary).toContain("R-08");
    expect(draft.changeItems.join("\n")).toContain("导出最多 5000 行");
    expect(draft.sources).toEqual([
      { id: "BR-001", title: "导出限额规则", detail: "", fromCurrent: false },
    ]);
    expect(draft.risks.join("\n")).toContain("OQ-001");
    expect(draft.risks.join("\n")).toContain("待确认");
  });

  it("falls back to current artifact sources when the assistant cites nothing and marks missing headers untouched", () => {
    const refWithoutHeaderContent = PRD_CONTENT.replace("- 状态/版本说明：v2\n", "");
    const result = buildArtifactRevisionDraft({
      ref: REF,
      catalog: catalog(),
      content: refWithoutHeaderContent,
      baseRevision: 4,
      target: "REQ-002",
      instruction: "改为 60 天",
      revised: "### REQ-002 超期申请\n- 优先级：P2\n- 业务规则：超期超过 60 天禁止申请",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.content).not.toContain("状态/版本说明");
    expect(result.draft.sources.map((source) => source.id)).toContain("BIZ-001");
    expect(result.draft.sources.every((source) => source.fromCurrent)).toBe(true);
    expect(withPendingRevisionStatus("no header", 2)).toBe("no header");
  });
});
