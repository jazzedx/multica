/**
 * Evidence-layer import/parse pipeline. Runs in the browser (the server has no
 * async job queue): each state change is written back into the material doc's
 * front-matter with `baseRevision`, so refresh / leave and return keeps state
 * and can resume from the persisted state.
 */
import type { CreateDocRequest } from "@multica/core/types";
import {
  appendMaterialAttachment,
  appendSearchableText,
  applyMaterialMeta,
  materialDocTitle,
  renderMaterialDoc,
  replaceMaterialSearchableText,
  type KnowledgeBaseMaterial,
  type MaterialDocInput,
} from "./model";
import { RESEARCH_COPY } from "./copy";
import {
  materialBodyWriteDecision,
  parseMaterialMeta,
  type MaterialParseStatus,
} from "./evidence-model";

export const PARSE_FAIL_UNSUPPORTED = "图片 / 音频等暂不支持自动识别，请补录正文";
export const PARSE_FAIL_NO_TEXT = "无法读取文本层";
export const PARSE_FAIL_TOO_LARGE = "附件过大或正文超长";
export const PARSE_FAIL_NETWORK = "读取失败，可重试";
export const PARSE_FAIL_EMPTY = "文件里没有可读取的文本，请补录正文";
export const PARSE_FAIL_INTERRUPTED = "导入中断，请补录正文或重新导入";
export const PARSE_FAIL_CONFLICT = "保存冲突，请重试";
export const PARSE_FAIL_UPLOAD = "上传中断，请重试或重新导入";

export interface PipelineAttachment {
  id: string;
  name: string;
  url: string;
  /** Plain-text attachment body read in the browser (server extractor rejects it). */
  text?: string;
}

export interface MaterialPipelineIo {
  uploadFile(file: File): Promise<PipelineAttachment>;
  extractText(attachmentId: string, wsId: string): Promise<string>;
  readDoc(docId: string): Promise<{ revision: number; content: string }>;
  updateDoc(input: {
    id: string;
    baseRevision: number;
    content: string;
    title?: string;
    message: string;
  }): Promise<unknown>;
  createDoc(input: CreateDocRequest): Promise<{ id?: string; revision?: number }>;
  now(): string;
  onProgress?(materialId: string, status: MaterialParseStatus, progress: number, error?: string): void;
}

export interface PipelineCreateInput {
  mode: "create";
  materialId: string;
  name: string;
  materialType: string;
  source: string;
  collectedAt: string;
  note: string;
  files: readonly File[];
  wsId: string;
  folderId: string;
  relatedRequirements?: readonly string[];
  fallbackSpeaker?: string;
}

export interface PipelineImportInput {
  mode: "import";
  materialId: string;
  existingDocId: string;
  wsId: string;
}

export type PipelineInput = PipelineCreateInput | PipelineImportInput;

export interface PipelineResult {
  materialId: string;
  docId: string | null;
  status: MaterialParseStatus;
  progress: number;
  error: string;
  text: string;
}

interface ExtractErrorLike {
  status?: number;
  code?: string;
  message?: string;
}

/** Map an attachment text extraction failure onto a user-facing reason. */
export function classifyExtractError(error: unknown): string {
  const record = (typeof error === "object" && error !== null ? error : {}) as ExtractErrorLike;
  const status = record.status ?? (typeof (error as { response?: { status?: number } })?.response?.status === "number"
    ? (error as { response: { status: number } }).response.status
    : undefined);
  const code = (record.code ?? "").toString();
  const message = (record.message ?? (typeof error === "string" ? error : "")).toString();
  if (status === 415 || code === "unsupported_media_type") return PARSE_FAIL_UNSUPPORTED;
  if (status === 413 || code === "payload_too_large") return PARSE_FAIL_TOO_LARGE;
  if (/415|unsupported/i.test(message)) return PARSE_FAIL_UNSUPPORTED;
  if (/413|too large|limit/i.test(message)) return PARSE_FAIL_TOO_LARGE;
  return PARSE_FAIL_NETWORK;
}

class StateConflictError extends Error {}

async function writeState(
  io: MaterialPipelineIo,
  docId: string,
  mutate: (content: string) => string,
  message: string,
): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fresh = await io.readDoc(docId);
      const next = mutate(fresh.content);
      await io.updateDoc({
        id: docId,
        baseRevision: fresh.revision,
        content: next,
        message,
      });
      return next;
    } catch (error) {
      lastError = error;
      if (!/conflict|revision/i.test(String((error as Error)?.message ?? ""))) break;
    }
  }
  throw lastError instanceof Error ? lastError : new StateConflictError(String(lastError));
}

function metaLines(patch: Parameters<typeof applyMaterialMeta>[1]): string {
  return patch.parseStatus ?? "";
}

async function setState(
  io: MaterialPipelineIo,
  materialId: string,
  docId: string,
  patch: Parameters<typeof applyMaterialMeta>[1],
): Promise<string> {
  const status = (patch.parseStatus ?? "解析中") as MaterialParseStatus;
  const progress = patch.parseProgress ?? 0;
  io.onProgress?.(materialId, status, progress, patch.parseError);
  return writeState(
    io,
    docId,
    (content) => applyMaterialMeta(content, { ...patch, parseUpdatedAt: io.now() }),
    `解析状态：${metaLines(patch)}`,
  );
}

