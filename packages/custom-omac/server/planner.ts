import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  applyLocalBlueprintFeedback,
  blueprintSchema,
  createDraftBlueprint,
  diffBlueprintTasks,
  parseBlueprint,
  requirementOpenQuestions,
  type BlueprintTask,
  type OmacAttachment,
  type OpenQuestion,
  type WishBlueprint,
  type WishPlanRequest,
} from "../model.ts";
import type { BridgeConfig } from "./config.ts";
import { extractPdfText, imageDimensions } from "./attachment-parser.ts";

export const DEFAULT_PLANNER_TIMEOUT_MS = 30_000;
const MAX_REPAIR_ATTEMPTS = 2;
const MAX_UPLOAD_CONTEXT_BYTES = 64 * 1024;
const MAX_MATERIAL_BYTES = 2 * 1024 * 1024;
const MAX_PDF_TEXT_CHARS = 32 * 1024;
const MAX_DOMAIN_DOC_BYTES = 16 * 1024;
const MAX_DOMAIN_DOCS = 20;
const MAX_DOMAIN_CONTEXT_BYTES = 64 * 1024;
const TEXT_ATTACHMENT_MIME_TYPES = new Set(["text/plain", "text/markdown"]);
const IMAGE_ATTACHMENT_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface AttachmentContext {
  name: string;
  path: string;
  mimeType: string;
  content: string;
  truncated: boolean;
}

/** Parse summary for every uploaded material, including non-text formats. */
export interface AttachmentMaterial {
  name: string;
  path: string;
  mimeType: string;
  kind: "text" | "pdf" | "image";
  status: "parsed" | "metadata_only" | "empty" | "unsupported";
  truncated: boolean;
  content?: string;
  width?: number;
  height?: number;
}

export interface DomainDocContext {
  path: string;
  content: string;
  truncated: boolean;
}

export interface WishPlanDraft {
  blueprint: WishBlueprint;
  reply: string;
}

export interface WishPlanner {
  plan(input: WishPlanRequest): Promise<WishPlanDraft>;
}

export type PlannerErrorCode = "timeout" | "upstream" | "invalid_response" | "invalid_plan";

export class PlannerError extends Error {
  readonly code: PlannerErrorCode;

  constructor(code: PlannerErrorCode, message: string) {
    super(message);
    this.name = "PlannerError";
    this.code = code;
  }
}

