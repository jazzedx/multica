import { describe, expect, it } from "vitest";
import {
  PARSE_FAIL_NO_TEXT,
  PARSE_FAIL_UNSUPPORTED,
  classifyExtractError,
  runMaterialPipeline,
  supplementMaterialBody,
  retryMaterialParse,
  type MaterialPipelineIo,
} from "./evidence-pipeline";
import { parseMaterialMeta } from "./evidence-model";
import type { KnowledgeBaseMaterial } from "./model";

function createIo(overrides: Partial<MaterialPipelineIo> = {}) {
  const doc = { id: "doc-1", revision: 1, content: "" };
  const events: string[] = [];
  const io: MaterialPipelineIo = {
    uploadFile: async (file) => ({ id: "att-1", name: file.name, url: "/api/attachments/att-1/download" }),
    extractText: async () => "张明：库存盘点每月一次。",
    readDoc: async () => ({ revision: doc.revision, content: doc.content }),
    updateDoc: async (input) => {
      doc.content = input.content;
      doc.revision += 1;
      events.push(input.message);
      return doc;
    },
    createDoc: async (input) => {
      doc.content = input.content ?? "";
      return { id: "doc-1", revision: 1 };
    },
    now: () => "2026-12-20T10:00:00Z",
    onProgress: (_id, status, progress) => events.push(`${status}:${progress}`),
    ...overrides,
  };
  return { io, doc, events };
}

const createInput = {
  mode: "create" as const,
  materialId: "MAT-002",
  name: "访谈",
  materialType: "访谈纪要",
  source: "客户现场",
  collectedAt: "2026-12-20",
  note: "",
  files: [new File(["x"], "访谈.pdf", { type: "application/pdf" })],
  wsId: "ws-1",
  folderId: "f-materials",
};

describe("evidence pipeline", () => {
  it("walks 导入中 → 解析中 → 已解析 and persists state", async () => {
    const { io, doc, events } = createIo();
    const result = await runMaterialPipeline(io, createInput);
    expect(result.status).toBe("已解析");
    expect(result.text).toContain("库存盘点每月一次");
    expect(events).toContain("导入中:0");
    expect(events.some((entry) => entry.startsWith("解析中:"))).toBe(true);
    expect(doc.content).toContain("- 解析状态：已解析");
    expect(doc.content).toContain("- 解析进度：100");
    expect(doc.content).toContain("## 可检索文本\n\n张明：库存盘点每月一次。");
    expect(doc.content).toContain("- [访谈.pdf](/api/attachments/att-1/download)");
  });

  it("ends in 解析失败 with a reason when extraction is unsupported or empty", async () => {
    const unsupported = createIo({
      extractText: async () => {
        throw Object.assign(new Error("unsupported"), { status: 415 });
      },
    });
    const result = await runMaterialPipeline(unsupported.io, { ...createInput, note: "" });
    expect(result.status).toBe("解析失败");
    expect(result.error).toBe(PARSE_FAIL_UNSUPPORTED);
    expect(unsupported.doc.content).toContain("- 解析状态：解析失败");
    expect(unsupported.doc.content).toContain(`- 解析错误：${PARSE_FAIL_UNSUPPORTED}`);

    const empty = createIo({ extractText: async () => "  " });
    const emptyResult = await runMaterialPipeline(empty.io, createInput);
    expect(emptyResult.status).toBe("解析失败");
    expect(emptyResult.error).toBe(PARSE_FAIL_NO_TEXT);
  });

  it("retries a failed material without overwriting existing body text", async () => {
    const { io, doc } = createIo();
    await runMaterialPipeline(io, createInput);
    doc.content = doc.content.replace("张明：库存盘点每月一次。", "已有正文");
    const failed: KnowledgeBaseMaterial = {
      docId: "doc-1",
      docTitle: "MAT-002 访谈",
      revision: doc.revision,
      materialId: "MAT-002",
      name: "访谈",
      materialType: "访谈纪要",
      source: "客户现场",
      collectedAt: "2026-12-20",
      relatedRequirements: [],
      status: "待处理",
      sourceDocIds: [],
      searchableText: "已有正文",
      attachments: [],
      issues: [],
      extracted: false,
      extractedEntryIds: [],
      parseStatus: "解析失败",
      parseError: PARSE_FAIL_NO_TEXT,
    };
    const result = await retryMaterialParse(io, failed, "ws-1");
    expect(result?.status).toBe("已解析");
    expect(doc.content).toContain("已有正文");
    expect(doc.content).toContain("- 解析状态：已解析");
  });

  it("supplements a failed material once and then refuses further writes", async () => {
    const { io, doc } = createIo();
    doc.content =
      "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-20\n- 关联需求：无\n- 处理状态：待处理\n- 解析状态：解析失败\n- 解析错误：无法读取文本层\n\n## 可检索文本\n\n";
    const failed: KnowledgeBaseMaterial = {
      docId: "doc-1",
      docTitle: "MAT-002 访谈",
      revision: doc.revision,
      materialId: "MAT-002",
      name: "访谈",
      materialType: "访谈纪要",
      source: "客户现场",
      collectedAt: "2026-12-20",
      relatedRequirements: [],
      status: "待处理",
      sourceDocIds: [],
      searchableText: "",
      attachments: [],
      issues: [],
      extracted: false,
      extractedEntryIds: [],
      parseStatus: "解析失败",
    };
    const blank = await supplementMaterialBody(io, failed, "   ");
    expect(blank).toEqual({ ok: false, error: "请填写正文" });
    const saved = await supplementMaterialBody(io, failed, "张明：盘点每月一次。");
    expect(saved).toEqual({ ok: true });
    expect(doc.content).toContain("## 可检索文本\n\n张明：盘点每月一次。");
    expect(doc.content).toContain("- 解析方式：补录");
    expect(doc.content).toContain("- 原文来源：补录");
    expect(doc.content).toContain("- 原文只读：是");
    const meta = parseMaterialMeta({
      parseStatus: "解析失败",
      parseMethod: "补录",
    });
    expect(meta.method).toBe("补录");
    expect(await retryMaterialParse(io, { ...failed, parseMethod: "补录" }, "ws-1")).toBeNull();
    const second = await supplementMaterialBody(io, { ...failed, parseMethod: "补录" }, "二次补录");
    expect(second.ok).toBe(false);
    const notFailed = await supplementMaterialBody(
      io,
      { ...failed, parseStatus: "已解析" },
      "正文",
    );
    expect(notFailed).toEqual({ ok: false, error: "只有解析失败的材料可以补录正文" });
    const missing = await supplementMaterialBody(io, { ...failed, docId: null }, "正文");
    expect(missing).toEqual({ ok: false, error: "材料文档不存在" });
  });

  it("classifies extraction errors", () => {
    expect(classifyExtractError({ status: 415 })).toBe(PARSE_FAIL_UNSUPPORTED);
    expect(classifyExtractError(new Error("413 payload too large"))).toBe("附件过大或正文超长");
    expect(classifyExtractError(new Error("network down"))).toBe("读取失败，可重试");
  });
});
