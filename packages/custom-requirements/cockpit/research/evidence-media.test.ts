// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  PARSE_FAIL_CANCELED,
  PARSE_FAIL_MEDIA_FAILED,
  PARSE_FAIL_MEDIA_TIMEOUT,
  PARSE_FAIL_MEDIA_TOO_LARGE,
  PARSE_FAIL_OCR_EMPTY,
  PARSE_FAIL_OCR_UNAVAILABLE,
  PARSE_FAIL_TOO_LARGE,
  PARSE_FAIL_TRANSCRIBE_EMPTY,
  PARSE_FAIL_TRANSCRIBE_UNAVAILABLE,
  classifyExtractError,
  runMaterialPipeline,
  type MaterialPipelineIo,
} from "./evidence-pipeline";
import { attachmentMediaKind, isAutoExtractableAttachment } from "./model";
import type { KnowledgeBaseMaterial } from "./model";

function createIo(overrides: Partial<MaterialPipelineIo> = {}) {
  const doc = { id: "doc-1", revision: 1, content: "" };
  const events: { status: string; progress: number; error?: string }[] = [];
  const io: MaterialPipelineIo = {
    uploadFile: async (file) => ({ id: "att-1", name: file.name, url: "/api/attachments/att-1/download" }),
    extractText: async () => "识别文本",
    readDoc: async () => ({ revision: doc.revision, content: doc.content }),
    updateDoc: async (input) => {
      doc.content = input.content;
      doc.revision += 1;
      return doc;
    },
    createDoc: async (input) => {
      doc.content = input.content ?? "";
      doc.revision += 1;
      return { id: "doc-1", revision: doc.revision };
    },
    now: () => "2026-12-27T10:00:00Z",
    onProgress: (_id, status, progress, error) => events.push({ status, progress, error }),
    ...overrides,
  };
  return { io, doc, events };
}

const createInput = {
  mode: "create" as const,
  materialId: "MAT-003",
  name: "媒体材料",
  materialType: "截图或图片",
  source: "随手记",
  collectedAt: "2026-12-27",
  note: "",
  files: [new File(["x"], "拣货看板截图.png", { type: "image/png" })],
  wsId: "ws-1",
  folderId: "f-materials",
};

describe("attachment media kinds", () => {
  it("classifies documents, images, audio, plain text and other files", () => {
    expect(attachmentMediaKind("拣货看板截图.png")).toBe("image");
    expect(attachmentMediaKind("照片.JPEG")).toBe("image");
    expect(attachmentMediaKind("访谈录音-04.m4a")).toBe("audio");
    expect(attachmentMediaKind("录音.mp3")).toBe("audio");
    expect(attachmentMediaKind("clip.webm")).toBe("audio");
    expect(attachmentMediaKind("规则表.xlsx")).toBe("document");
    expect(attachmentMediaKind("访谈.pdf")).toBe("document");
    expect(attachmentMediaKind("notes.md")).toBe("text");
    expect(attachmentMediaKind("旧文档.doc")).toBe("other");
    expect(isAutoExtractableAttachment("截图.png")).toBe(true);
    expect(isAutoExtractableAttachment("访谈录音.m4a")).toBe(true);
    expect(isAutoExtractableAttachment("旧文档.doc")).toBe(false);
  });
});

describe("media extraction error classification", () => {
  it("maps server error codes and media size limits by kind", () => {
    expect(classifyExtractError({ status: 503, body: { code: "ocr_unavailable" } }, "image")).toBe(
      PARSE_FAIL_OCR_UNAVAILABLE,
    );
    expect(
      classifyExtractError({ status: 503, body: { code: "transcription_unavailable" } }, "audio"),
    ).toBe(PARSE_FAIL_TRANSCRIBE_UNAVAILABLE);
    expect(classifyExtractError({ status: 504 }, "image")).toBe(PARSE_FAIL_MEDIA_TIMEOUT);
    expect(classifyExtractError({ status: 413 }, "image")).toBe(PARSE_FAIL_MEDIA_TOO_LARGE);
    expect(classifyExtractError({ status: 413 }, "document")).toBe(PARSE_FAIL_TOO_LARGE);
    expect(classifyExtractError({ status: 422 }, "audio")).toBe(PARSE_FAIL_MEDIA_FAILED);
    expect(classifyExtractError({ status: 502 }, "image")).toBe(PARSE_FAIL_MEDIA_FAILED);
  });
});