const PLANNER_SYSTEM_PROMPT = `你是 OMAC 交付控制台的任务拆解规划器。根据用户的原始愿望、多轮对话历史、当前任务蓝图、引用材料、附件正文和仓库领域文档，把需求拆解为可执行、可验收的任务依赖图（DAG），并暴露需要澄清的问题和术语/ADR 冲突。

只输出一个 JSON 对象，不要输出 Markdown 代码块或任何额外文字。JSON 结构必须为：
{"blueprint":{"version":1,"wish":"原始愿望","attachments":[],"openQuestions":[],"conflicts":[],"tasks":[{"id":"TASK-1","title":"任务标题","role":"Worker","deps":[],"acceptance":["可验证的验收标准"]}]},"reply":"本轮调整的中文简要说明"}

拆解与多轮更新规则：
1. role 只能是 Planner、Orchestrator、Worker、Reviewer 之一。
2. 按可独立交付和验收的工作切片拆任务，通常 3 到 8 个，最多 20 个；不要机械地只拆成实现和评审。
3. 任务标题使用动宾结构且不超过 60 字；每个任务提供 1 到 8 条可客观验证的验收标准。每一条显式需求和约束都必须映射到至少一个任务的验收标准，或者作为明确的非目标。
4. 依赖只能引用存在的任务 ID，不能依赖自身，不能形成环。只有真实前置关系才建立依赖，可并行的工作保持独立。
5. 多轮更新以请求中的当前 blueprint 为基线：未受本轮反馈影响的任务保持 ID、标题、角色、依赖和验收标准原样；不要重编号既有任务；新增任务 ID 使用现有最大序号加 1；删除任务时清理其他任务对它的依赖。只有本轮反馈引入新的交付物时才新增任务。
6. 用户手工编辑过的任务视为权威基线，除非本轮反馈明确要求修改，否则保持不变。
7. 如果本轮只是提问、澄清或确认，不会改变任务蓝图，则返回与当前 blueprint 等价的任务列表，并在 reply 中说明原因。
8. wish 使用请求中的原始愿望，attachments 使用请求中的附件列表；不要编造未提供的附件内容。kind=repo 的附件只有仓库路径，没有文件内容，不要虚构其内容；kind=upload 的文本/Markdown 附件正文可能出现在 attachmentContents 中。
9. version 字段由服务端统一维护，可按当前基线版本填写。
10. reply 使用中文，简明说明本轮新增、修改、删除了哪些任务以及原因。
11. openQuestions 记录尚未明确且影响实现或验收的问题，每项为 {"id":"Q-1","question":"问题","blocking":true,"assumption":"默认假设","owner":"拍板人"}。只有在缺少用户决策就无法安全继续时才令 blocking=true；非阻塞问题必须给出可采用的 assumption。openQuestions 为空时返回 []。多轮更新时保留未解决问题的既有 ID；本轮反馈已回答的问题改为 blocking=false 并补充 assumption，或直接移除；新增问题 ID 使用现有最大序号加 1。
12. conflicts 对照 domainDocs（GLOSSARY.md 与 docs/adr）和需求描述检查术语或架构决策冲突，每项为 {"id":"C-1","term":"术语","conflict":"冲突说明","blocking":true,"resolution":"处理结论"}。没有证据时返回 []，不要编造冲突。blocking=true 且尚未解决的冲突必须让 resolution 保持空字符串；本轮反馈给出处理结论时填写 resolution，或把 blocking 改为 false；已有冲突保留既有 ID，新增冲突 ID 使用现有最大序号加 1。
13. attachmentContents 是已上传文本/Markdown 附件的有界正文（可能被截断）；truncated=true 时不要猜测被截断部分。没有提供正文的附件不要臆测内容。
14. domainDocs 是仓库中 GLOSSARY.md 与 docs/adr 的有界摘录，可能为空；仅作为术语和架构决策依据，不要编造未提供的文档内容。
15. requirementContext 是业务需求 Issue/PRD 的结构化输入（可能为 null）：包含需求标识 id、标题 title、Issue 正文 issueContent、PRD 文档 prdDocId/prdTitle/prdContent 以及需求已经列出的 openQuestions。提供时必须把它作为需求事实来源，结合 wish 与 feedback 拆解任务；issueContent 与 prdContent 不一致时在 reply 中指出，并把需要业务拍板的问题写入 openQuestions。requirementContext.openQuestions 中尚未解决的问题必须映射进 blueprint.openQuestions（保留 blocking，问题文本沿用），新问题的 ID 从现有最大序号加 1。
16. attachmentMaterials 汇总每个上传材料的解析状态：kind=text 的正文字段在 attachmentContents；kind=pdf 且 status=parsed 时 content 为从 PDF 文本流提取的有界正文（truncated=true 时不要猜测被截断部分）；kind=image 的 status=metadata_only 只提供 width/height 像素尺寸，没有图像文字内容；status=empty 或 unsupported 表示未提取到可用内容，不要编造其内容。`;

const plannerDraftSchema = z.object({
  blueprint: blueprintSchema,
  reply: z.string().trim().min(1).max(20_000),
});

const completionResponseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string() }),
  })).min(1),
});

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function plannerEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return /\/chat\/completions$/i.test(trimmed) ? trimmed : `${trimmed}/chat/completions`;
}

function isInsideDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function readBoundedFile(
  filePath: string,
  maxBytes: number,
): Promise<{ content: string; truncated: boolean } | null> {
  try {
    const stat = await lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
      return {
        content: buffer.subarray(0, bytesRead).toString("utf8"),
        truncated: stat.size > bytesRead,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function collectAttachmentContents(
  attachments: OmacAttachment[],
  config: BridgeConfig,
): Promise<AttachmentContext[]> {
  const uploadRoot = path.resolve(config.omacDir, "attachments");
  const contents: AttachmentContext[] = [];
  for (const attachment of attachments) {
    if (attachment.kind !== "upload") continue;
    if (!TEXT_ATTACHMENT_MIME_TYPES.has(attachment.mimeType)) continue;
    const resolved = path.resolve(config.workspaceDir, attachment.path);
    if (!isInsideDirectory(uploadRoot, resolved)) continue;
    const file = await readBoundedFile(resolved, MAX_UPLOAD_CONTEXT_BYTES);
    if (!file) continue;
    contents.push({
      name: attachment.name,
      path: attachment.path,
      mimeType: attachment.mimeType,
      content: file.content,
      truncated: file.truncated,
    });
  }
  return contents;
}

async function readBoundedBytes(
  filePath: string,
  maxBytes: number,
): Promise<{ bytes: Buffer; truncated: boolean } | null> {
  try {
    const stat = await lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(Math.min(maxBytes, stat.size));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return {
        bytes: buffer.subarray(0, bytesRead),
        truncated: stat.size > bytesRead,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function collectAttachmentMaterials(
  attachments: OmacAttachment[],
  config: BridgeConfig,
): Promise<AttachmentMaterial[]> {
  const uploadRoot = path.resolve(config.omacDir, "attachments");
  const materials: AttachmentMaterial[] = [];
  for (const attachment of attachments) {
    if (attachment.kind !== "upload") continue;
    const isText = TEXT_ATTACHMENT_MIME_TYPES.has(attachment.mimeType);
    const isPdf = attachment.mimeType === "application/pdf";
    const isImage = IMAGE_ATTACHMENT_MIME_TYPES.has(attachment.mimeType);
    if (!isText && !isPdf && !isImage) continue;
    const resolved = path.resolve(config.workspaceDir, attachment.path);
    if (!isInsideDirectory(uploadRoot, resolved)) continue;
    const file = await readBoundedBytes(resolved, MAX_MATERIAL_BYTES);
    if (!file) continue;
    const base = {
      name: attachment.name,
      path: attachment.path,
      mimeType: attachment.mimeType,
    };
    if (isText) {
      materials.push({
        ...base,
        kind: "text",
        status: "parsed",
        truncated: file.truncated,
      });
      continue;
    }
    if (isPdf) {
      const extracted = extractPdfText(file.bytes, MAX_PDF_TEXT_CHARS);
      materials.push({
        ...base,
        kind: "pdf",
        status: extracted.content ? "parsed" : "empty",
        truncated: extracted.truncated || file.truncated,
        ...(extracted.content ? { content: extracted.content } : {}),
      });
      continue;
    }
    const dimensions = imageDimensions(file.bytes, attachment.mimeType);
    materials.push({
      ...base,
      kind: "image",
      status: dimensions ? "metadata_only" : "unsupported",
      truncated: file.truncated,
      ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
    });
  }
  return materials;
}

async function collectDomainDocs(config: BridgeConfig): Promise<DomainDocContext[]> {
  const root = path.resolve(config.workspaceDir);
  const candidates: string[] = ["GLOSSARY.md"];
  const adrDir = path.join(root, "docs", "adr");
  try {
    const entries = await readdir(adrDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (candidates.length >= MAX_DOMAIN_DOCS) break;
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith(".md")) continue;
      candidates.push(path.posix.join("docs/adr", entry.name));
    }
  } catch {
    // Missing docs/adr is a valid empty context.
  }

  const docs: DomainDocContext[] = [];
  let usedBytes = 0;
  for (const relative of candidates) {
    if (docs.length >= MAX_DOMAIN_DOCS || usedBytes >= MAX_DOMAIN_CONTEXT_BYTES) break;
    const remaining = MAX_DOMAIN_CONTEXT_BYTES - usedBytes;
    const resolved = path.resolve(root, relative);
    if (!isInsideDirectory(root, resolved)) continue;
    const file = await readBoundedFile(
      resolved,
      Math.min(MAX_DOMAIN_DOC_BYTES, remaining),
    );
    if (!file) continue;
    usedBytes += Buffer.byteLength(file.content, "utf8");
    docs.push({ path: relative, content: file.content, truncated: file.truncated });
  }
  return docs;
}

async function plannerUserPayload(input: WishPlanRequest, config: BridgeConfig): Promise<string> {
  const [attachmentContents, attachmentMaterials, domainDocs] = await Promise.all([
    collectAttachmentContents(input.attachments, config),
    collectAttachmentMaterials(input.attachments, config),
    collectDomainDocs(config),
  ]);
  return JSON.stringify({
    wish: input.wish,
    feedback: input.feedback ?? null,
    blueprint: input.blueprint,
    attachments: input.attachments,
    attachmentContents,
    attachmentMaterials,
    domainDocs,
    requirementContext: input.requirementContext ?? null,
    history: input.history,
  });
}

function extractJsonObject(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("模型返回内容不是合法 JSON");
  }
}

export class OpenAiCompatibleWishPlanner implements WishPlanner {
  readonly endpoint: string;
  readonly model: string;
  readonly timeoutMs: number;
  private readonly config: BridgeConfig;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: BridgeConfig, fetchImpl?: typeof fetch) {
    if (!config.plannerBaseUrl?.trim() || !config.plannerModel?.trim()) {
      throw new Error("Planner is not configured");
    }
    this.config = config;
    this.endpoint = plannerEndpoint(config.plannerBaseUrl);
    this.model = config.plannerModel.trim();
    this.apiKey = config.plannerApiKey?.trim() || undefined;
    this.timeoutMs = config.plannerTimeoutMs ?? DEFAULT_PLANNER_TIMEOUT_MS;
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async plan(input: WishPlanRequest): Promise<WishPlanDraft> {
    const messages: ChatMessage[] = [
      { role: "system", content: PLANNER_SYSTEM_PROMPT },
      { role: "user", content: await plannerUserPayload(input, this.config) },
    ];
    let lastError = "unknown error";
    for (let attempt = 0; attempt < MAX_REPAIR_ATTEMPTS; attempt += 1) {
      const content = await this.requestCompletion(messages);
      try {
        const parsed = plannerDraftSchema.parse(extractJsonObject(content));
        return { blueprint: parseBlueprint(parsed.blueprint), reply: parsed.reply };
      } catch (error) {
        lastError = errorMessage(error);
        if (attempt + 1 < MAX_REPAIR_ATTEMPTS) {
          messages.push({ role: "assistant", content: content.slice(0, 8_000) });
          messages.push({
            role: "user",
            content: `上一次输出无效：${lastError}。请只返回修正后的合法 JSON 对象，不要输出其他内容。`,
          });
        }
      }
    }
    throw new PlannerError("invalid_plan", `Planner 返回的蓝图无效：${lastError}`);
  }

  private async requestCompletion(messages: ChatMessage[]): Promise<string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: this.model,
            messages,
            temperature: 0.2,
            stream: false,
          }),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          throw new PlannerError("timeout", `Planner 请求超过 ${this.timeoutMs}ms 已中止`);
        }
        throw new PlannerError("upstream", `Planner 请求失败：${errorMessage(error)}`);
      }
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        if (controller.signal.aborted) {
          throw new PlannerError("timeout", `Planner 请求超过 ${this.timeoutMs}ms 已中止`);
        }
        throw new PlannerError("upstream", `Planner 响应读取失败：${errorMessage(error)}`);
      }
      if (!response.ok) {
        const detail = text.trim().slice(0, 300);
        throw new PlannerError(
          "upstream",
          `Planner 请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ""}`,
        );
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new PlannerError("invalid_response", "Planner 响应不是合法 JSON");
      }
      const completion = completionResponseSchema.safeParse(payload);
      if (!completion.success) {
        throw new PlannerError("invalid_response", "Planner 响应缺少消息内容");
      }
      return completion.data.choices[0]!.message.content;
    } finally {
      clearTimeout(timer);
    }
  }
}