/**
 * Run the import → parse pipeline for one material. Never throws: failures end
 * as the 解析失败 state with a user-facing reason.
 */
export async function runMaterialPipeline(
  io: MaterialPipelineIo,
  input: PipelineInput,
): Promise<PipelineResult> {
  let docId: string | null = null;
  try {
    const history: string[] = [];
    if (input.mode === "create") {
      const initialInput: MaterialDocInput = {
        materialId: input.materialId,
        name: input.name,
        materialType: input.materialType,
        source: input.source,
        collectedAt: input.collectedAt,
        relatedRequirements: input.relatedRequirements ?? [],
        status: "待处理",
        searchableText: "",
        parseStatus: "导入中",
        parseProgress: 0,
        parseUpdatedAt: io.now(),
        originalSource: "导入",
        ...(input.fallbackSpeaker ? { speaker: input.fallbackSpeaker } : {}),
      };
      const content = renderMaterialDoc(initialInput);
      io.onProgress?.(input.materialId, "导入中", 0);
      const created = await io.createDoc({
        title: materialDocTitle(input.materialId, input.name),
        content,
        folderId: input.folderId,
        message: "导入材料",
      });
      docId = created?.id ?? null;
      if (!docId) {
        return {
          materialId: input.materialId,
          docId: null,
          status: "解析失败",
          progress: 0,
          error: PARSE_FAIL_UPLOAD,
          text: "",
        };
      }
      // Upload attachments one by one so progress is persisted per file.
      const files = input.files;
      let inlineText = "";
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index]!;
        const attachment = await io.uploadFile(file);
        if (attachment.text) inlineText = appendSearchableText(inlineText, attachment.text);
        history.push(attachment.name);
        const progress = Math.round(((index + 1) / files.length) * 50);
        await setState(io, input.materialId, docId, { parseStatus: "导入中", parseProgress: progress });
        await writeState(
          io,
          docId,
          (current) =>
            applyMaterialMeta(
              appendMaterialAttachment(current, { name: attachment.name, url: attachment.url }),
              { parseProgress: progress, parseUpdatedAt: io.now() },
            ),
          `上传附件 ${attachment.name}`,
        );
      }
      await setState(io, input.materialId, docId, { parseStatus: "解析中", parseProgress: 50, parseError: "" });
      const result = await finishParsing(
        io,
        input.materialId,
        docId,
        input.wsId,
        appendSearchableText(input.note, inlineText),
        history,
      );
      return result;
    }

    // Brief import/retry resume: skip the create and upload steps.
    docId = input.existingDocId;
    await setState(io, input.materialId, docId, { parseStatus: "解析中", parseProgress: 50, parseError: "" });
    return await finishParsing(io, input.materialId, docId, input.wsId, "", history);
  } catch (error) {
    if (docId) {
      const reason = error instanceof StateConflictError ? PARSE_FAIL_CONFLICT : classifyExtractError(error);
      const failed = await setFailed(io, input.materialId, docId, reason).catch(() => null);
      return {
        materialId: input.materialId,
        docId,
        status: "解析失败",
        progress: 0,
        error: failed ?? reason,
        text: "",
      };
    }
    return {
      materialId: input.materialId,
      docId: null,
      status: "解析失败",
      progress: 0,
      error: classifyExtractError(error),
      text: "",
    };
  }
}

async function setFailed(
  io: MaterialPipelineIo,
  materialId: string,
  docId: string,
  reason: string,
): Promise<string> {
  io.onProgress?.(materialId, "解析失败", 0, reason);
  await writeState(
    io,
    docId,
    (content) =>
      applyMaterialMeta(content, {
        parseStatus: "解析失败",
        parseProgress: 0,
        parseError: reason,
        parseUpdatedAt: io.now(),
      }),
    "解析状态：解析失败",
  );
  return reason;
}

async function finishParsing(
  io: MaterialPipelineIo,
  materialId: string,
  docId: string,
  wsId: string,
  note: string,
  _history: string[],
): Promise<PipelineResult> {
  void _history;
  const fresh = await io.readDoc(docId);
  const attachments = parseAttachmentsFromContent(fresh.content);
  const failures: string[] = [];
  let extracted = "";
  for (let index = 0; index < attachments.length; index += 1) {
    const attachment = attachments[index]!;
    const progress = 50 + Math.round(((index + 1) / Math.max(attachments.length, 1)) * 40);
    io.onProgress?.(materialId, "解析中", Math.min(progress, 95));
    try {
      if (!attachment.id) throw new Error("missing attachment id");
      const text = await io.extractText(attachment.id, wsId);
      if (!text.trim()) failures.push(PARSE_FAIL_NO_TEXT);
      else extracted = appendSearchableText(extracted, text);
    } catch (error) {
      failures.push(classifyExtractError(error));
    }
  }
  const combined = appendSearchableText(note, extracted);
  if (combined.trim()) {
    io.onProgress?.(materialId, "已解析", 100);
    await writeState(
      io,
      docId,
      (content) =>
        applyMaterialMeta(replaceMaterialSearchableText(content, combined), {
          parseStatus: "已解析",
          parseProgress: 100,
          parseError: "",
          parseMethod: "自动",
          originalSource: "导入",
          parseUpdatedAt: io.now(),
        }),
      "解析状态：已解析",
    );
    return {
      materialId,
      docId,
      status: "已解析",
      progress: 100,
      error: "",
      text: combined,
    };
  }
  const reason = failures[0] ?? PARSE_FAIL_EMPTY;
  await setFailed(io, materialId, docId, reason);
  return {
    materialId,
    docId,
    status: "解析失败",
    progress: 0,
    error: reason,
    text: "",
  };
}

