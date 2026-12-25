import type {
  KnowledgeBaseCategory,
  KnowledgeBaseEntry,
  KnowledgeBaseMaterial,
  ProjectKnowledgeBase,
  ResearchStageDoc,
} from "./model";
import { isOpenQuestion, materialDisplayName, nextKnowledgeId, openQuestions, splitIdField } from "./model";
import type { IssueProperty } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import { buildOutlineCoverage, type OutlineCoverage } from "./gap-model";
import { hasRequirementProperties, requirementStateOf } from "./requirement-model";

/**
 * MULT-108 pure model for the research workbench's 调研成稿 / 会议纪要 generation.
 * Research outputs are formal deliverables owned by the research workbench:
 * they persist as `03 阶段文档` docs (categories 调研成稿 / 会议纪要) through the
 * existing doc API, carry MAT-* source citations and keep human-confirmed
 * knowledge writebacks through the existing knowledge-entry endpoint.
 */

export const DELIVERABLE_TEMPLATE_KEYS = ["research_report", "meeting_summary"] as const;
export type DeliverableTemplateKey = (typeof DELIVERABLE_TEMPLATE_KEYS)[number];

export const DELIVERABLE_STATUSES = ["AI 草稿", "待审", "已定稿"] as const;
export type DeliverableStatus = (typeof DELIVERABLE_STATUSES)[number];

export const DELIVERABLE_SCOPES = ["内部", "对外"] as const;
export type DeliverableScope = (typeof DELIVERABLE_SCOPES)[number];

export const DELIVERABLE_LENGTHS = ["简短", "中等", "详细"] as const;
export type DeliverableLength = (typeof DELIVERABLE_LENGTHS)[number];

export const DELIVERABLE_DOC_CATEGORIES = ["调研成稿", "会议纪要"] as const;
export type DeliverableDocCategory = (typeof DELIVERABLE_DOC_CATEGORIES)[number];

export const RESEARCH_DELIVERABLE_STAGE_IDS = {
  research_report: "research.report",
  meeting_summary: "research.meeting",
} as const;

export interface DeliverableTemplate {
  key: DeliverableTemplateKey;
  label: string;
  shortLabel: string;
  docType: DeliverableDocCategory;
  description: string;
  defaultAudience: string;
  defaultPurpose: string;
  defaultScope: DeliverableScope;
  defaultLength: DeliverableLength;
  outline: readonly string[];
}

export const DELIVERABLE_TEMPLATES: readonly DeliverableTemplate[] = [
  {
    key: "research_report",
    label: "调研成稿 / 调研报告",
    shortLabel: "调研成稿",
    docType: "调研成稿",
    description: "基于项目 01 原始素材（MAT-*）、02 业务知识与候选需求生成正式调研报告或访谈成稿。",
    defaultAudience: "项目组 / 业务方",
    defaultPurpose: "沉淀调研发现、规则与待确认问题",
    defaultScope: "内部",
    defaultLength: "详细",
    outline: [
      "一、调研背景与范围",
      "二、素材与访谈概览",
      "三、关键发现",
      "四、业务规则与流程现状",
      "五、待确认问题",
      "六、结论与建议",
    ],
  },
  {
    key: "meeting_summary",
    label: "会议纪要 / 会议总结",
    shortLabel: "会议纪要",
    docType: "会议纪要",
    description: "基于选定的会议或访谈素材生成结构化会议纪要（议题、结论、决议、待办与责任人、待确认问题）与会议总结。",
    defaultAudience: "参会人 / 项目组",
    defaultPurpose: "固化会议结论、决议与待办",
    defaultScope: "内部",
    defaultLength: "中等",
    outline: [
      "一、会议/访谈基本信息",
      "二、议题与讨论要点",
      "三、结论与决议",
      "四、待办与责任人",
      "五、待确认问题",
      "六、会议总结",
    ],
  },
];

export function deliverableTemplate(key: DeliverableTemplateKey): DeliverableTemplate {
  return DELIVERABLE_TEMPLATES.find((entry) => entry.key === key) ?? DELIVERABLE_TEMPLATES[0]!;
}

export function isDeliverableDocCategory(category: string): boolean {
  return (DELIVERABLE_DOC_CATEGORIES as readonly string[]).includes(category.trim());
}

export interface DeliverableParams {
  audience: string;
  purpose: string;
  scope: DeliverableScope;
  length: DeliverableLength;
  instruction: string;
  relatedRequirements: string[];
  materialIds: string[];
}

export function defaultDeliverableParams(
  key: DeliverableTemplateKey,
  overrides: Partial<DeliverableParams> = {},
): DeliverableParams {
  const template = deliverableTemplate(key);
  return {
    audience: template.defaultAudience,
    purpose: template.defaultPurpose,
    scope: template.defaultScope,
    length: template.defaultLength,
    instruction: "",
    relatedRequirements: [],
    materialIds: [],
    ...overrides,
  };
}

export function validateDeliverableParams(params: DeliverableParams): string[] {
  const problems: string[] = [];
  if (!params.audience.trim()) problems.push("请填写受众。");
  if (!params.purpose.trim()) problems.push("请填写用途。");
  if (!(DELIVERABLE_SCOPES as readonly string[]).includes(params.scope)) {
    problems.push("可见范围需为内部或对外。");
  }
  if (!(DELIVERABLE_LENGTHS as readonly string[]).includes(params.length)) {
    problems.push("篇幅需为简短、中等或详细。");
  }
  return problems;
}