const MAX_LOCAL_ATTACHMENT_SECTIONS = 12;

interface LocalAttachmentSection {
  attachmentName: string;
  heading: string;
}

/** Extracts Markdown headings (prefer `##`, then `###`) without external parsing. */
function markdownHeadings(content: string): string[] {
  const levelTwo: string[] = [];
  const levelThree: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw.trim());
    if (!match) continue;
    const level = match[1]!.length;
    const text = match[2]!.trim().slice(0, 120);
    if (!text) continue;
    if (level === 2) levelTwo.push(text);
    else if (level === 3) levelThree.push(text);
  }
  return levelTwo.length > 0 ? levelTwo : levelThree;
}

/** Falls back to numbered section lines when the document has no Markdown headings. */
function textSectionHeadings(content: string): string[] {
  const headings = markdownHeadings(content);
  if (headings.length > 0) return headings;
  const numbered: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.length > 60) continue;
    if (!/^(?:第\s*[0-9一二三四五六七八九十百]+\s*[章节步部分]|[0-9]+(?:\.[0-9]+)*[、.．)]\s*\S)/.test(line)) {
      continue;
    }
    numbered.push(line.slice(0, 120));
  }
  return numbered;
}

async function localAttachmentSections(
  attachments: OmacAttachment[],
  config: BridgeConfig | undefined,
): Promise<LocalAttachmentSection[]> {
  if (!config) return [];
  const uploads = attachments.filter(
    (attachment): attachment is Extract<OmacAttachment, { kind: "upload" }> =>
      attachment.kind === "upload",
  );
  if (uploads.length === 0) return [];
  const [contents, materials] = await Promise.all([
    collectAttachmentContents(attachments, config),
    collectAttachmentMaterials(attachments, config),
  ]);
  const textByAttachment = new Map(contents.map((item) => [item.name, item.content]));
  const pdfByAttachment = new Map(
    materials
      .filter((item) => item.kind === "pdf" && item.content)
      .map((item) => [item.name, item.content!]),
  );
  const uploadRoot = path.resolve(config.omacDir, "attachments");
  const sections: LocalAttachmentSection[] = [];
  const seen = new Set<string>();
  for (const upload of uploads) {
    const resolved = path.resolve(config.workspaceDir, upload.path);
    if (!isInsideDirectory(uploadRoot, resolved)) continue;
    const content = textByAttachment.get(upload.name) ?? pdfByAttachment.get(upload.name) ?? "";
    const headings = content ? textSectionHeadings(content) : [];
    const candidates = headings.length > 0 ? headings : [upload.name];
    for (const heading of candidates) {
      const key = `${upload.name}\u0000${heading.toLocaleLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sections.push({ attachmentName: upload.name, heading });
      if (sections.length >= MAX_LOCAL_ATTACHMENT_SECTIONS) return sections;
    }
  }
  return sections;
}

function localAttachmentBlueprint(
  wish: string,
  attachments: OmacAttachment[],
  sections: LocalAttachmentSection[],
  openQuestions: OpenQuestion[],
): WishBlueprint {
  const base = createDraftBlueprint(wish, attachments, openQuestions);
  if (sections.length === 0) return base;
  const workers: BlueprintTask[] = sections.map((section, index) => ({
    id: `TASK-${index + 1}`,
    title: `梳理并落实「${section.heading}」`.slice(0, 240),
    role: "Worker",
    deps: [],
    acceptance: [
      `覆盖附件《${section.attachmentName}》中「${section.heading}」的内容`
        .slice(0, 1000),
    ],
  }));
  const reviewer: BlueprintTask = {
    id: `TASK-${workers.length + 1}`,
    title: "验证交付证据",
    role: "Reviewer",
    deps: workers.map((task) => task.id),
    acceptance: [
      "核对附件内容与任务交付范围一致",
      "确认变更没有引入已知回归",
    ],
  };
  return { ...base, tasks: [...workers, reviewer] };
}

export class LocalWishPlanner implements WishPlanner {
  private readonly config?: BridgeConfig;

  constructor(config?: BridgeConfig) {
    this.config = config;
  }

  async plan(input: WishPlanRequest): Promise<WishPlanDraft> {
    if (!input.blueprint || input.blueprint.tasks.length === 0) {
      const sections = await localAttachmentSections(input.attachments, this.config);
      const blueprint = localAttachmentBlueprint(
        input.wish,
        input.attachments,
        sections,
        requirementOpenQuestions(input.requirementContext),
      );
      const attachmentNames = new Set(sections.map((section) => section.attachmentName));
      return {
        blueprint,
        reply: sections.length > 0
          ? `未配置拆解模型，已读取 ${attachmentNames.size} 个上传附件并按内容生成 ${blueprint.tasks.length} 个任务。`
          : `未配置拆解模型，已按本地基线生成 ${blueprint.tasks.length} 个任务。`,
      };
    }
    const next = applyLocalBlueprintFeedback(input.blueprint, input.feedback ?? "");
    const changes = diffBlueprintTasks(input.blueprint.tasks, next.tasks);
    const parts: string[] = [];
    if (changes.added.length > 0) parts.push(`新增 ${changes.added.join("、")}`);
    if (changes.updated.length > 0) parts.push(`更新 ${changes.updated.join("、")}`);
    if (changes.removed.length > 0) parts.push(`删除 ${changes.removed.join("、")}`);
    return {
      blueprint: {
        ...next,
        wish: input.wish,
        attachments: input.attachments,
      },
      reply: parts.length > 0
        ? `未配置拆解模型，已按本地基线刷新任务蓝图：${parts.join("；")}。`
        : "未配置拆解模型，本轮没有识别到需要更新的任务约束。",
    };
  }
}

export function isPlannerConfigured(config: BridgeConfig): boolean {
  return Boolean(config.plannerBaseUrl?.trim() && config.plannerModel?.trim());
}

export function createPlanner(
  config: BridgeConfig,
  fetchImpl?: typeof fetch,
): WishPlanner | undefined {
  if (!isPlannerConfigured(config)) return undefined;
  return new OpenAiCompatibleWishPlanner(config, fetchImpl);
}
