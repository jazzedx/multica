import type { WorkbenchRequirement } from "../workbench-model";
import {
  allKnowledgeEntries,
  isOpenQuestion,
  openQuestions,
  splitIdList,
  type DocsCatalog,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
  type StageDocCategory,
} from "./model";

/**
 * MULT-104 pure model for the docs workshop (文档工坊): the three P0 document
 * templates, parameter confirmation, bounded context assembly from the
 * project knowledge base, metadata header rendering/parsing, pre-finalize
 * self-check, local deterministic drafts (used when the assistant is
 * unavailable or for tests) and assistant prompt construction.
 *
 * Everything persists through the existing doc API into `03 阶段文档`; the
 * workshop never touches G2–G5 gates or `pipeline:artifact` markers.
 */

export const WORKSHOP_STAGE_ID = "docs.workshop";

export const WORKSHOP_DOC_STATUSES = ["AI 草稿", "待审", "已定稿"] as const;
export type WorkshopDocStatus = (typeof WORKSHOP_DOC_STATUSES)[number];

export const WORKSHOP_SCOPES = ["内部", "对外"] as const;
export type WorkshopScope = (typeof WORKSHOP_SCOPES)[number];

export const WORKSHOP_LENGTHS = ["简短", "中等", "详细"] as const;
export type WorkshopLength = (typeof WORKSHOP_LENGTHS)[number];

export const WORKSHOP_TEMPLATE_KEYS = [
  "progress_report",
  "requirement_confirmation",
  "review_decision",
] as const;
export type WorkshopTemplateKey = (typeof WORKSHOP_TEMPLATE_KEYS)[number];

export interface WorkshopTemplate {
  key: WorkshopTemplateKey;
  label: string;
  shortLabel: string;
  category: StageDocCategory;
  description: string;
  defaultAudience: string;
  defaultPurpose: string;
  defaultScope: WorkshopScope;
  defaultLength: WorkshopLength;
  outline: readonly string[];
  stageCategories: readonly string[];
}

export const WORKSHOP_TEMPLATES: readonly WorkshopTemplate[] = [
  {
    key: "progress_report",
    label: "阶段进展周报 / 里程碑汇报",
    shortLabel: "阶段进展周报",
    category: "阶段交流材料",
    description: "面向内部项目组、客户或管理层同步阶段进展、里程碑与风险待确认项。",
    defaultAudience: "内部项目组 / 管理层",
    defaultPurpose: "同步阶段进展与里程碑状态",
    defaultScope: "内部",
    defaultLength: "中等",
    outline: [
      "一、阶段概览",
      "二、里程碑进展",
      "三、关键交付物与依据",
      "四、风险与待确认事项",
      "五、下一步计划",
    ],
    stageCategories: ["阶段交流材料", "PRD", "UED", "契约与决策"],
  },
  {
    key: "requirement_confirmation",
    label: "需求确认单 / 范围与排除确认",
    shortLabel: "需求确认单",
    category: "业务沟通材料",
    description: "面向业务或客户确认范围、排除项、关键规则与待确认问题。",
    defaultAudience: "业务方 / 客户",
    defaultPurpose: "确认需求范围与排除项",
    defaultScope: "对外",
    defaultLength: "中等",
    outline: [
      "一、确认范围",
      "二、排除项",
      "三、关键规则与约束",
      "四、待确认问题",
      "五、确认结论",
    ],
    stageCategories: ["PRD", "UED", "契约与决策"],
  },
  {
    key: "review_decision",
    label: "评审结论 / 决策记录",
    shortLabel: "评审结论",
    category: "其他",
    description: "记录评审通过或退回、关键决策、待办与责任人以及遗留待确认项。",
    defaultAudience: "评审组 / 项目组",
    defaultPurpose: "记录评审结论与关键决策",
    defaultScope: "内部",
    defaultLength: "简短",
    outline: [
      "一、评审对象与依据",
      "二、评审结论",
      "三、关键决策",
      "四、待办与责任人",
      "五、遗留问题与待确认项",
    ],
    stageCategories: ["契约与决策", "PRD", "UED", "4A 架构", "其他"],
  },
];