export interface DeliverableSource {
  kind: "material" | "knowledge" | "open_question";
  id: string;
  title: string;
  status: string;
  confirmed: boolean;
  ref: string;
  docId?: string | null;
  revision?: number | null;
  body?: string;
  relatedRequirements?: readonly string[];
}

export interface DeliverableContext {
  projectName: string;
  template: DeliverableTemplate;
  params: DeliverableParams;
  materials: DeliverableSource[];
  knowledge: DeliverableSource[];
  openQuestions: DeliverableSource[];
  gaps: string[];
}

function upperSet(values: readonly string[]): Set<string> {
  return new Set(
    values
      .map((value) => value.trim().toUpperCase())
      .filter((value) => value !== "" && value !== "无"),
  );
}

function matchesRelated(related: readonly string[], wanted: Set<string>): boolean {
  if (wanted.size === 0) return true;
  return related.some((entry) => wanted.has(entry.trim().toUpperCase()));
}

function materialSource(material: KnowledgeBaseMaterial): DeliverableSource {
  const name = materialDisplayName(material);
  const ref = material.materialId
    ? material.revision !== null
      ? `${material.materialId}@${material.revision}`
      : material.materialId
    : material.docId ?? name;
  return {
    kind: "material",
    id: material.materialId || material.docId || name,
    title: name,
    status: material.status || "待处理",
    confirmed: true,
    ref,
    docId: material.docId,
    revision: material.revision,
    body: material.searchableText,
    relatedRequirements: material.relatedRequirements,
  };
}

function entrySource(entry: KnowledgeBaseEntry, kind: "knowledge" | "open_question"): DeliverableSource {
  return {
    kind,
    id: entry.id,
    title: entry.title,
    status: entry.status || "待确认",
    confirmed: entry.status === "已确认",
    ref: entry.id,
    body: entry.content,
  };
}

/**
 * Bounds the generation context to the selected materials and knowledge
 * relevant to them. Missing selections/linked knowledge are surfaced as gaps
 * so the draft never pretends to have evidence it lacks.
 */
export function assembleDeliverableContext(input: {
  projectName: string;
  catalog: ProjectKnowledgeBase | null;
  templateKey: DeliverableTemplateKey;
  params: DeliverableParams;
}): DeliverableContext {
  const template = deliverableTemplate(input.templateKey);
  const wanted = upperSet(input.params.relatedRequirements);
  const selectedIds = upperSet(input.params.materialIds);
  const gaps: string[] = [];

  const allMaterials = input.catalog?.materials ?? [];
  let scopedMaterials = allMaterials;
  if (selectedIds.size > 0) {
    scopedMaterials = allMaterials.filter((material) =>
      selectedIds.has(material.materialId.trim().toUpperCase()),
    );
    for (const id of selectedIds) {
      const found = allMaterials.some((material) => material.materialId.trim().toUpperCase() === id);
      if (!found) gaps.push(`关联素材未找到：${id}`);
    }
  }

  const materials = scopedMaterials
    .filter((material) => wanted.size === 0 || matchesRelated(material.relatedRequirements, wanted))
    .slice(0, 10)
    .map(materialSource);
  if (materials.length === 0) {
    gaps.push("未找到可引用的原始素材（MAT-*）");
  }
  if (materials.length > 0 && !materials.some((material) => (material.body ?? "").trim().length > 0)) {
    gaps.push("所选素材缺少可检索文本，无法提取事实");
  }

  const materialIds = new Set(materials.map((material) => material.id.trim().toUpperCase()));
  const entries = (input.catalog?.knowledge ?? []).flatMap((category) => category.entries);
  const nonOq = entries
    .filter((entry) => !isOpenQuestion(entry) && entry.status !== "已废弃")
    .filter((entry) => {
      if (wanted.size === 0 && materialIds.size === 0) return true;
      if (wanted.size > 0 && matchesRelated(entry.relatedRequirements, wanted)) return true;
      const src = entry.source.toUpperCase();
      for (const id of materialIds) {
        if (entry.sourceMaterialIds.some((item) => item.trim().toUpperCase() === id) || src.includes(id)) {
          return true;
        }
      }
      return false;
    })
    .sort((left, right) => {
      const l = left.status === "已确认" ? 0 : 1;
      const r = right.status === "已确认" ? 0 : 1;
      if (l !== r) return l - r;
      return left.id.localeCompare(right.id);
    })
    .slice(0, 14);
  const knowledge = nonOq.map((entry) => entrySource(entry, "knowledge"));

  const oqs = openQuestions(input.catalog)
    .filter((entry) => {
      if (wanted.size === 0 && materialIds.size === 0) return true;
      if (wanted.size > 0 && matchesRelated(entry.relatedRequirements, wanted)) return true;
      const src = entry.source.toUpperCase();
      for (const id of materialIds) {
        if (entry.sourceMaterialIds.some((item) => item.trim().toUpperCase() === id) || src.includes(id)) {
          return true;
        }
      }
      return false;
    })
    .slice(0, 10);
  const openQuestionSources = oqs.map((entry) => entrySource(entry, "open_question"));

  if (knowledge.length === 0 && openQuestionSources.length === 0) {
    gaps.push("项目知识库缺少可引用的业务知识与 OQ");
  }

  return {
    projectName: input.projectName,
    template,
    params: input.params,
    materials,
    knowledge,
    openQuestions: openQuestionSources,
    gaps,
  };
}

