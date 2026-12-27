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
  attachmentMediaKind,
  materialDocTitle,
  renderMaterialDoc,
  replaceMaterialSearchableText,
  type AttachmentMediaKind,
  type KnowledgeBaseMaterial,
  type MaterialDocInput,
} from "./model";
import { RESEARCH_COPY } from "./copy";
import {
  materialBodyWriteDecision,
  parseMaterialMeta,
  type MaterialParseStatus,
} from "./evidence-model";

export const PARSE_FAIL_UNSUPPORTED = "该文件类型暂不支持自动识别，请补录正文";
export const PARSE_FAIL_NO_TEXT = "无法读取文本层";
export const PARSE_FAIL_TOO_LARGE = "附件过大或正文超长";
export const PARSE_FAIL_NETWORK = "读取失败，可重试";
export const PARSE_FAIL_EMPTY = "文件里没有可读取的文本，请补录正文";
export const PARSE_FAIL_INTERRUPTED = "导入中断，请补录正文或重新导入";
export const PARSE_FAIL_CONFLICT = "保存冲突，请重试";
export const PARSE_FAIL_UPLOAD = "上传中断，请重试或重新导入";
export const PARSE_FAIL_OCR_UNAVAILABLE = "当前模型渠道不支持图片文字识别，请补录正文";
export const PARSE_FAIL_TRANSCRIBE_UNAVAILABLE = "当前模型渠道不支持音频转写，请补录正文";
export const PARSE_FAIL_OCR_EMPTY = "未识别到图片中的文字，请补录正文";
export const PARSE_FAIL_TRANSCRIBE_EMPTY = "未从音频中转写到文字，请补录正文";
export const PARSE_FAIL_MEDIA_TOO_LARGE =
  "附件超出识别上限（图片不超过 10 MB、音频不超过 25 MB），请压缩后重试或补录正文";
export const PARSE_FAIL_MEDIA_TIMEOUT = "识别超时，请拆分音频后重试或补录正文";
export const PARSE_FAIL_MEDIA_FAILED = "识别失败，可重试或补录正文";
export const PARSE_FAIL_CANCELED = "已取消导入";

export interface PipelineAttachment {
  id: string;
  name: string;
  url: string;
  /** Plain-text attachment body read in the browser (server extractor rejects it). */
  text?: string;
}