export function workshopTemplate(key: WorkshopTemplateKey): WorkshopTemplate {
  return WORKSHOP_TEMPLATES.find((entry) => entry.key === key) ?? WORKSHOP_TEMPLATES[0]!;
}

/** Recognizes the template implied by a free-form instruction, if any. */
export function inferWorkshopTemplate(instruction: string): WorkshopTemplateKey | null {
  const text = instruction.trim();
  if (!text) return null;
  if (/周报|进展|里程碑|阶段汇报/.test(text)) return "progress_report";
  if (/确认单|范围|排除项|范围确认/.test(text)) return "requirement_confirmation";
  if (/评审|决策|结论|退回|通过/.test(text)) return "review_decision";
  return null;
}

export interface WorkshopParams {
  audience: string;
  purpose: string;
  scope: WorkshopScope;
  length: WorkshopLength;
  relatedRequirements: string[];
  instruction: string;
}

export function defaultWorkshopParams(
  key: WorkshopTemplateKey,
  overrides: Partial<WorkshopParams> = {},
): WorkshopParams {
  const template = workshopTemplate(key);
  return {
    audience: template.defaultAudience,
    purpose: template.defaultPurpose,
    scope: template.defaultScope,
    length: template.defaultLength,
    relatedRequirements: [],
    instruction: "",
    ...overrides,
  };
}

export function validateWorkshopParams(params: WorkshopParams): string[] {
  const problems: string[] = [];
  if (!params.audience.trim()) problems.push("请填写受众。");
  if (!params.purpose.trim()) problems.push("请填写用途。");
  if (!WORKSHOP_SCOPES.includes(params.scope)) problems.push("可见范围需为内部或对外。");
  if (!WORKSHOP_LENGTHS.includes(params.length)) problems.push("篇幅需为简短、中等或详细。");
  return problems;
}

export type WorkshopSourceKind =
  | "knowledge"
  | "open_question"
  | "requirement"
  | "stage_doc"
  | "material";

export interface WorkshopSource {
  kind: WorkshopSourceKind;
  id: string;
  title: string;
  status: string;
  confirmed: boolean;
  /** Citation token recorded in the metadata header/body (`ID` or `docId@revision`). */
  ref: string;
  docId?: string | null;
  revision?: number | null;
  body?: string;
}