export function deliverablePendingSources(context: DeliverableContext): DeliverableSource[] {
  return [...context.materials, ...context.knowledge, ...context.openQuestions].filter((s) => !s.confirmed);
}

export function buildDeliverableDocTitle(template: DeliverableTemplate, projectName: string): string {
  return `${template.shortLabel} - ${projectName.trim() || "项目"}`;
}

export function deliverableDocBody(content: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  if (!match || match.index === undefined) return normalized.trim();
  return normalized.slice(match.index + match[0].length).trim();
}

function parseHeaderFields(header: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const rawLine of header.replace(/\r\n?/g, "\n").split("\n")) {
    const match = /^\s*-\s*([^：:]+?)\s*[：:]\s*(.*)$/.exec(rawLine);
    if (!match) continue;
    const key = match[1]!.trim();
    const value = match[2]!.trim();
    if (key && fields[key] === undefined) fields[key] = value;
  }
  return fields;
}

function fieldOf(fields: Record<string, string>, ...names: string[]): string {
  for (const name of names) {
    const value = fields[name];
    if (value !== undefined && value.trim() !== "") return value.trim();
  }
  return "";
}

function splitRefList(value: string): string[] {
  return splitIdField(value).filter((entry) => entry !== "无");
}

function joinRefList(values: readonly string[]): string {
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  return cleaned.length > 0 ? [...new Set(cleaned)].join("、") : "无";
}

function normalizeDeliverableStatus(value: string): DeliverableStatus | null {
  for (const status of DELIVERABLE_STATUSES) {
    if (value === status || value.startsWith(`${status} `) || value.startsWith(`${status}·`)) {
      return status;
    }
  }
  return null;
}

export interface DeliverableDocMeta {
  project: string;
  docType: string;
  template: string;
  materialIds: string[];
  materialRevisions: string[];
  sourceKnowledgeIds: string[];
  relatedRequirements: string[];
  status: DeliverableStatus;
  versionNote: string;
  audience: string;
  purpose: string;
  scope: string;
  generationMethod: string;
  body: string;
}

export function parseDeliverableDocMeta(content: string): DeliverableDocMeta {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  const header = match && match.index !== undefined ? normalized.slice(0, match.index) : normalized;
  const fields = parseHeaderFields(header);
  const versionNote = fieldOf(fields, "状态/版本说明", "版本", "版本说明");
  const explicitStatus = normalizeDeliverableStatus(fieldOf(fields, "文档状态"));
  const status = explicitStatus ?? normalizeDeliverableStatus(versionNote) ?? "AI 草稿";
  const scopeRaw = fieldOf(fields, "可见范围", "范围");
  const scope = scopeRaw.includes("对外") ? "对外" : scopeRaw || "内部";
  const docType = fieldOf(fields, "文档类型");
  return {
    project: fieldOf(fields, "项目"),
    docType: docType || "调研成稿",
    template: fieldOf(fields, "文档模板") || (docType.includes("会议") ? "会议纪要 / 会议总结" : "调研成稿 / 调研报告"),
    materialIds: splitRefList(fieldOf(fields, "关联素材", "依据素材")),
    materialRevisions: splitRefList(fieldOf(fields, "素材来源版本", "来源版本")),
    sourceKnowledgeIds: splitRefList(fieldOf(fields, "来源知识条目")),
    relatedRequirements: splitRefList(fieldOf(fields, "关联需求")),
    status,
    versionNote,
    audience: fieldOf(fields, "受众"),
    purpose: fieldOf(fields, "用途"),
    scope,
    generationMethod: fieldOf(fields, "生成方式"),
    body: deliverableDocBody(normalized),
  };
}

export function buildDeliverableDocContent(input: {
  projectName: string;
  template: DeliverableTemplate;
  params: DeliverableParams;
  context: DeliverableContext;
  body: string;
  status: DeliverableStatus;
  generationMethod?: string;
}): string {
  const related =
    input.params.relatedRequirements.length > 0
      ? input.params.relatedRequirements
      : Array.from(
          new Set(
            input.context.materials.flatMap((source) => source.relatedRequirements ?? []),
          ),
        );
  const materialIds = input.context.materials.map((source) => source.id);
  const materialRevisions = input.context.materials.map((source) => source.ref);
  const knowledgeIds = [
    ...input.context.knowledge.map((source) => source.id),
    ...input.context.openQuestions.map((source) => source.id),
  ];
  const lines = [
    `- 项目：${input.projectName.trim()}`,
    `- 关联需求：${joinRefList(related)}`,
    `- 文档类型：${input.template.docType}`,
    `- 状态/版本说明：${input.status} · v1`,
    `- 来源知识条目：${joinRefList(knowledgeIds)}`,
    `- 关联素材：${joinRefList(materialIds)}`,
    `- 素材来源版本：${joinRefList(materialRevisions)}`,
    `- 文档模板：${input.template.label}`,
    `- 受众：${input.params.audience.trim()}`,
    `- 用途：${input.params.purpose.trim()}`,
    `- 可见范围：${input.params.scope}`,
    `- 文档状态：${input.status}`,
    "- 生成方式：" + (input.generationMethod?.trim() || "AI 对话生成"),
    "",
    "## 正文",
    "",
    input.body.trim() || "<!-- 填写文档正文 -->",
    "",
  ];
  return lines.join("\n");
}