function parseAttachmentsFromContent(content: string): { name: string; url: string; id: string }[] {
  const result: { name: string; url: string; id: string }[] = [];
  let inSection = false;
  for (const rawLine of content.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (/^##\s+/.test(line)) {
      inSection = /^##\s+附件\s*$/.test(line);
      continue;
    }
    if (!inSection) continue;
    const match = /^[-*]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*$/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    const url = match[2];
    const idMatch = /\/attachments\/([^/]+)\/(?:download|text)/i.exec(url) ?? /([0-9a-f-]{36})/i.exec(url);
    result.push({ name: match[1], url, id: idMatch?.[1] ?? "" });
  }
  return result;
}

/**
 * Resume materials left in 导入中 / 解析中 (page closed or refreshed mid-way).
 * There is no re-upload: materials with attachments re-run extraction, ones
 * that already have body text become parsed, the rest fail for manual补充.
 */
export async function recoverInterruptedMaterials(
  io: MaterialPipelineIo,
  materials: readonly KnowledgeBaseMaterial[],
  wsId = "",
): Promise<void> {
  for (const material of materials) {
    const meta = parseMaterialMeta(material);
    if (meta.status !== "导入中" && meta.status !== "解析中") continue;
    const docId = material.docId;
    if (!docId) continue;
    try {
      if (material.attachments.length > 0) {
        await runMaterialPipeline(io, {
          mode: "import",
          materialId: material.materialId,
          existingDocId: docId,
          wsId,
        });
      } else if (material.searchableText.trim()) {
        await setState(io, material.materialId, docId, {
          parseStatus: "已解析",
          parseProgress: 100,
          parseError: "",
        });
      } else {
        await setFailed(io, material.materialId, docId, PARSE_FAIL_INTERRUPTED);
      }
    } catch {
      // Recovery failure stays in 解析失败; the user can retry or supplement.
      await setFailed(io, material.materialId, docId, PARSE_FAIL_INTERRUPTED).catch(() => undefined);
    }
  }
}

/** Retry parsing a failed material without ever overwriting existing body text. */
export async function retryMaterialParse(
  io: MaterialPipelineIo,
  material: KnowledgeBaseMaterial,
  wsId = "",
): Promise<PipelineResult | null> {
  const meta = parseMaterialMeta(material);
  if (meta.status !== "解析失败") return null;
  if (meta.method === "补录") return null;
  const docId = material.docId;
  if (!docId) return null;
  await setState(io, material.materialId, docId, {
    parseStatus: "解析中",
    parseProgress: 50,
    parseError: "",
  });
  if (material.searchableText.trim()) {
    // Existing body text is preserved; only the state changes.
    await setState(io, material.materialId, docId, {
      parseStatus: "已解析",
      parseProgress: 100,
      parseError: "",
    });
    return {
      materialId: material.materialId,
      docId,
      status: "已解析",
      progress: 100,
      error: "",
      text: material.searchableText,
    };
  }
  return runMaterialPipeline(io, {
    mode: "import",
    materialId: material.materialId,
    existingDocId: docId,
    wsId,
  });
}

/** Manually supplement the body of a failed material; one write, then frozen. */
export async function supplementMaterialBody(
  io: MaterialPipelineIo,
  material: KnowledgeBaseMaterial,
  text: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const decision = materialBodyWriteDecision(material, "supplement");
  if (!decision.allowed) {
    const message =
      decision.denial === "missing_doc"
        ? "材料文档不存在"
        : decision.denial === "not_failed"
          ? "只有解析失败的材料可以补录正文"
          : decision.denial === "already_supplemented"
            ? "补录正文只能写入一次"
            : RESEARCH_COPY.evidence.readonlyBlocked;
    return { ok: false, error: message };
  }
  const docId = material.docId!;
  const body = text.trim();
  if (!body) return { ok: false, error: "请填写正文" };
  await writeState(
    io,
    docId,
    (content) =>
      applyMaterialMeta(replaceMaterialSearchableText(content, body), {
        parseStatus: "已解析",
        parseProgress: 100,
        parseError: "",
        parseMethod: "补录",
        originalSource: "补录",
        originalReadonly: true,
        parseUpdatedAt: io.now(),
      }),
    "解析状态：已解析（补录正文）",
  );
  return { ok: true };
}