export interface WorkshopContext {
  projectName: string;
  template: WorkshopTemplate;
  params: WorkshopParams;
  requirements: WorkshopSource[];
  knowledge: WorkshopSource[];
  openQuestions: WorkshopSource[];
  stageDocs: WorkshopSource[];
  materials: WorkshopSource[];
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

function knowledgeRelevant(entry: DocsKnowledgeEntry, wanted: Set<string>): boolean {
  if (wanted.size === 0) return true;
  if (matchesRelated(entry.relatedRequirements, wanted)) return true;
  const source = entry.source.toUpperCase();
  for (const id of wanted) {
    if (source.includes(id)) return true;
  }
  return false;
}

function stageDocRelevant(doc: DocsStageDoc, wanted: Set<string>): boolean {
  if (wanted.size === 0) return true;
  if (matchesRelated(doc.relatedRequirements, wanted)) return true;
  const title = doc.docTitle.toUpperCase();
  for (const id of wanted) {
    if (title.includes(id)) return true;
  }
  return false;
}

function sourceFromKnowledge(entry: DocsKnowledgeEntry, kind: "knowledge" | "open_question"): WorkshopSource {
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
 * Assembles a bounded context from the project knowledge base and
 * requirement pool for one workshop document. Only template-relevant
 * categories/entries are included; unconfirmed knowledge and open OQs stay
 * flagged as unconfirmed so the body must mark them 待确认.
 */
export function assembleWorkshopContext(input: {
  projectName: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  templateKey: WorkshopTemplateKey;
  params: WorkshopParams;
}): WorkshopContext {
  const template = workshopTemplate(input.templateKey);
  const wanted = upperSet(input.params.relatedRequirements);
  const gaps: string[] = [];

  const requirementSources: WorkshopSource[] = [];
  for (const row of input.requirements) {
    if (wanted.size > 0 && !wanted.has(row.id.toUpperCase())) continue;
    requirementSources.push({
      kind: "requirement",
      id: row.id,
      title: row.title,
      status: row.status || row.statusKey || "未知",
      confirmed: true,
      ref: row.id,
    });
    if (requirementSources.length >= 8) break;
  }
  if (wanted.size > 0 && requirementSources.length === 0) {
    gaps.push(`关联需求未找到：${input.params.relatedRequirements.join("、")}`);
  }
  if (requirementSources.length === 0) {
    gaps.push("项目暂无关联需求状态可引用");
  }

  const entries = allKnowledgeEntries(input.catalog).filter((entry) => entry.status !== "已废弃");
  const nonOq = entries
    .filter((entry) => !isOpenQuestion(entry) && knowledgeRelevant(entry, wanted))
    .sort((left, right) => {
      const leftConfirmed = left.status === "已确认" ? 0 : 1;
      const rightConfirmed = right.status === "已确认" ? 0 : 1;
      if (leftConfirmed !== rightConfirmed) return leftConfirmed - rightConfirmed;
      return left.id.localeCompare(right.id);
    })
    .slice(0, 12);
  const knowledge = nonOq.map((entry) => sourceFromKnowledge(entry, "knowledge"));

  const oqEntries = openQuestions(input.catalog)
    .filter((entry) => knowledgeRelevant(entry, wanted))
    .slice(0, 8);
  const oqSources = oqEntries.map((entry) => sourceFromKnowledge(entry, "open_question"));

  const stageDocs = input.catalog
    ? [...input.catalog.stageDocs]
        .filter((doc) => template.stageCategories.includes(doc.category))
        .filter((doc) => stageDocRelevant(doc, wanted))
        .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))
        .slice(0, 10)
        .map<WorkshopSource>((doc) => ({
          kind: "stage_doc",
          id: doc.docId ?? doc.docTitle,
          title: doc.docTitle,
          status: doc.category || "其他",
          confirmed: true,
          ref: doc.docId ? `${doc.docId}@${doc.revision ?? 0}` : doc.docTitle,
          docId: doc.docId,
          revision: doc.revision,
        }))
    : [];

  const materialIds = new Set<string>();
  for (const entry of [...nonOq, ...oqEntries]) {
    for (const id of entry.sourceMaterialIds) materialIds.add(id.trim().toUpperCase());
  }
  const materials: WorkshopSource[] = (input.catalog?.materials ?? [])
    .filter(
      (material) =>
        wanted.size === 0 ||
        materialIds.size === 0 ||
        materialIds.has(material.materialId.trim().toUpperCase()),
    )
    .slice(0, 6)
    .map((material) => ({
      kind: "material" as const,
      id: material.materialId || material.docId || material.name,
      title: material.name || material.docTitle,
      status: material.docTitle || "原始素材",
      confirmed: true,
      ref: material.materialId || material.docId || material.name,
    }));

  if (knowledge.length === 0 && oqSources.length === 0) {
    gaps.push("项目知识库缺少可引用的知识条目与 OQ");
  }
  if (stageDocs.length === 0) {
    gaps.push("未找到相关阶段文档（PRD/UED/契约等）");
  }

  return {
    projectName: input.projectName,
    template,
    params: input.params,
    requirements: requirementSources,
    knowledge,
    openQuestions: oqSources,
    stageDocs,
    materials,
    gaps,
  };
}

export function workshopContextSources(context: WorkshopContext): WorkshopSource[] {
  return [
    ...context.knowledge,
    ...context.openQuestions,
    ...context.requirements,
    ...context.stageDocs,
    ...context.materials,
  ];
}

export function workshopPendingSources(context: WorkshopContext): WorkshopSource[] {
  return [...context.knowledge, ...context.openQuestions].filter((source) => !source.confirmed);
}

function splitRefList(value: string): string[] {
  return splitIdList(value).filter((entry) => entry !== "无");
}

function joinRefList(values: readonly string[]): string {
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  return cleaned.length > 0 ? [...new Set(cleaned)].join("、") : "无";
}