function replaceHeaderField(content: string, field: string, value: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const prefix = new RegExp(`^\\s*-\\s*${field}\\s*[：:]`);
  const index = lines.findIndex((line) => prefix.test(line));
  const nextLine = `- ${field}：${value}`;
  if (index >= 0) {
    lines[index] = nextLine;
    return lines.join("\n");
  }
  return `${nextLine}\n${normalized}`;
}

export function setDeliverableStatus(content: string, status: DeliverableStatus): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const meta = parseDeliverableDocMeta(normalized);
  const rest = meta.versionNote.replace(/^(AI 草稿|待审|已定稿)\s*(?:·\s*)?/, "").trim();
  const nextVersion = rest ? `${status} · ${rest}` : `${status} · v1`;
  let next = replaceHeaderField(normalized, "状态/版本说明", nextVersion);
  next = replaceHeaderField(next, "文档状态", status);
  return next;
}

export function replaceDeliverableBody(content: string, body: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  const trimmed = body.trim() || "<!-- 填写文档正文 -->";
  if (!match || match.index === undefined) {
    return `${normalized.trimEnd()}\n\n## 正文\n\n${trimmed}\n`;
  }
  const header = normalized.slice(0, match.index + match[0].length).trimEnd();
  return `${header}\n\n${trimmed}\n`;
}

export interface DeliverableDiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

export function deliverableDiffLines(previous: string, next: string): DeliverableDiffLine[] {
  const left = previous.replace(/\r\n?/g, "\n").split("\n");
  const right = next.replace(/\r\n?/g, "\n").split("\n");
  const rows = left.length;
  const cols = right.length;
  const table: number[][] = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i]![j] =
        left[i] === right[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const result: DeliverableDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (left[i] === right[j]) {
      result.push({ kind: "same", text: left[i]! });
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      result.push({ kind: "remove", text: left[i]! });
      i += 1;
    } else {
      result.push({ kind: "add", text: right[j]! });
      j += 1;
    }
  }
  while (i < rows) {
    result.push({ kind: "remove", text: left[i]! });
    i += 1;
  }
  while (j < cols) {
    result.push({ kind: "add", text: right[j]! });
    j += 1;
  }
  return result;
}

function sourceBullet(source: DeliverableSource): string {
  const suffix = source.confirmed ? "" : "，待确认";
  const body = (source.body ?? "").trim().replace(/\s+/g, " ");
  const excerpt = body.length > 120 ? `${body.slice(0, 120)}…` : body;
  return `- ${source.id} ${source.title}${excerpt ? `：${excerpt}` : ""}（来源：${source.ref}${suffix}）`;
}

function firstCitation(context: DeliverableContext): string {
  const candidate = context.materials[0] ?? context.knowledge[0] ?? context.openQuestions[0] ?? null;
  if (!candidate) return "（待补充：请补充可引用依据）";
  return `（来源：${candidate.ref}）`;
}

export function buildLocalDeliverableOutline(context: DeliverableContext): string {
  const template = context.template;
  const lines = [
    `# ${template.label}`,
    `- 受众：${context.params.audience}`,
    `- 用途：${context.params.purpose}`,
    `- 可见范围：${context.params.scope}`,
    `- 篇幅：${context.params.length}`,
    "",
  ];
  template.outline.forEach((heading, index) => {
    lines.push(`${index + 1}. ${heading}`);
  });
  return lines.join("\n");
}

/**
 * Deterministic offline body draft from the assembled context. It only cites
 * given MAT-* and knowledge IDs, marks unconfirmed knowledge/OQ with 待确认 and
 * leaves missing facts as explicit 待补充 prompts.
 */