export interface PipelineUploadOptions {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export interface PipelineExtractOptions {
  signal?: AbortSignal;
}

export interface MaterialPipelineIo {
  uploadFile(file: File, options?: PipelineUploadOptions): Promise<PipelineAttachment>;
  extractText(attachmentId: string, wsId: string, options?: PipelineExtractOptions): Promise<string>;
  deleteDoc?(docId: string): Promise<void>;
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
  canceled?: boolean;
}

interface ExtractErrorLike {
  status?: number;
  code?: string;
  message?: string;
  body?: unknown;
}

function isMediaKind(kind: AttachmentMediaKind | undefined): boolean {
  return kind === "image" || kind === "audio";
}

function extractErrorCode(error: unknown): string {
  const record = (typeof error === "object" && error !== null ? error : {}) as ExtractErrorLike;
  if (typeof record.code === "string" && record.code) return record.code;
  if (record.body && typeof record.body === "object") {
    const code = (record.body as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

/** Map an attachment text extraction failure onto a user-facing reason. */
export function classifyExtractError(error: unknown, kind?: AttachmentMediaKind): string {
  const record = (typeof error === "object" && error !== null ? error : {}) as ExtractErrorLike;
  const status =
    record.status ??
    (typeof (error as { response?: { status?: number } })?.response?.status === "number"
      ? (error as { response: { status: number } }).response.status
      : undefined);
  const code = extractErrorCode(error);
  const message = (record.message ?? (typeof error === "string" ? error : "")).toString();
  if (code === "ocr_unavailable") return PARSE_FAIL_OCR_UNAVAILABLE;
  if (code === "transcription_unavailable") return PARSE_FAIL_TRANSCRIBE_UNAVAILABLE;
  if (code === "media_extraction_timeout" || status === 504) return PARSE_FAIL_MEDIA_TIMEOUT;
  if (code === "payload_too_large" || status === 413) {
    return isMediaKind(kind) ? PARSE_FAIL_MEDIA_TOO_LARGE : PARSE_FAIL_TOO_LARGE;
  }
  if (code === "unsupported_media_type" || status === 415) return PARSE_FAIL_UNSUPPORTED;
  if (code === "media_unreadable" || code === "media_upstream_failed" || status === 422) {
    return PARSE_FAIL_MEDIA_FAILED;
  }
  if (isMediaKind(kind) && status !== undefined && status >= 500) return PARSE_FAIL_MEDIA_FAILED;
  if (/415|unsupported/i.test(message)) return PARSE_FAIL_UNSUPPORTED;
  if (/413|too large|limit/i.test(message)) {
    return isMediaKind(kind) ? PARSE_FAIL_MEDIA_TOO_LARGE : PARSE_FAIL_TOO_LARGE;
  }
  return PARSE_FAIL_NETWORK;
}

class StateConflictError extends Error {}

class PipelineAbortError extends Error {
  constructor() {
    super("Aborted");
    this.name = "AbortError";
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PipelineAbortError();
}

function withAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new PipelineAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new PipelineAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function isAbortLike(error: unknown, signal?: AbortSignal): boolean {
  if (error instanceof PipelineAbortError) return true;
  if (signal?.aborted) return true;
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: string }).name === "AbortError"
  );
}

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
 * as the 解析失败 state with a user-facing reason. Cancellation through
 * `options.signal` removes a freshly created empty material (when possible) or
 * marks it 解析失败 with PARSE_FAIL_CANCELED.
 */
export async function runMaterialPipeline(
  io: MaterialPipelineIo,
  input: PipelineInput,
  options: { signal?: AbortSignal } = {},
): Promise<PipelineResult> {
  const signal = options.signal;
  let docId: string | null = null;
  let uploadedCount = 0;
  let activeKind: AttachmentMediaKind | undefined;
  let pendingWrites: Promise<void> = Promise.resolve();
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
      throwIfAborted(signal);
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
      const totalFiles = Math.max(files.length, 1);
      let inlineText = "";
      for (let index = 0; index < files.length; index += 1) {
        throwIfAborted(signal);
        const file = files[index]!;
        activeKind = attachmentMediaKind(file.name);
        let lastPersisted = 0;
        let lastPersistedAt = 0;
        const persistProgress = (percent: number, force = false) => {
          if (signal?.aborted) return;
          const overall = Math.max(0, Math.min(100, Math.round(percent)));
          const now = Date.now();
          if (!force && !(overall - lastPersisted >= 5 || now - lastPersistedAt >= 1000)) return;
          if (overall === lastPersisted && !force) return;
          lastPersisted = overall;
          lastPersistedAt = now;
          const targetDoc = docId!;
          pendingWrites = pendingWrites
            .then(() =>
              setState(io, input.materialId, targetDoc, {
                parseStatus: "导入中",
                parseProgress: overall,
              }),
            )
            .then(() => undefined)
            .catch(() => undefined);
        };
        const attachment = await withAbortSignal(
          io.uploadFile(file, {
            ...(signal ? { signal } : {}),
            onProgress: (percent) => {
              if (signal?.aborted) return;
              const clamped = Math.max(0, Math.min(100, Math.round(percent)));
              const overall = Math.round(((index + clamped / 100) / totalFiles) * 100);
              io.onProgress?.(input.materialId, "导入中", overall);
              persistProgress(overall);
            },
          }),
          signal,
        );
        await pendingWrites;
        if (attachment.text) inlineText = appendSearchableText(inlineText, attachment.text);
        history.push(attachment.name);
        uploadedCount += 1;
        const filePercent = Math.round(((index + 1) / totalFiles) * 100);
        await setState(io, input.materialId, docId, {
          parseStatus: "导入中",
          parseProgress: filePercent,
        });
        await writeState(
          io,
          docId,
          (current) =>
            applyMaterialMeta(
              appendMaterialAttachment(current, { name: attachment.name, url: attachment.url }),
              { parseProgress: filePercent, parseUpdatedAt: io.now() },
            ),
          `上传附件 ${attachment.name}`,
        );
      }
      throwIfAborted(signal);
      await setState(io, input.materialId, docId, { parseStatus: "解析中", parseProgress: 50, parseError: "" });
      const result = await finishParsing(
        io,
        input.materialId,
        docId,
        input.wsId,
        appendSearchableText(input.note, inlineText),
        history,
        signal,
      );
      return result;
    }

    // Brief import/retry resume: skip the create and upload steps.
    docId = input.existingDocId;
    throwIfAborted(signal);
    await setState(io, input.materialId, docId, { parseStatus: "解析中", parseProgress: 50, parseError: "" });
    return await finishParsing(io, input.materialId, docId, input.wsId, "", history, signal);
  } catch (error) {
    await pendingWrites.catch(() => undefined);
    if (isAbortLike(error, signal)) {
      if (docId) {
        const freshMaterial =
          input.mode === "create" && uploadedCount === 0 && Boolean(io.deleteDoc);
        if (freshMaterial && io.deleteDoc) {
          try {
            await io.deleteDoc(docId);
            return {
              materialId: input.materialId,
              docId: null,
              status: "解析失败",
              progress: 0,
              error: PARSE_FAIL_CANCELED,
              text: "",
              canceled: true,
            };
          } catch {
            // Deletion failed: keep the material and mark it as canceled below.
          }
        }
        const failed = await setFailed(io, input.materialId, docId, PARSE_FAIL_CANCELED).catch(
          () => null,
        );
        return {
          materialId: input.materialId,
          docId,
          status: "解析失败",
          progress: 0,
          error: failed ?? PARSE_FAIL_CANCELED,
          text: "",
          canceled: true,
        };
      }
      return {
        materialId: input.materialId,
        docId: null,
        status: "解析失败",
        progress: 0,
        error: PARSE_FAIL_CANCELED,
        text: "",
        canceled: true,
      };
    }
    if (docId) {
      const reason =
        error instanceof StateConflictError
          ? PARSE_FAIL_CONFLICT
          : classifyExtractError(error, activeKind);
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
      error: classifyExtractError(error, activeKind),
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

function emptyTextReasonFor(kind: AttachmentMediaKind): string {
  if (kind === "image") return PARSE_FAIL_OCR_EMPTY;
  if (kind === "audio") return PARSE_FAIL_TRANSCRIBE_EMPTY;
  return PARSE_FAIL_NO_TEXT;
}

async function finishParsing(
  io: MaterialPipelineIo,
  materialId: string,
  docId: string,
  wsId: string,
  note: string,
  _history: string[],
  signal?: AbortSignal,
): Promise<PipelineResult> {
  void _history;
  const fresh = await io.readDoc(docId);
  const attachments = parseAttachmentsFromContent(fresh.content);
  const failures: string[] = [];
  let extracted = "";
  for (let index = 0; index < attachments.length; index += 1) {
    throwIfAborted(signal);
    const attachment = attachments[index]!;
    const progress = 50 + Math.round(((index + 1) / Math.max(attachments.length, 1)) * 40);
    io.onProgress?.(materialId, "解析中", Math.min(progress, 95));
    const kind = attachmentMediaKind(attachment.name);
    try {
      if (!attachment.id) throw new Error("missing attachment id");
      const text = await withAbortSignal(
        io.extractText(attachment.id, wsId, signal ? { signal } : undefined),
        signal,
      );
      if (!text.trim()) failures.push(emptyTextReasonFor(kind));
      else extracted = appendSearchableText(extracted, text);
    } catch (error) {
      if (isAbortLike(error, signal)) throw error;
      failures.push(classifyExtractError(error, kind));
    }
  }
  throwIfAborted(signal);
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