describe("media pipeline states", () => {
  it("reports upload progress, then parses image text from recognition", async () => {
    const { io, doc, events } = createIo({
      uploadFile: async (file, options) => {
        options?.onProgress?.(62);
        return { id: "att-1", name: file.name, url: "/api/attachments/att-1/download" };
      },
      extractText: async () => "拣货看板\n待拣 12 单",
    });
    const result = await runMaterialPipeline(io, createInput);
    expect(result.status).toBe("已解析");
    expect(result.text).toBe("拣货看板\n待拣 12 单");
    expect(events.some((event) => event.status === "导入中" && event.progress === 62)).toBe(true);
    expect(doc.content).toContain("- 解析状态：已解析");
    expect(doc.content).toContain("## 可检索文本\n\n拣货看板\n待拣 12 单");
  });

  it("persists monotonic aggregate progress across multiple files", async () => {
    const setup = createIo({
      uploadFile: async (file, options) => {
        options?.onProgress?.(50);
        options?.onProgress?.(100);
        return { id: "att-1", name: file.name, url: "/api/attachments/att-1/download" };
      },
    });
    const importProgress: number[] = [];
    setup.io.updateDoc = async (input) => {
      const status = /- 解析状态：(.*)/.exec(input.content)?.[1]?.trim() ?? "";
      const progress = Number(/- 解析进度：(\d+)/.exec(input.content)?.[1] ?? 0);
      if (status === "导入中") importProgress.push(progress);
      setup.doc.content = input.content;
      setup.doc.revision += 1;
      return setup.doc;
    };
    const result = await runMaterialPipeline(setup.io, {
      ...createInput,
      files: [
        new File(["a"], "拣货看板截图.png", { type: "image/png" }),
        new File(["b"], "现场照片.jpg", { type: "image/jpeg" }),
      ],
    });
    expect(result.status).toBe("已解析");
    expect(importProgress.length).toBeGreaterThanOrEqual(4);
    expect(importProgress[0]).toBeGreaterThan(0);
    for (let index = 1; index < importProgress.length; index += 1) {
      expect(importProgress[index]!).toBeGreaterThanOrEqual(importProgress[index - 1]!);
    }
    expect(importProgress).toContain(50);
    expect(importProgress[importProgress.length - 1]).toBe(100);
  });

  it("uses image/audio specific empty and unavailable reasons", async () => {
    const emptyImage = createIo({ extractText: async () => "  " });
    const imageResult = await runMaterialPipeline(emptyImage.io, createInput);
    expect(imageResult.status).toBe("解析失败");
    expect(imageResult.error).toBe(PARSE_FAIL_OCR_EMPTY);

    const emptyAudio = createIo({ extractText: async () => "" });
    const audioResult = await runMaterialPipeline(emptyAudio.io, {
      ...createInput,
      materialId: "MAT-004",
      files: [new File(["a"], "访谈录音-04.m4a", { type: "audio/mp4" })],
    });
    expect(audioResult.error).toBe(PARSE_FAIL_TRANSCRIBE_EMPTY);

    const unavailable = createIo({
      extractText: async () => {
        throw { status: 503, message: "ocr unavailable", body: { code: "ocr_unavailable" } };
      },
    });
    const failed = await runMaterialPipeline(unavailable.io, createInput);
    expect(failed.error).toBe(PARSE_FAIL_OCR_UNAVAILABLE);
    expect(unavailable.doc.content).toContain(`- 解析错误：${PARSE_FAIL_OCR_UNAVAILABLE}`);
  });

  it("cancels an in-flight upload and deletes the fresh material doc when possible", async () => {
    const controller = new AbortController();
    const deleted: string[] = [];
    let updated = 0;
    const { io, doc } = createIo({
      uploadFile: (_file, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            },
            { once: true },
          );
        }),
      deleteDoc: async (docId) => {
        deleted.push(docId);
      },
      updateDoc: async () => {
        updated += 1;
      },
    });
    const pending = runMaterialPipeline(io, createInput, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    const result = await pending;
    expect(result.canceled).toBe(true);
    expect(result.status).toBe("解析失败");
    expect(result.error).toBe(PARSE_FAIL_CANCELED);
    expect(result.docId).toBeNull();
    expect(deleted).toEqual(["doc-1"]);
    expect(updated).toBe(0);
    expect(doc.content).toContain("- 解析状态：导入中");
  });

  it("marks the material canceled when deleting the fresh doc fails", async () => {
    const controller = new AbortController();
    const { io, doc } = createIo({
      uploadFile: (_file, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            },
            { once: true },
          );
        }),
      deleteDoc: async () => {
        throw new Error("delete failed");
      },
    });
    const pending = runMaterialPipeline(io, createInput, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    const result = await pending;
    expect(result.canceled).toBe(true);
    expect(result.error).toBe(PARSE_FAIL_CANCELED);
    expect(doc.content).toContain("- 解析状态：解析失败");
    expect(doc.content).toContain(`- 解析错误：${PARSE_FAIL_CANCELED}`);
  });

  it("keeps a material with attachments when parsing is canceled", async () => {
    const controller = new AbortController();
    const material: KnowledgeBaseMaterial = {
      docId: "doc-1",
      docTitle: "MAT-003 媒体材料",
      revision: 1,
      materialId: "MAT-003",
      name: "媒体材料",
      materialType: "截图或图片",
      source: "随手记",
      collectedAt: "2026-12-27",
      relatedRequirements: [],
      status: "待处理",
      sourceDocIds: [],
      searchableText: "",
      attachments: [],
      issues: [],
      extracted: false,
      extractedEntryIds: [],
      parseStatus: "解析中",
    };
    void material;
    const { io, doc } = createIo({
      extractText: (_id, _ws, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            },
            { once: true },
          );
        }),
    });
    doc.content =
      "- 素材类型：截图或图片\n- 来源：随手记\n- 采集时间：2026-12-27\n- 关联需求：无\n- 处理状态：待处理\n- 解析状态：解析中\n- 解析进度：50\n\n## 可检索文本\n\n\n## 附件\n\n- [截图.png](/api/attachments/att-1/download)\n";
    const pending = runMaterialPipeline(
      io,
      { mode: "import", materialId: "MAT-003", existingDocId: "doc-1", wsId: "ws-1" },
      { signal: controller.signal },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const result = await pending;
    void material;
    expect(result.canceled).toBe(true);
    expect(result.error).toBe(PARSE_FAIL_CANCELED);
    expect(result.docId).toBe("doc-1");
    expect(doc.content).toContain("- 解析状态：解析失败");
    expect(doc.content).toContain(`- 解析错误：${PARSE_FAIL_CANCELED}`);
  });
});