export function buildLocalDeliverableBody(context: DeliverableContext, outline?: string): string {
  const template = context.template;
  const headings = (outline ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .map((line) => line.replace(/^#{1,3}\s+/, "").replace(/^\d+[.、]\s*/, "").trim())
    .filter((line) => line && !line.startsWith("- ") && line !== template.label);
  const sections = headings.length > 0 ? headings : [...template.outline];
  const materialLines = context.materials.map(sourceBullet);
  const knowledgeLines = context.knowledge.map(sourceBullet);
  const oqLines = context.openQuestions.map(
    (source) => `- ${source.id} ${source.title}（待确认，来源：${source.ref}）`,
  );
  const fallback = firstCitation(context);

  const sectionBody = (heading: string): string[] => {
    if (heading.includes("背景") || heading.includes("基本信息")) {
      const lines = [
        `- 项目：${context.projectName}`,
        `- 模板：${template.label}`,
        `- 受众：${context.params.audience}；用途：${context.params.purpose}；可见范围：${context.params.scope}`,
      ];
      if (materialLines.length > 0) lines.push(...materialLines);
      if (lines.length <= 3) lines.push(`- 依据：${fallback}`);
      return lines;
    }
    if (heading.includes("素材") || heading.includes("访谈概览")) {
      return materialLines.length > 0
        ? materialLines
        : [`- （待补充：尚未选择可引用的 MAT-* 素材）${fallback}`];
    }
    if (heading.includes("关键发现") || heading.includes("议题与讨论要点")) {
      const lines = [...knowledgeLines];
      if (lines.length === 0) lines.push(`- （待补充：尚无已整理的业务知识可直接引用）${fallback}`);
      return lines;
    }
    if (heading.includes("规则") || heading.includes("流程") || heading.includes("结论与决议")) {
      const lines = [...knowledgeLines];
      if (heading.includes("结论")) {
        lines.push("- （待补充：结论与决议须由会议/访谈参与人确认，不得编造）");
      }
      if (lines.length === 0) lines.push(`- （待补充：规则与流程待人工确认）${fallback}`);
      return lines;
    }
    if (heading.includes("待办")) {
      return ["- （待补充：待办事项、责任人与截止时间；缺少来源信息时留空）"];
    }
    if (heading.includes("待确认问题")) {
      const lines = [...oqLines];
      if (lines.length === 0) lines.push("- 暂无已知待确认问题（如访谈中存在未定事项，请补充并标注待确认）");
      lines.push(`- 依据：${fallback}`);
      return lines;
    }
    if (heading.includes("会议总结")) {
      return [
        "- （待补充：会议结论摘要、关键决议与下一步计划，由人工确认后定稿）",
        `- 依据：${fallback}`,
      ];
    }
    if (heading.includes("结论与建议")) {
      return [
        "- （待补充：基于调研事实的结论与建议，由人工确认后定稿）",
        `- 依据：${fallback}`,
      ];
    }
    return [`- （待补充：${heading}）${fallback}`];
  };

  const parts: string[] = [];
  for (const heading of sections) {
    parts.push(`## ${heading}`, "", ...sectionBody(heading), "");
  }
  return parts.join("\n").trim();
}

export type DeliverableCheckIssueKind =
  | "missing_sources"
  | "unknown_source"
  | "unconfirmed_item"
  | "sensitive_info";

export interface DeliverableCheckIssue {
  kind: DeliverableCheckIssueKind;
  severity: "warning" | "info";
  message: string;
}

export interface DeliverableCheckResult {
  ok: boolean;
  issues: DeliverableCheckIssue[];
  citedSources: string[];
}

const CITATION_PATTERN = /(?:来源|依据)[：:]\s*([^）)\n；;]+)/g;
const ID_LIKE_PATTERN = /^[A-Z]{2,4}-\d+(?:@\d+)?$/i;

export function extractDeliverableCitations(body: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(CITATION_PATTERN)) {
    const raw = match[1] ?? "";
    for (const token of raw.split(/[、,，\s]+/)) {
      const trimmed = token.replace(/[，,。.；;]+$/g, "").trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

export function checkDeliverableDocument(input: {
  meta: DeliverableDocMeta;
  content?: string;
  catalog?: ProjectKnowledgeBase | null;
  context?: DeliverableContext | null;
}): DeliverableCheckResult {
  const { meta } = input;
  const body = deliverableDocBody(input.content ?? meta.body);
  const issues: DeliverableCheckIssue[] = [];
  const citedSources = extractDeliverableCitations(body);

  const known = new Set<string>();
  for (const id of [
    ...meta.materialIds,
    ...meta.materialRevisions,
    ...meta.sourceKnowledgeIds,
    ...meta.relatedRequirements,
  ]) {
    if (id.trim()) known.add(id.trim().toUpperCase());
  }
  if (input.context) {
    for (const source of [...input.context.materials, ...input.context.knowledge, ...input.context.openQuestions]) {
      known.add(source.id.toUpperCase());
      known.add(source.ref.toUpperCase());
    }
  }
  if (input.catalog) {
    for (const material of input.catalog.materials) {
      known.add(material.materialId.toUpperCase());
      if (material.revision !== null) known.add(`${material.materialId}@${material.revision}`.toUpperCase());
    }
    for (const category of input.catalog.knowledge) {
      for (const entry of category.entries) known.add(entry.id.toUpperCase());
      for (const doc of category.documents) {
        known.add(`${doc.id}@${doc.revision}`.toUpperCase());
      }
    }
  }

  const hasSources = meta.materialIds.length > 0 || meta.sourceKnowledgeIds.length > 0 || meta.relatedRequirements.length > 0;
  if (!hasSources || citedSources.length === 0) {
    issues.push({
      kind: "missing_sources",
      severity: "warning",
      message: hasSources
        ? "正文缺少来源引用，请为关键事实补充（来源：MAT-* / 知识条目 ID）。"
        : "文档没有可引用的素材、知识或关联需求来源，请先补充依据，不得编造事实。",
    });
  }
  for (const cited of citedSources) {
    const normalized = cited.replace(/@v?\d+$/i, "");
    if (!ID_LIKE_PATTERN.test(normalized)) continue;
    if (!known.has(cited.toUpperCase()) && !known.has(normalized.toUpperCase())) {
      issues.push({ kind: "unknown_source", severity: "warning", message: `引用了未知来源：${cited}` });
    }
  }

  const pendingIds = new Set<string>();
  if (input.context) {
    for (const source of deliverablePendingSources(input.context)) pendingIds.add(source.id.toUpperCase());
  }
  if (input.catalog) {
    for (const category of input.catalog.knowledge) {
      for (const entry of category.entries) {
        if (entry.status === "已确认" || entry.status === "已废弃") continue;
        const id = entry.id.toUpperCase();
        const cited =
          meta.sourceKnowledgeIds.some((value) => value.toUpperCase() === id) ||
          citedSources.some((value) => value.toUpperCase().replace(/@v?\d+$/i, "") === id) ||
          body.toUpperCase().includes(id);
        if (cited) pendingIds.add(id);
      }
    }
  }
  if (pendingIds.size > 0 && !body.includes("待确认")) {
    issues.push({
      kind: "unconfirmed_item",
      severity: "warning",
      message: "存在未确认知识或未决 OQ，正文未标注「待确认」，不得写成结论。",
    });
  }
  for (const id of pendingIds) {
    const lines = body.split("\n").filter((line) => line.toUpperCase().includes(id));
    if (lines.length > 0 && !lines.some((line) => line.includes("待确认"))) {
      issues.push({ kind: "unconfirmed_item", severity: "warning", message: `${id} 引用未标注「待确认」。` });
    }
  }

  const sensitiveHits = new Set<string>();
  for (const match of body.matchAll(/\bMULT-\d+\b/gi)) sensitiveHits.add(match[0]);
  for (const keyword of ["内部风险", "内部评论", "内部人员"]) {
    if (body.includes(keyword)) sensitiveHits.add(keyword);
  }
  if (sensitiveHits.size > 0) {
    const list = [...sensitiveHits].join("、");
    if (meta.scope === "对外") {
      issues.push({
        kind: "sensitive_info",
        severity: "warning",
        message: `对外版本疑似包含内部敏感信息：${list}，定稿前请脱敏或确认。`,
      });
    } else {
      issues.push({
        kind: "sensitive_info",
        severity: "info",
        message: `内部版保留内部信息：${list}；对外版需脱敏。`,
      });
    }
  }

  return { ok: issues.every((issue) => issue.severity !== "warning"), issues, citedSources };
}

export function buildDeliverableAssistantMessage(input: {
  mode: "outline" | "body" | "revise";
  context: DeliverableContext;
  outline?: string;
  body?: string;
  instruction?: string;
}): string {
  const { context } = input;
  const lines: string[] = [
    `【任务】在调研工作台为项目「${context.projectName}」生成「${context.template.label}」。`,
    `【参数】受众：${context.params.audience}；用途：${context.params.purpose}；可见范围：${context.params.scope}；篇幅：${context.params.length}。`,
  ];
  if (context.params.instruction.trim()) {
    lines.push(`【补充指令】${context.params.instruction.trim()}`);
  }
  if (context.params.relatedRequirements.length > 0) {
    lines.push(`【关联需求】${context.params.relatedRequirements.join("、")}`);
  }
  lines.push("", "【依据素材】");
  if (context.materials.length === 0) {
    lines.push("暂无原始素材。");
  } else {
    for (const source of context.materials) {
      lines.push(sourceBullet(source));
      const excerpt = (source.body ?? "").trim().slice(0, 600);
      if (excerpt) lines.push(`  原文摘录：${excerpt}`);
    }
  }
  if (context.knowledge.length > 0) {
    lines.push("", "【业务知识】");
    for (const source of context.knowledge) lines.push(sourceBullet(source));
  }
  if (context.openQuestions.length > 0) {
    lines.push("", "【未决 OQ】");
    for (const source of context.openQuestions) {
      lines.push(`- ${source.id} ${source.title}（待确认，来源：${source.ref}）`);
    }
  }
  if (context.gaps.length > 0) {
    lines.push("", `【已知缺口】${context.gaps.join("；")}`);
  }
  lines.push(
    "",
    "【约束】",
    "- 只使用以上依据，不编造数据、指标、人名、日期或结论；缺少信息时写「（待补充：需要确认的具体事实）」。",
    "- 未确认知识或未决 OQ 必须标注「待确认」，不得写成已确认结论。",
    "- 关键事实后标注来源，例如（来源：MAT-001）或（来源：BR-001）；只能引用以上出现过的编号。",
    "- 如发现待回写的新规则、术语或流程建议，单独写在「建议补充的业务知识」小节中，例如「- 建议补充业务规则：…（来源：MAT-001）」。",
    "- 不输出 HTML 注释或流程标记。",
    "",
  );
  if (input.mode === "outline") {
    lines.push("【输出】请先输出成稿大纲（Markdown 标题与要点），只输出大纲正文。");
  } else if (input.mode === "body") {
    lines.push(
      "【已确认大纲】",
      input.outline?.trim() || context.template.outline.join("\n"),
      "",
      "【输出】请按已确认大纲生成正文 Markdown，只输出正文。",
    );
  } else {
    lines.push(
      "【当前正文】",
      input.body?.trim() || "",
      "",
      `【修改意见】${input.instruction?.trim() || "请根据依据修订正文"}`,
      "",
      "【输出】请输出修订后的完整正文 Markdown，只输出正文，不要覆盖人工已确认的事实。",
    );
  }
  return lines.join("\n");
}

export interface DeliverableWritebackSuggestion {
  key: string;
  kind: "oq" | "knowledge";
  categoryKey: string;
  label: string;
  title: string;
  content: string;
  source: string;
  relatedRequirements: string[];
  conflictWith: string | null;
}

const KNOWLEDGE_KEYWORDS: readonly { pattern: RegExp; categoryKey: string; label: string }[] = [
  { pattern: /业务规则|规则/, categoryKey: "business_rule", label: "业务规则" },
  { pattern: /业务流程|流程/, categoryKey: "business_process", label: "业务流程" },
  { pattern: /业务术语|术语/, categoryKey: "business_term", label: "业务术语" },
  { pattern: /角色|职责/, categoryKey: "role_responsibility", label: "角色与职责" },
  { pattern: /痛点|目标/, categoryKey: "pain_goal", label: "业务痛点与目标" },
];

function cleanLine(raw: string): string {
  return raw
    .replace(/^\s*[-*+]\s+/, "")
    .replace(/^\s*\d+[.、]\s+/, "")
    .trim();
}

function normalTitle(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function findConflict(
  catalog: ProjectKnowledgeBase | null,
  categoryKey: string,
  title: string,
): string | null {
  if (!catalog) return null;
  const category = catalog.knowledge.find((item) => item.key === categoryKey);
  if (!category) return null;
  const wanted = normalTitle(title);
  const existing = category.entries.find((entry) => normalTitle(entry.title) === wanted);
  if (!existing) return null;
  return existing.status === "已确认" || existing.status === "已废弃" ? existing.id : null;
}

function categoryKeyForLabel(catalog: ProjectKnowledgeBase | null, prefix: string, fallback: string): string {
  if (!catalog) return fallback;
  return catalog.knowledge.find((item) => item.prefix.toUpperCase() === prefix)?.key ?? fallback;
}

/**
 * Derives human-confirmable writeback suggestions from a generated/edited
 * deliverable: lines marked 待确认 become OQ suggestions; explicit
 * 「建议补充业务规则/术语/流程…」lines become knowledge suggestions in the
 * matching 02 业务知识 category. Confirmed/deprecated same-title entries are
 * reported as conflicts so nothing overwrites locked knowledge.
 */
export function extractDeliverableWritebackSuggestions(input: {
  meta: DeliverableDocMeta;
  body: string;
  catalog: ProjectKnowledgeBase | null;
  docRef?: string;
}): DeliverableWritebackSuggestion[] {
  const { meta, body, catalog } = input;
  const suggestions: DeliverableWritebackSuggestion[] = [];
  const seen = new Set<string>();
  const sourceParts = [`成稿：${input.docRef?.trim() || meta.project || "调研成稿"}`];
  if (meta.materialIds.length > 0) sourceParts.push(`素材：${meta.materialIds.join("、")}`);
  const source = sourceParts.join("；");
  const relatedRequirements = [...meta.relatedRequirements];

  const bodyLines = body.replace(/\r\n?/g, "\n").split("\n");
  for (const rawLine of bodyLines) {
    const line = cleanLine(rawLine);
    if (!line || /^#{1,6}\s/.test(rawLine.trim())) continue;
    if (line.includes("来源：") && /^项目：|^文档类型：/.test(line)) continue;

    const knowledgeMatch =
      /^(?:建议(?:新增|补充|更新|修改)?)?\s*(业务规则|规则|业务流程|流程|业务术语|术语|角色与职责|角色|业务痛点与目标|痛点|目标)[：:]\s*(.+)$/.exec(
        line,
      );
    if (knowledgeMatch && /建议/.test(line)) {
      const labelHit = KNOWLEDGE_KEYWORDS.find((item) => item.pattern.test(knowledgeMatch[1]!));
      if (!labelHit) continue;
      const title = knowledgeMatch[2]!.replace(/（来源：[^）]*）\s*$/g, "").replace(/[，。；;]+$/g, "").trim();
      if (!title || title.startsWith("（待补充")) continue;
      const key = `knowledge:${labelHit.categoryKey}:${normalTitle(title)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      suggestions.push({
        key,
        kind: "knowledge",
        categoryKey: labelHit.categoryKey,
        label: labelHit.label,
        title: title.slice(0, 80),
        content: title,
        source,
        relatedRequirements,
        conflictWith: findConflict(catalog, labelHit.categoryKey, title),
      });
      continue;
    }

    if (line.includes("待确认") && !line.startsWith("依据：")) {
      const title = line
        .replace(/^依据[：:]\s*/, "")
        .replace(/（(?:待确认[^）]*|来源：[^）]*）)\s*$/g, "")
        .replace(/[（(]\s*(?:待确认|来源)[^)）]*[)）]/g, "")
        .replace(/^[A-Z]{2,4}-\d+\s*/, "")
        .replace(/^\(\s*待补充[：:]\s*/, "")
        .replace(/[）)]+$/g, "")
        .trim();
      if (!title || title.length < 2 || /^(暂无|待补充)/.test(title)) continue;
      const normalized = normalTitle(title);
      const key = `oq:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const categoryKey = categoryKeyForLabel(catalog, "OQ", "open_question");
      suggestions.push({
        key,
        kind: "oq",
        categoryKey,
        label: "待确认问题",
        title: title.slice(0, 80),
        content: line,
        source,
        relatedRequirements,
        conflictWith: findConflict(catalog, categoryKey, title),
      });
      if (suggestions.length >= 12) break;
    }
  }
  return suggestions;
}

export interface DeliverableWritebackTarget {
  category: KnowledgeBaseCategory;
  existing: KnowledgeBaseEntry | null;
  lockedExisting: boolean;
  docMissing: boolean;
}

/** Resolves the target category and blocks overwriting confirmed/existing knowledge. */
export function resolveDeliverableWritebackTarget(
  catalog: ProjectKnowledgeBase,
  suggestion: DeliverableWritebackSuggestion,
): DeliverableWritebackTarget | null {
  const category = catalog.knowledge.find((item) => item.key === suggestion.categoryKey);
  if (!category) return null;
  const wanted = normalTitle(suggestion.title);
  const existing = category.entries.find((entry) => normalTitle(entry.title) === wanted) ?? null;
  return {
    category,
    existing,
    lockedExisting: Boolean(existing && (existing.status === "已确认" || existing.status === "已废弃")),
    docMissing: category.documents.length === 0,
  };
}

export interface DeliverableDraftInput {
  categoryKey: string;
  title: string;
  content: string;
  source: string;
  relatedRequirements: readonly string[];
}

/** Builds a fresh 待确认 knowledge-entry draft (never 已确认). */
export function buildDeliverableWritebackEntry(
  catalog: ProjectKnowledgeBase,
  suggestion: DeliverableWritebackSuggestion,
  reservedIds: readonly string[] = [],
): { category: KnowledgeBaseCategory; entry: import("./model").KnowledgeEntryDraft } | null {
  const target = resolveDeliverableWritebackTarget(catalog, suggestion);
  if (!target || target.lockedExisting || target.docMissing) return null;
  const category = target.category;
  const existingIds = [
    ...catalog.knowledge.flatMap((item) => item.entries.map((entry) => entry.id)),
    ...reservedIds,
  ];
  const id = nextKnowledgeId(category.prefix, existingIds);
  return {
    category,
    entry: {
      id,
      title: suggestion.title,
      content: suggestion.content,
      source: suggestion.source,
      relatedRequirements: suggestion.relatedRequirements,
      status: "待确认",
    },
  };
}

/** Deliverable docs owned by the research workbench (调研成稿 / 会议纪要). */
export function researchDeliverableDocs(catalog: ProjectKnowledgeBase | null): ResearchStageDoc[] {
  if (!catalog) return [];
  return catalog.stageDocs
    .filter((doc) => isDeliverableDocCategory(doc.category))
    .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0));
}


/** Stage-doc category of requirement-spec (PRD) documents owned by the docs workbench. */
export const REQUIREMENT_SPEC_CATEGORY = "PRD";

/** Requirement-spec (PRD) stage docs of the project, newest revision first. */
export function requirementSpecDocs(catalog: ProjectKnowledgeBase | null): ResearchStageDoc[] {
  if (!catalog) return [];
  return catalog.stageDocs
    .filter((doc) => doc.category.trim() === REQUIREMENT_SPEC_CATEGORY)
    .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0));
}

export interface RequirementSpecKnowledgeStats {
  total: number;
  confirmed: number;
  byCategory: readonly { key: string; title: string; count: number }[];
}

export interface RequirementSpecSummary {
  total: number;
  /** Requirements in 已确认 / 已排期; empty when the state property is not ready. */
  confirmed: readonly WorkbenchRequirement[];
  pendingCount: number;
  propertiesReady: boolean;
  coverage: OutlineCoverage;
  knowledge: RequirementSpecKnowledgeStats;
  docs: readonly ResearchStageDoc[];
}

/**
 * Delivery-zone summary: confirmed requirements (需求状态 ∈ {已确认, 已排期}),
 * pending count, outline coverage, knowledge stats and PRD docs.
 */
export function buildRequirementSpecSummary(input: {
  requirements: readonly WorkbenchRequirement[];
  definitions: readonly IssueProperty[];
  catalog: ProjectKnowledgeBase | null;
}): RequirementSpecSummary {
  const propertiesReady = hasRequirementProperties(input.definitions);
  const states = input.requirements.map((requirement) => ({
    requirement,
    state: requirementStateOf(requirement, input.definitions),
  }));
  const confirmed = propertiesReady
    ? states
        .filter(({ state }) => state === "已确认" || state === "已排期")
        .map(({ requirement }) => requirement)
        .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
    : [];
  const pendingCount = propertiesReady
    ? states.filter(({ state }) => state === "待确认").length
    : 0;

  const catalogCategories = input.catalog?.knowledge ?? [];
  let total = 0;
  let confirmedEntries = 0;
  const byCategory: { key: string; title: string; count: number }[] = [];
  for (const category of catalogCategories) {
    const live = category.entries.filter((entry) => entry.status !== "已废弃");
    total += live.length;
    confirmedEntries += live.filter((entry) => entry.status === "已确认").length;
    byCategory.push({ key: category.key, title: category.title, count: live.length });
  }

  return {
    total: input.requirements.length,
    confirmed,
    pendingCount,
    propertiesReady,
    coverage: buildOutlineCoverage(input.catalog),
    knowledge: { total, confirmed: confirmedEntries, byCategory },
    docs: requirementSpecDocs(input.catalog),
  };
}
