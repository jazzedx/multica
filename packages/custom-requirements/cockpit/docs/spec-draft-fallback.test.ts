// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();

vi.mock("@multica/core/api", () => ({
  api: { request: (...args: unknown[]) => request(...args) },
}));

import { buildAnalysisPackage } from "./analysis-model";
import {
  generatePrdDraftWithFallback,
  generateUedDraftWithFallback,
  requestSpecDraft,
} from "./api";
import { parseDocsCatalog } from "./model";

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
  knowledge: [
    {
      key: "br",
      title: "业务规则",
      prefix: "BR",
      documents: [{ id: "doc-br", title: "业务规则", revision: 1 }],
      entries: [
        { id: "BR-001", title: "退款时限", content: "签收后 7 天内可退款", status: "已确认" },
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
  "- 知识条目：BR-001",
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

const PRD_INPUT = {
  projectId: "p1",
  issueId: "issue-1",
  requirementId: "REQ-0241",
  requirementTitle: "导出需求",
  projectName: "项目一",
  catalog: CATALOG,
  pkg: buildPackage(),
};

describe("requestSpecDraft", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("posts only structured identifiers to the fixed assistant endpoint", async () => {
    request.mockResolvedValue({ available: true, body: "### REQ-001 列表导出" });
    const reply = await requestSpecDraft({
      projectId: "p1",
      issueId: "issue-1",
      requirementId: "REQ-0241",
      kind: "prd",
    });
    expect(reply).toEqual({
      available: true,
      kind: "prd",
      body: "### REQ-001 列表导出",
      citations: [],
      pending: [],
    });
    expect(request).toHaveBeenCalledWith("/api/workbench/assistant", {
      method: "POST",
      body: JSON.stringify({
        projectId: "p1",
        issueId: "issue-1",
        requirementId: "REQ-0241",
        intent: "spec_draft",
        draftKind: "prd",
        stageId: "docs.spec",
      }),
      signal: expect.any(AbortSignal),
    });
  });
});

describe("AI draft generation with template fallback", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("uses the AI draft when available", async () => {
    request.mockResolvedValue({
      available: true,
      body: [
        "## 待确认",
        "- 待确认：导出上限",
        "",
        "### REQ-001 列表导出",
        "- 优先级：P1",
        "- 关联规则：BR-001",
        "- 验收标准：",
        "  - Given 存在导出数据，When 点击导出，Then 生成文件并记录来源（来源：BR-001）",
      ].join("\n"),
      citations: [{ type: "knowledge", id: "BR-001", title: "退款时限" }],
      pending: ["待确认：导出上限"],
    });
    const result = await generatePrdDraftWithFallback(PRD_INPUT);
    expect(result.source).toBe("ai");
    expect(result.fallbackReason).toBeUndefined();
    expect(result.bundle.content).toContain("- 草稿来源：AI 模型生成");
    expect(result.bundle.content).toContain("Given 存在导出数据");
  });

  it("falls back to the template draft with a visible reason when the model is unavailable", async () => {
    request.mockResolvedValue({ available: false, reason: "服务端未配置模型，助手不可用" });
    const result = await generatePrdDraftWithFallback(PRD_INPUT);
    expect(result.source).toBe("template");
    expect(result.fallbackReason).toBe("服务端未配置模型，助手不可用");
    expect(result.bundle.content).toContain("- 草稿来源：模板拼装");
    expect(result.bundle.content).toContain("### REQ-001 列表导出");
  });

  it("falls back to the template draft when the request fails", async () => {
    request.mockRejectedValue(new Error("network down"));
    const result = await generatePrdDraftWithFallback(PRD_INPUT);
    expect(result.source).toBe("template");
    expect(result.fallbackReason).toBe("network down");
    expect(result.bundle.content).toContain("- 草稿来源：模板拼装");
  });

  it("falls back for UED too and records the upstream PRD revision", async () => {
    const prd = await generatePrdDraftWithFallback({
      ...PRD_INPUT,
      issueId: "issue-1",
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      projectName: "项目一",
    });
    request.mockReset();
    request.mockResolvedValue({ available: false, reason: "服务端未配置模型，助手不可用" });
    const result = await generateUedDraftWithFallback({
      ...PRD_INPUT,
      prd: {
        docId: "doc-prd",
        title: "PRD - REQ-0241 导出需求",
        revision: 2,
        content: prd.bundle.content,
      },
    });
    expect(result.source).toBe("template");
    expect(result.fallbackReason).toBe("服务端未配置模型，助手不可用");
    expect(result.bundle.content).toContain("- 草稿来源：模板拼装");
    expect(result.bundle.content).toContain("- 上游 revision：PRD doc-prd@2");
  });
});