export interface WorkshopDocMeta {
  project: string;
  relatedRequirements: string[];
  category: string;
  versionNote: string;
  sourceKnowledgeIds: string[];
  template: string;
  audience: string;
  purpose: string;
  scope: string;
  status: WorkshopDocStatus;
  basisMaterials: string[];
  basisStageDocs: string[];
  generationMethod: string;
  body: string;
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

function normalizeStatus(value: string): WorkshopDocStatus | null {
  for (const status of WORKSHOP_DOC_STATUSES) {
    if (value === status || value.startsWith(`${status} `) || value.startsWith(`${status}·`)) {
      return status;
    }
  }
  return null;
}

export function workshopDocBody(content: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  if (!match || match.index === undefined) return normalized.trim();
  return normalized.slice(match.index + match[0].length).trim();
}

export function parseWorkshopDocMeta(content: string): WorkshopDocMeta {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  const header = match && match.index !== undefined ? normalized.slice(0, match.index) : normalized;
  const fields = parseHeaderFields(header);
  const versionNote = fieldOf(fields, "状态/版本说明", "版本", "版本说明");
  const explicitStatus = normalizeStatus(fieldOf(fields, "文档状态"));
  const status = explicitStatus ?? normalizeStatus(versionNote) ?? "AI 草稿";
  const scopeRaw = fieldOf(fields, "可见范围", "范围");
  const scope = scopeRaw.includes("对外") ? "对外" : scopeRaw || "内部";
  return {
    project: fieldOf(fields, "项目"),
    relatedRequirements: splitRefList(fieldOf(fields, "关联需求")),
    category: fieldOf(fields, "文档类型") || "其他",
    versionNote,
    sourceKnowledgeIds: splitRefList(fieldOf(fields, "来源知识条目")),
    template: fieldOf(fields, "文档模板"),
    audience: fieldOf(fields, "受众"),
    purpose: fieldOf(fields, "用途"),
    scope,
    status,
    basisMaterials: splitRefList(fieldOf(fields, "依据素材")),
    basisStageDocs: splitRefList(fieldOf(fields, "依据阶段文档")),
    generationMethod: fieldOf(fields, "生成方式"),
    body: workshopDocBody(normalized),
  };
}

export function buildWorkshopDocContent(input: {
  projectName: string;
  template: WorkshopTemplate;
  params: WorkshopParams;
  context: WorkshopContext;
  body: string;
  status: WorkshopDocStatus;
}): string {
  const related =
    input.params.relatedRequirements.length > 0
      ? input.params.relatedRequirements
      : input.context.requirements.map((source) => source.id);
  const sourceKnowledgeIds = [
    ...input.context.knowledge.map((source) => source.id),
    ...input.context.openQuestions.map((source) => source.id),
  ];
  const basisMaterials = input.context.materials.map((source) => source.id);
  const basisStageDocs = input.context.stageDocs.map((source) => source.ref);
  const lines = [
    `- 项目：${input.projectName.trim()}`,
    `- 关联需求：${joinRefList(related)}`,
    `- 文档类型：${input.template.category}`,
    `- 状态/版本说明：${input.status} · v1`,
    `- 来源知识条目：${joinRefList(sourceKnowledgeIds)}`,
    `- 文档模板：${input.template.label}`,
    `- 受众：${input.params.audience.trim()}`,
    `- 用途：${input.params.purpose.trim()}`,
    `- 可见范围：${input.params.scope}`,
    `- 文档状态：${input.status}`,
    `- 依据素材：${joinRefList(basisMaterials)}`,
    `- 依据阶段文档：${joinRefList(basisStageDocs)}`,
    "- 生成方式：AI 对话生成",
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

/** Moves a workshop document's status while keeping the body and other fields intact. */
export function setWorkshopDocStatus(content: string, status: WorkshopDocStatus): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const meta = parseWorkshopDocMeta(normalized);
  const rest = meta.versionNote.replace(/^(AI 草稿|待审|已定稿)\s*(?:·\s*)?/, "").trim();
  const nextVersion = rest ? `${status} · ${rest}` : `${status} · v1`;
  let next = replaceHeaderField(normalized, "状态/版本说明", nextVersion);
  next = replaceHeaderField(next, "文档状态", status);
  return next;
}

/** Replaces only the body under `## 正文`, preserving the metadata header. */
export function replaceWorkshopDocBody(content: string, body: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  const trimmed = body.trim() || "<!-- 填写文档正文 -->";
  if (!match || match.index === undefined) {
    return `${normalized.trimEnd()}\n\n## 正文\n\n${trimmed}\n`;
  }
  const header = normalized.slice(0, match.index + match[0].length).trimEnd();
  return `${header}\n\n${trimmed}\n`;
}

export function workshopDocTitle(template: WorkshopTemplate, projectName: string): string {
  return `${template.shortLabel} - ${projectName.trim() || "项目"}`;
}

export interface WorkshopDiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

/** Line-level LCS diff between two document contents. */
export function workshopDiffLines(previous: string, next: string): WorkshopDiffLine[] {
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
  const result: WorkshopDiffLine[] = [];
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

function sourceBullet(source: WorkshopSource): string {
  const suffix = source.confirmed ? "" : "，待确认";
  return `- ${source.id} ${source.title}${source.body ? `：${source.body}` : ""}（来源：${source.ref}${suffix}）`;
}

function citeSource(source: WorkshopSource): string {
  return source.confirmed ? `（来源：${source.ref}）` : `（来源：${source.ref}，待确认）`;
}

function firstCitation(context: WorkshopContext): string {
  const candidate =
    context.knowledge[0] ??
    context.openQuestions[0] ??
    context.requirements[0] ??
    context.stageDocs[0] ??
    context.materials[0] ??
    null;
  if (!candidate) return "（待补充：请补充可引用依据）";
  return citeSource(candidate);
}

export function buildLocalWorkshopOutline(context: WorkshopContext): string {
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
 * Deterministic offline body draft built from the assembled context. It never
 * invents metrics: missing facts stay as explicit 待补充 prompts, and
 * unconfirmed knowledge/OQs are marked 待确认.
 */
export function buildLocalWorkshopBody(context: WorkshopContext, outline?: string): string {
  const template = context.template;
  const headings = (outline ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .map((line) => line.replace(/^#{1,3}\s+/, "").replace(/^\d+[.、]\s*/, "").trim())
    .filter((line) => line && !line.startsWith("- ") && line !== template.label);
  const sections = headings.length > 0 ? headings : [...template.outline];
  const pending = workshopPendingSources(context);

  const knowledgeLines = context.knowledge.map(sourceBullet);
  const pendingLines = pending.map(
    (source) => `- ${source.id} ${source.title}（待确认，来源：${source.ref}）`,
  );
  const requirementLines = context.requirements.map(
    (source) => `- ${source.id} ${source.title}：状态 ${source.status}（来源：${source.ref}）`,
  );
  const stageDocLines = context.stageDocs.map(
    (source) => `- ${source.title}（依据：${source.ref}）`,
  );
  const materialLines = context.materials.map((source) => `- ${source.title}（依据：${source.ref}）`);
  const fallbackCite = firstCitation(context);

  const sectionBody = (heading: string): string[] => {
    if (heading.includes("阶段概览") || heading.includes("确认范围") || heading.includes("评审对象")) {
      const lines = [
        `- 项目：${context.projectName}`,
        `- 模板：${template.label}`,
        `- 受众：${context.params.audience}；用途：${context.params.purpose}；可见范围：${context.params.scope}`,
      ];
      if (requirementLines.length > 0) lines.push(...requirementLines);
      if (stageDocLines.length > 0) lines.push(...stageDocLines);
      if (knowledgeLines.length > 0) lines.push(...knowledgeLines);
      if (lines.length <= 3) lines.push(`- 依据：${fallbackCite}`);
      return lines;
    }
    if (heading.includes("里程碑")) {
      return [
        ...(requirementLines.length > 0 ? requirementLines : [`- 关联需求状态：${fallbackCite}`]),
        "- （待补充：里程碑计划与实际完成时间；缺少数据时不填写估计值）",
      ];
    }
    if (heading.includes("关键交付物") || heading.includes("关键规则")) {
      const lines = [...stageDocLines, ...knowledgeLines];
      return lines.length > 0 ? lines : [`- （待补充：关键交付物或规则依据）${fallbackCite}`];
    }
    if (heading.includes("排除项")) {
      return [
        "- （待补充：明确不纳入本次范围的事项；请业务/客户确认）",
        `- 依据：${fallbackCite}`,
      ];
    }
    if (heading.includes("风险") || heading.includes("待确认问题") || heading.includes("遗留问题")) {
      const lines = [...pendingLines];
      if (lines.length === 0) lines.push("- 暂无待确认项");
      lines.push("- （待补充：风险影响、应对措施与责任人）");
      return lines;
    }
    if (heading.includes("评审结论")) {
      return ["- （待补充：通过 / 退回结论由评审人确认）", `- 依据：${fallbackCite}`];
    }
    if (heading.includes("关键决策")) {
      return ["- （待补充：决策内容、备选方案与依据）", `- 依据：${fallbackCite}`];
    }
    if (heading.includes("待办与责任人")) {
      return ["- （待补充：待办事项、责任人与截止时间）"];
    }
    if (heading.includes("确认结论")) {
      return [
        "- 业务/客户确认意见：（待补充）",
        "- 确认人 / 日期：（待补充）",
        `- 依据：${fallbackCite}`,
      ];
    }
    if (heading.includes("下一步计划")) {
      return ["- （待补充：下一阶段计划、负责人与时间点）"];
    }
    if (materialLines.length > 0) return [...materialLines, `- 依据：${fallbackCite}`];
    return [`- （待补充：${heading}）${fallbackCite}`];
  };

  const parts: string[] = [];
  for (const heading of sections) {
    parts.push(`## ${heading}`, "", ...sectionBody(heading), "");
  }
  return parts.join("\n").trim();
}

export type WorkshopCheckIssueKind =
  | "missing_sources"
  | "unknown_source"
  | "unconfirmed_item"
  | "sensitive_info";

export interface WorkshopCheckIssue {
  kind: WorkshopCheckIssueKind;
  severity: "warning" | "info";
  message: string;
}

export interface WorkshopCheckResult {
  ok: boolean;
  issues: WorkshopCheckIssue[];
  citedSources: string[];
}

const CITATION_PATTERN = /(?:来源|依据)[：:]\s*([^）)\n；;]+)/g;
const ID_LIKE_PATTERN = /^[A-Z]{2,4}-\d+(?:@\d+)?$/i;

/** Extracts explicit `（来源：X）`/`（依据：Y）` citations from a document body. */
export function extractWorkshopCitations(body: string): string[] {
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

/**
 * Pre-finalize self-check: missing/unknown citations, unconfirmed knowledge or
 * OQs presented without 待确认, and internal identifiers/risks in an external
 * version. Warnings do not block a human from finalizing, but are always shown.
 */
export function checkWorkshopDocument(input: {
  meta: WorkshopDocMeta;
  content?: string;
  catalog?: DocsCatalog | null;
  context?: WorkshopContext | null;
}): WorkshopCheckResult {
  const { meta } = input;
  const body = workshopDocBody(input.content ?? meta.body);
  const issues: WorkshopCheckIssue[] = [];
  const citedSources = extractWorkshopCitations(body);

  const known = new Set<string>();
  for (const id of [
    ...meta.sourceKnowledgeIds,
    ...meta.relatedRequirements,
    ...meta.basisStageDocs,
    ...meta.basisMaterials,
  ]) {
    if (id.trim()) known.add(id.trim().toUpperCase());
  }
  if (input.context) {
    for (const source of workshopContextSources(input.context)) {
      known.add(source.id.toUpperCase());
      known.add(source.ref.toUpperCase());
    }
  }
  if (input.catalog) {
    for (const entry of allKnowledgeEntries(input.catalog)) known.add(entry.id.toUpperCase());
    for (const doc of input.catalog.stageDocs) {
      if (doc.docId) known.add(`${doc.docId}@${doc.revision ?? 0}`.toUpperCase());
    }
    for (const material of input.catalog.materials) known.add(material.materialId.toUpperCase());
  }

  const hasContextSources =
    meta.sourceKnowledgeIds.length > 0 ||
    meta.basisStageDocs.length > 0 ||
    meta.relatedRequirements.length > 0 ||
    Boolean(input.context && workshopContextSources(input.context).length > 0);
  if (hasContextSources && citedSources.length === 0) {
    issues.push({
      kind: "missing_sources",
      severity: "warning",
      message: "正文缺少来源引用，请为关键事实补充（来源：知识条目 ID / docId@revision / 需求标识）。",
    });
  }

  for (const cited of citedSources) {
    if (!ID_LIKE_PATTERN.test(cited)) continue;
    if (!known.has(cited.toUpperCase())) {
      issues.push({
        kind: "unknown_source",
        severity: "warning",
        message: `引用了未知来源：${cited}`,
      });
    }
  }

  const pendingIds = new Set<string>();
  if (input.context) {
    for (const source of workshopPendingSources(input.context)) pendingIds.add(source.id.toUpperCase());
  }
  if (input.catalog) {
    for (const entry of allKnowledgeEntries(input.catalog)) {
      const wanted = meta.sourceKnowledgeIds.some((id) => id.toUpperCase() === entry.id.toUpperCase());
      if (!wanted) continue;
      if (entry.status !== "已确认" && entry.status !== "已废弃") pendingIds.add(entry.id.toUpperCase());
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
      issues.push({
        kind: "unconfirmed_item",
        severity: "warning",
        message: `${id} 引用未标注「待确认」。`,
      });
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
        message: `内部版保留内部信息：${list}；对外版需脱敏并标注提示。`,
      });
    }
  }

  return {
    ok: issues.every((issue) => issue.severity !== "warning"),
    issues,
    citedSources,
  };
}

/** Builds the project-scoped assistant message for outline/body/revision generation. */
export function buildWorkshopAssistantMessage(input: {
  mode: "outline" | "body" | "revise";
  context: WorkshopContext;
  outline?: string;
  body?: string;
  instruction?: string;
}): string {
  const { context } = input;
  const lines: string[] = [
    `【任务】使用文档工坊为项目「${context.projectName}」生成「${context.template.label}」。`,
    `【参数】受众：${context.params.audience}；用途：${context.params.purpose}；可见范围：${context.params.scope}；篇幅：${context.params.length}。`,
  ];
  if (context.params.instruction.trim()) {
    lines.push(`【补充指令】${context.params.instruction.trim()}`);
  }
  lines.push("", "【依据来源】");
  if (context.knowledge.length > 0) {
    lines.push("知识条目：");
    for (const source of context.knowledge) lines.push(sourceBullet(source));
  }
  if (context.openQuestions.length > 0) {
    lines.push("未决 OQ：");
    for (const source of context.openQuestions) {
      lines.push(
        `- ${source.id} ${source.title}（${source.confirmed ? source.status : "待确认"}，来源：${source.ref}）`,
      );
    }
  }
  if (context.requirements.length > 0) {
    lines.push("关联需求：");
    for (const source of context.requirements) {
      lines.push(`- ${source.id} ${source.title}：状态 ${source.status}（来源：${source.ref}）`);
    }
  }
  if (context.stageDocs.length > 0) {
    lines.push("阶段文档：");
    for (const source of context.stageDocs) lines.push(`- ${source.title}（依据：${source.ref}）`);
  }
  if (context.materials.length > 0) {
    lines.push("原始素材：");
    for (const source of context.materials) lines.push(`- ${source.title}（依据：${source.ref}）`);
  }
  if (context.gaps.length > 0) {
    lines.push("", `【已知缺口】${context.gaps.join("；")}`);
  }
  lines.push(
    "",
    "【约束】",
    "- 只使用以上依据，不编造数据、指标、人名或结论；缺少数据时写「（待补充：需要确认的具体数据）」。",
    "- 未确认知识或未决 OQ 必须标注「待确认」，不得写成已确认结论。",
    "- 关键事实后标注来源，例如（来源：BR-001）或（依据：docId@revision）。",
    "- 不输出 HTML 注释或流程标记。",
    "",
  );
  if (input.mode === "outline") {
    lines.push("【输出】请先输出文档大纲（Markdown 标题与要点），只输出大纲正文。");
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

/** Stage docs that belong to the workshop's three communication categories. */
export function workshopDocsFromCatalog(catalog: DocsCatalog | null): DocsStageDoc[] {
  if (!catalog) return [];
  const categories = new Set(WORKSHOP_TEMPLATES.map((template) => template.category));
  return catalog.stageDocs
    .filter((doc) => categories.has(doc.category as StageDocCategory))
    .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0));
}
