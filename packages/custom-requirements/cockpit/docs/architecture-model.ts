import type { WorkbenchRequirement } from "../workbench-model";
import {
  ARCHITECTURE_DIMENSIONS,
  type ArchitectureDimensionKey,
} from "./g5-model";
import {
  allKnowledgeEntries,
  buildStageDocContent,
  categoryDocForWriteback,
  categoryForEntry,
  isOpenQuestion,
  mergeKnowledgeSource,
  nextEntryIdForCategory,
  openQuestions,
  splitIdList,
  upsertKnowledgeEntry,
  type DocsCatalog,
  type DocsKnowledgeCategory,
  type DocsKnowledgeChanges,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
} from "./model";
import {
  extractWorkshopCitations,
  WORKSHOP_DOC_STATUSES,
  type WorkshopDocStatus,
} from "./workshop-model";

/**
 * MULT-105 pure model for the project-level 4A architecture baseline:
 *  - fixed four chapters (业务架构 / 应用架构 / 数据架构 / 技术架构), each with
 *    现状 / 约束 / 关键决策 / 待确认缺口 sections and traceable citations;
 *  - metadata header compatible with `03 阶段文档` and G5's `上游 revision` check;
 *  - incremental change detection over requirement artifacts (PRD/UED/契约, G5
 *    architecture impact conclusions) and knowledge changes, producing a
 *    reviewable revision draft that keeps human edits in affected chapters;
 *  - knowledge / OQ write-back suggestions that a human must confirm.
 *
 * Everything persists through the existing doc API; no new tables or storage.
 */

export const ARCHITECTURE_STAGE_ID = "docs.architecture";
export const ARCHITECTURE_DOC_CATEGORY = "4A 架构";

export const ARCHITECTURE_CHAPTERS = ARCHITECTURE_DIMENSIONS;
export type ArchitectureChapterKey = ArchitectureDimensionKey;

export const ARCHITECTURE_SECTIONS = ["现状", "约束", "关键决策", "待确认缺口"] as const;
export type ArchitectureSectionKey = (typeof ARCHITECTURE_SECTIONS)[number];

export const ARCHITECTURE_DETAILS = ["简短", "中等", "详细"] as const;
export type ArchitectureDetail = (typeof ARCHITECTURE_DETAILS)[number];

export interface ArchitectureParams {
  audience: string;
  detail: ArchitectureDetail;
  layers: Record<ArchitectureChapterKey, boolean>;
  relatedRequirements: string[];
  instruction: string;
}

export function defaultArchitectureParams(
  overrides: Partial<ArchitectureParams> = {},
): ArchitectureParams {
  return {
    audience: "项目组 / 研发与业务负责人",
    detail: "中等",
    relatedRequirements: [],
    instruction: "",
    ...overrides,
    layers: {
      business: true,
      application: true,
      data: true,
      technology: true,
      ...(overrides.layers ?? {}),
    },
  };
}

export function selectedArchitectureLayers(params: ArchitectureParams): ArchitectureChapterKey[] {
  return ARCHITECTURE_CHAPTERS.filter((chapter) => params.layers[chapter.key]).map(
    (chapter) => chapter.key,
  );
}

export function validateArchitectureParams(params: ArchitectureParams): string[] {
  const problems: string[] = [];
  if (!params.audience.trim()) problems.push("请填写受众。");
  if (!ARCHITECTURE_DETAILS.includes(params.detail)) problems.push("详略需为简短、中等或详细。");
  if (selectedArchitectureLayers(params).length === 0) problems.push("请至少选择一个架构层。");
  return problems;
}

export interface ArchitectureSource {
  kind: "knowledge" | "open_question" | "requirement" | "stage_doc" | "material";
  id: string;
  title: string;
  status: string;
  confirmed: boolean;
  ref: string;
  docId?: string | null;
  revision?: number | null;
  body?: string;
  category?: string;
}

export interface ArchitectureBaselineRef {
  docId: string;
  title: string;
  revision: number | null;
  content: string;
}

export interface ArchitectureKnowledgeDocRef {
  docId: string;
  title: string;
  revision: number;
}

export interface ArchitectureContext {
  projectName: string;
  params: ArchitectureParams;
  requirements: ArchitectureSource[];
  knowledge: ArchitectureSource[];
  openQuestions: ArchitectureSource[];
  stageDocs: ArchitectureSource[];
  materials: ArchitectureSource[];
  knowledgeDocs: ArchitectureKnowledgeDocRef[];
  baseline: ArchitectureBaselineRef | null;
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

const BASELINE_STAGE_CATEGORIES = ["PRD", "UED", "契约与决策", "4A 架构", "调研成稿", "会议纪要"] as const;

function sourceFromKnowledge(
  entry: DocsKnowledgeEntry,
  kind: "knowledge" | "open_question",
): ArchitectureSource {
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

function knowledgeDocRefs(catalog: DocsCatalog | null): ArchitectureKnowledgeDocRef[] {
  if (!catalog) return [];
  const refs: ArchitectureKnowledgeDocRef[] = [];
  for (const category of catalog.knowledge) {
    for (const doc of category.documents) {
      if (!doc.id) continue;
      refs.push({ docId: doc.id, title: doc.title, revision: doc.revision ?? 0 });
    }
  }
  return refs;
}

/**
 * Assembles the bounded context for generating a project 4A baseline.
 * Related requirements narrow the sources; without them the whole project's
 * knowledge and stage docs are eligible. A pre-existing `4A 架构` stage doc is
 * surfaced as the baseline for incremental maintenance.
 */
export function assembleArchitectureContext(input: {
  projectName: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  params: ArchitectureParams;
}): ArchitectureContext {
  const wanted = upperSet(input.params.relatedRequirements);
  const gaps: string[] = [];

  const requirementSources: ArchitectureSource[] = [];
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
    if (requirementSources.length >= 12) break;
  }
  if (wanted.size > 0 && requirementSources.length === 0) {
    gaps.push(`关联需求未找到：${input.params.relatedRequirements.join("、")}`);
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
    .slice(0, 16);
  const knowledge = nonOq.map((entry) => sourceFromKnowledge(entry, "knowledge"));
  const oqEntries = openQuestions(input.catalog)
    .filter((entry) => knowledgeRelevant(entry, wanted))
    .slice(0, 10);
  const openQuestionSources = oqEntries.map((entry) => sourceFromKnowledge(entry, "open_question"));

  const stageDocList = input.catalog
    ? [...input.catalog.stageDocs]
        .filter((doc) =>
          (BASELINE_STAGE_CATEGORIES as readonly string[]).includes(doc.category),
        )
        .filter((doc) => stageDocRelevant(doc, wanted))
        .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))
        .slice(0, 12)
    : [];
  const stageDocs = stageDocList.map<ArchitectureSource>((doc) => ({
    kind: "stage_doc",
    id: doc.docId ?? doc.docTitle,
    title: doc.docTitle,
    status: doc.category || "其他",
    confirmed: true,
    ref: doc.docId ? `${doc.docId}@${doc.revision ?? 0}` : doc.docTitle,
    docId: doc.docId,
    revision: doc.revision,
    category: doc.category,
  }));

  const materialIds = new Set<string>();
  for (const entry of [...nonOq, ...oqEntries]) {
    for (const id of entry.sourceMaterialIds) materialIds.add(id.trim().toUpperCase());
  }
  const materials: ArchitectureSource[] = (input.catalog?.materials ?? [])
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

  const baselineDoc =
    stageDocList
      .filter((doc) => doc.category === ARCHITECTURE_DOC_CATEGORY && doc.docId)
      .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))[0] ?? null;
  const baseline: ArchitectureBaselineRef | null = baselineDoc?.docId
    ? {
        docId: baselineDoc.docId,
        title: baselineDoc.docTitle,
        revision: baselineDoc.revision,
        content: "",
      }
    : null;

  if (knowledge.length === 0 && openQuestionSources.length === 0) {
    gaps.push("项目知识库缺少可引用的业务知识条目与 OQ");
  }
  if (stageDocs.length === 0) {
    gaps.push("缺少 PRD/UED/契约 阶段文档作为架构事实依据");
  }
  if (!baseline) {
    gaps.push("项目尚无 4A 架构基线，本次将新建首版基线草稿");
  }
  for (const source of knowledge) {
    if (!source.confirmed) {
      gaps.push(`未确认知识 ${source.id}「${source.title}」需在正文标注待确认`);
    }
  }
  for (const source of openQuestionSources) {
    gaps.push(`未决问题 ${source.id}「${source.title}」需在正文标注待确认`);
  }

  return {
    projectName: input.projectName,
    params: input.params,
    requirements: requirementSources,
    knowledge,
    openQuestions: openQuestionSources,
    stageDocs,
    materials,
    knowledgeDocs: knowledgeDocRefs(input.catalog),
    baseline,
    gaps: [...new Set(gaps)],
  };
}

export function architectureContextSources(context: ArchitectureContext): ArchitectureSource[] {
  return [
    ...context.knowledge,
    ...context.openQuestions,
    ...context.requirements,
    ...context.stageDocs,
    ...context.materials,
  ];
}

export function architecturePendingSources(context: ArchitectureContext): ArchitectureSource[] {
  return [...context.knowledge, ...context.openQuestions].filter((source) => !source.confirmed);
}

function sourceBullet(source: ArchitectureSource): string {
  const suffix = source.confirmed ? "" : "，待确认";
  return `- ${source.id} ${source.title}${source.body ? `：${source.body}` : ""}（来源：${source.ref}${suffix}）`;
}

function docCitation(source: ArchitectureSource): string {
  return `（依据：${source.ref}）`;
}

function knowledgeCitation(source: ArchitectureSource): string {
  return source.confirmed ? `（来源：${source.ref}）` : `（来源：${source.ref}，待确认）`;
}

const CHAPTER_KNOWLEDGE_PREFIXES: Record<ArchitectureChapterKey, readonly string[]> = {
  business: ["BP", "BR", "TM", "RL", "BIZ"],
  application: ["BP", "RL", "BIZ"],
  data: ["PN", "BR", "RL"],
  technology: ["PN", "RL", "CONST"],
};

const CHAPTER_STAGE_CATEGORIES: Record<ArchitectureChapterKey, readonly string[]> = {
  business: ["PRD", "UED"],
  application: ["PRD", "UED", "契约与决策"],
  data: ["PRD", "契约与决策"],
  technology: ["契约与决策"],
};

function prefixOf(id: string): string {
  return id.split("-")[0]?.trim().toUpperCase() ?? "";
}

function sourcesForChapter(
  chapter: ArchitectureChapterKey,
  context: ArchitectureContext,
): { knowledge: ArchitectureSource[]; stageDocs: ArchitectureSource[]; pending: ArchitectureSource[] } {
  const prefixes = CHAPTER_KNOWLEDGE_PREFIXES[chapter];
  const categories = CHAPTER_STAGE_CATEGORIES[chapter];
  return {
    knowledge: context.knowledge.filter((source) => prefixes.includes(prefixOf(source.id))),
    stageDocs: context.stageDocs.filter((source) => categories.includes(source.status)),
    pending: context.openQuestions.filter(
      (source) => prefixes.includes(prefixOf(source.id)) || prefixes.includes("RL"),
    ),
  };
}

export function buildLocalArchitectureOutline(params: ArchitectureParams): string {
  const lines = [
    "# 4A 架构基线 - 项目级",
    `- 受众：${params.audience}`,
    `- 详略：${params.detail}`,
    `- 生成范围：${ARCHITECTURE_CHAPTERS.filter((chapter) => params.layers[chapter.key])
      .map((chapter) => chapter.label)
      .join("、") || "无"}`,
    "",
  ];
  ARCHITECTURE_CHAPTERS.forEach((chapter, index) => {
    const included = params.layers[chapter.key];
    lines.push(`${index + 1}. ## ${chapter.label}${included ? "" : "（本次范围未包含，保留待确认缺口）"}`);
    for (const section of ARCHITECTURE_SECTIONS) {
      lines.push(`   - ### ${section}`);
    }
  });
  return lines.join("\n");
}

function chapterLocalLines(
  chapter: ArchitectureChapterKey,
  context: ArchitectureContext,
  assistantLines?: readonly string[],
): string[] {
  const definition = ARCHITECTURE_CHAPTERS.find((item) => item.key === chapter)!;
  const included = context.params.layers[chapter];
  const { knowledge, stageDocs, pending } = sourcesForChapter(chapter, context);
  const pendingSources = [
    ...context.openQuestions,
    ...context.knowledge.filter((source) => !source.confirmed),
  ].filter((source, index, list) => list.findIndex((item) => item.id === source.id) === index);
  const fallback = architectureContextSources(context)[0] ?? null;

  const lines: string[] = [`## ${definition.label}`, ""];

  lines.push("### 现状", "");
  if (!included) {
    lines.push("- 范围：本次生成未包含该层（待确认），如需纳入请重新确认范围。");
  }
  if (knowledge.length > 0) {
    for (const source of knowledge.slice(0, 4)) {
      lines.push(
        `- ${source.id}「${source.title}」${source.body ? ` ${source.body}` : ""}${knowledgeCitation(source)}`,
      );
    }
  }
  if (stageDocs.length > 0) {
    for (const source of stageDocs.slice(0, 3)) {
      lines.push(`- 依据阶段文档《${source.title}》${docCitation(source)}`);
    }
  }
  if (knowledge.length === 0 && stageDocs.length === 0) {
    if (fallback) {
      lines.push(`- 现状：待确认（项目知识库暂无该层可引用的已确认事实；参考${knowledgeCitation(fallback)}）`);
    } else {
      lines.push("- 现状：待关闭（项目知识库暂无该层可引用的事实，请补充调研素材或知识条目）");
    }
  }

  lines.push("", "### 约束", "");
  if (knowledge.length > 0) {
    for (const source of knowledge.slice(0, 3)) {
      lines.push(`- ${source.id} ${source.title}${knowledgeCitation(source)}`);
    }
  } else if (pendingSources.length > 0) {
    lines.push(`- 待确认约束：${pendingSources[0]!.id} ${pendingSources[0]!.title}${knowledgeCitation(pendingSources[0]!)}`);
  } else {
    lines.push("- 约束：待确认（暂无已确认的架构约束，需业务/研发补充）");
  }

  lines.push("", "### 关键决策", "");
  if (context.baseline && context.baseline.content.trim()) {
    lines.push(
      `- 沿用已有 4A 架构基线《${context.baseline.title}》${context.baseline.docId ? `（依据：${context.baseline.docId}@${context.baseline.revision ?? 0}）` : ""}，人工已确认内容不覆盖。`,
    );
  }
  lines.push("- 关键决策：待确认（尚无已确认的架构决策记录，请人工补充并注明依据）");

  lines.push("", "### 待确认缺口", "");
  const gaps: string[] = [];
  if (!included) gaps.push("该层不在本次生成范围内");
  for (const source of pendingSources.slice(0, 3)) {
    gaps.push(`${source.id}「${source.title}」待确认${knowledgeCitation(source)}`);
  }
  if (pending.length > 0 && gaps.length === 0) {
    for (const source of pending.slice(0, 3)) {
      gaps.push(`${source.id}「${source.title}」待确认${knowledgeCitation(source)}`);
    }
  }
  if (assistantLines && assistantLines.length > 0) {
    for (const line of assistantLines.slice(0, 6)) gaps.push(line.replace(/^[-*]\s+/, "").trim());
  }
  for (const gap of context.gaps) {
    if (gaps.length >= 4) break;
    gaps.push(gap);
  }
  if (gaps.length === 0) {
    gaps.push("暂无已列出的待确认缺口，仍需人工复核现状、约束与决策是否完整");
  }
  for (const gap of gaps.slice(0, 6)) {
    if (!gap) continue;
    lines.push(
      gap.includes("来源：") || gap.includes("依据：") ? `- ${gap}` : `- 待确认：${gap}`,
    );
  }
  return lines;
}

/**
 * Deterministic offline 4A baseline draft: always renders the fixed four
 * chapters and their four sections, cites only assembled sources, and marks
 * missing facts / unconfirmed knowledge as 待确认 without inventing systems.
 */
export function buildLocalArchitectureBody(
  context: ArchitectureContext,
  outline?: string,
): string {
  const extraLines = (outline ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- ") && !line.startsWith("- 受众") && !line.startsWith("- 详略") && !line.startsWith("- 生成范围"));
  const blocks: string[] = [];
  for (const chapter of ARCHITECTURE_CHAPTERS) {
    const chapterExtra = extraLines
      .filter((line) => line.includes(chapter.label))
      .map((line) => line.replace(/^-\s*/, ""));
    blocks.push(chapterLocalLines(chapter.key, context, chapterExtra).join("\n"));
  }
  return blocks.join("\n\n").trim();
}

export interface ArchitectureDocMeta {
  project: string;
  docType: string;
  status: WorkshopDocStatus;
  relatedRequirements: string[];
  sourceKnowledgeIds: string[];
  sourceRequirementIds: string[];
  upstreamRevision: string;
  generationMethod: string;
  audience: string;
  detail: string;
  layers: ArchitectureChapterKey[];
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

function splitRefList(value: string): string[] {
  return splitIdList(value).filter((entry) => entry !== "无");
}

function normalizeArchitectureStatus(value: string): WorkshopDocStatus | null {
  for (const status of WORKSHOP_DOC_STATUSES) {
    if (value === status || value.startsWith(`${status} `) || value.startsWith(`${status}·`)) {
      return status;
    }
  }
  return null;
}

export function architectureDocBody(content: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  if (!match || match.index === undefined) return normalized.trim();
  return normalized.slice(match.index + match[0].length).trim();
}

export function parseArchitectureDocMeta(content: string): ArchitectureDocMeta {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  const header = match && match.index !== undefined ? normalized.slice(0, match.index) : normalized;
  const fields = parseHeaderFields(header);
  const versionNote = fieldOf(fields, "状态/版本说明", "版本说明");
  const explicitStatus = normalizeArchitectureStatus(fieldOf(fields, "文档状态"));
  const status = explicitStatus ?? normalizeArchitectureStatus(versionNote) ?? "AI 草稿";
  const scopeRaw = fieldOf(fields, "范围", "生成范围");
  const audienceRaw = fieldOf(fields, "受众");
  let audience = audienceRaw;
  let detail = "";
  if (!audience && scopeRaw) {
    const audienceMatch = /受众[：:]\s*([^；;]+)/.exec(scopeRaw);
    if (audienceMatch) audience = audienceMatch[1]!.trim();
  }
  const detailMatch = /详略[：:]\s*([^；;]+)/.exec(scopeRaw);
  if (detailMatch) detail = detailMatch[1]!.trim();
  const layers = ARCHITECTURE_CHAPTERS.filter(
    (chapter) => !scopeRaw || scopeRaw.includes(chapter.label),
  ).map((chapter) => chapter.key);
  return {
    project: fieldOf(fields, "项目"),
    docType: fieldOf(fields, "文档类型") || ARCHITECTURE_DOC_CATEGORY,
    status,
    relatedRequirements: splitRefList(fieldOf(fields, "关联需求")),
    sourceKnowledgeIds: splitRefList(fieldOf(fields, "来源知识条目")),
    sourceRequirementIds: splitRefList(fieldOf(fields, "来源 REQ")),
    upstreamRevision: fieldOf(fields, "上游 revision"),
    generationMethod: fieldOf(fields, "生成方式"),
    audience,
    detail,
    layers: layers.length > 0 ? layers : ARCHITECTURE_CHAPTERS.map((chapter) => chapter.key),
    body: architectureDocBody(normalized),
  };
}

function joinRefList(values: readonly string[]): string {
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  return cleaned.length > 0 ? [...new Set(cleaned)].join("、") : "无";
}

function stageDocCategoryPrefix(category: string): string {
  if (category === "契约与决策") return "契约";
  if (category === "4A 架构") return "4A 架构";
  return category || "阶段文档";
}

/**
 * `上游 revision` trail recorded in the metadata header. It carries both the
 * stage-doc refs (G5 requires `PRD <docId>@<rev>` / `UED <docId>@<rev>`) and
 * the knowledge-doc refs so later updates can detect upstream changes.
 */
export function buildArchitectureUpstreamRevision(context: ArchitectureContext): string {
  const parts: string[] = [];
  const stageRefs = context.stageDocs
    .filter((source) => source.docId && source.revision !== null && source.revision !== undefined)
    .filter((source) => source.status !== ARCHITECTURE_DOC_CATEGORY)
    .map((source) => `${stageDocCategoryPrefix(source.status)} ${source.docId}@${source.revision}`);
  parts.push(...new Set(stageRefs));
  const knowledgeRefs = context.knowledgeDocs.map(
    (doc) => `知识 ${doc.docId}@${doc.revision}`,
  );
  parts.push(...knowledgeRefs);
  if (context.requirements.length > 0) {
    parts.push(`需求 ${context.requirements.map((source) => source.id).join("、")}`);
  }
  if (context.baseline && context.baseline.docId) {
    parts.push(`既有基线 ${context.baseline.docId}@${context.baseline.revision ?? 0}`);
  }
  return parts.length > 0 ? parts.join("；") : "无（首次生成）";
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
  const bodyIndex = lines.findIndex((line) => /^##\s+正文\s*$/.test(line.trim()));
  if (bodyIndex >= 0) {
    let insertAt = bodyIndex;
    while (insertAt > 0 && lines[insertAt - 1]!.trim() === "") insertAt -= 1;
    lines.splice(insertAt, 0, nextLine);
    return lines.join("\n");
  }
  return `${nextLine}\n${normalized}`;
}

function appendHeaderList(content: string, field: string, additions: readonly string[]): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const pattern = new RegExp(`^\\s*-\\s*${field}\\s*[：:]\\s*(.*)$`, "m");
  const match = pattern.exec(normalized);
  const existing = match ? splitRefList(match[1] ?? "") : [];
  const merged = [...existing];
  for (const entry of additions) {
    const trimmed = entry.trim();
    if (trimmed && trimmed !== "无" && !merged.includes(trimmed)) merged.push(trimmed);
  }
  return replaceHeaderField(normalized, field, joinRefList(merged));
}

export function buildArchitectureDocContent(input: {
  projectName: string;
  params: ArchitectureParams;
  context: ArchitectureContext;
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
  const layers = ARCHITECTURE_CHAPTERS.filter((chapter) => input.params.layers[chapter.key])
    .map((chapter) => chapter.label)
    .join("、");
  const content = buildStageDocContent({
    title: `4A 架构基线 - ${input.projectName.trim() || "项目"}`,
    project: input.projectName,
    relatedRequirements: related,
    category: ARCHITECTURE_DOC_CATEGORY,
    versionNote: `${input.status} · v1`,
    sourceKnowledgeIds,
    upstreamRevision: buildArchitectureUpstreamRevision(input.context),
    generationMethod: "AI 对话生成 · 4A 架构基线",
    body: input.body,
  });
  let next = replaceHeaderField(content, "文档状态", input.status);
  next = replaceHeaderField(
    next,
    "范围",
    `层级：${layers || "无"}；受众：${input.params.audience.trim() || "未填写"}；详略：${input.params.detail}`,
  );
  return next;
}

export function architectureDocTitle(projectName: string): string {
  return `4A 架构基线 - ${projectName.trim() || "项目"}`;
}

/** Moves the status field while preserving body and other header fields. */
export function setArchitectureDocStatus(content: string, status: WorkshopDocStatus): string {
  const rest = (parseHeaderFields(
    content.replace(/\r\n?/g, "\n").split(/^##\s+正文\s*$/m)[0] ?? content,
  )["状态/版本说明"] ?? "")
    .replace(/^(AI 草稿|待审|已定稿)\s*(?:·\s*)?/, "")
    .trim();
  const version = rest ? `${status} · ${rest}` : `${status} · v1`;
  let next = replaceHeaderField(content, "状态/版本说明", version);
  next = replaceHeaderField(next, "文档状态", status);
  return next;
}

/* -------------------------------------------------------------------------- */
/* Chapter parsing                                                            */
/* -------------------------------------------------------------------------- */

export interface ParsedArchitectureChapter {
  key: ArchitectureChapterKey;
  label: string;
  present: boolean;
  sections: Partial<Record<ArchitectureSectionKey, string>>;
  missingSections: ArchitectureSectionKey[];
  citations: string[];
  pending: boolean;
  raw: string;
}

const CHAPTER_LABEL_MAP = new Map<string, ArchitectureChapterKey>(
  ARCHITECTURE_CHAPTERS.map((chapter) => [chapter.label, chapter.key]),
);

function sectionKeyOf(heading: string): ArchitectureSectionKey | null {
  if (heading.includes("待确认") || heading.includes("缺口")) return "待确认缺口";
  if (heading.includes("关键决策") || heading.includes("决策")) return "关键决策";
  if (heading.includes("约束")) return "约束";
  if (heading.includes("现状")) return "现状";
  return null;
}

/**
 * Parses the four fixed chapters and their four sections from a 4A baseline
 * document. Missing chapters/sections are reported so the UI and self-check
 * can flag an incomplete baseline explicitly.
 */
export function parseArchitectureChapters(content: string): ParsedArchitectureChapter[] {
  const body = architectureDocBody(content);
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const rawChapters = new Map<ArchitectureChapterKey, string[]>();
  let currentChapter: ArchitectureChapterKey | null = null;
  for (const line of lines) {
    const chapterMatch = /^##\s+(.+?)\s*$/.exec(line.trim());
    if (chapterMatch) {
      const heading = chapterMatch[1]!.replace(/（.*）$/, "").trim();
      currentChapter = CHAPTER_LABEL_MAP.get(heading) ?? null;
      if (currentChapter) rawChapters.set(currentChapter, []);
      continue;
    }
    if (currentChapter) rawChapters.get(currentChapter)!.push(line);
  }
  return ARCHITECTURE_CHAPTERS.map((chapter) => {
    const rawLines = rawChapters.get(chapter.key);
    const raw = rawLines ? rawLines.join("\n").trim() : "";
    const sections: Partial<Record<ArchitectureSectionKey, string>> = {};
    if (rawLines) {
      let currentSection: ArchitectureSectionKey | null = null;
      let buffer: string[] = [];
      const flush = () => {
        if (currentSection) sections[currentSection] = buffer.join("\n").trim();
        buffer = [];
      };
      for (const line of rawLines) {
        const sectionMatch = /^###\s+(.+?)\s*$/.exec(line.trim());
        if (sectionMatch) {
          flush();
          currentSection = sectionKeyOf(sectionMatch[1]!);
          continue;
        }
        if (currentSection) buffer.push(line);
      }
      flush();
    }
    const present = rawLines !== undefined;
    const missingSections = ARCHITECTURE_SECTIONS.filter(
      (section) => !sections[section] || sections[section]!.trim() === "",
    );
    return {
      key: chapter.key,
      label: chapter.label,
      present,
      sections,
      missingSections,
      citations: extractWorkshopCitations(raw),
      pending: /待确认|待补充|OQ-/.test(raw),
      raw,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Pre-finalize self-check                                                    */
/* -------------------------------------------------------------------------- */

export type ArchitectureCheckIssueKind =
  | "missing_chapters"
  | "missing_sections"
  | "missing_sources"
  | "unknown_source"
  | "unconfirmed_item"
  | "sensitive_info";

export interface ArchitectureCheckIssue {
  kind: ArchitectureCheckIssueKind;
  severity: "warning" | "info";
  message: string;
}

export interface ArchitectureCheckResult {
  ok: boolean;
  issues: ArchitectureCheckIssue[];
  chapters: ParsedArchitectureChapter[];
  citedSources: string[];
}

const ID_LIKE_PATTERN = /^[A-Z]{2,4}-\d+(?:@\d+)?$/i;

export function checkArchitectureDocument(input: {
  meta: ArchitectureDocMeta;
  content?: string;
  catalog?: DocsCatalog | null;
  context?: ArchitectureContext | null;
}): ArchitectureCheckResult {
  const { meta } = input;
  const content = input.content ?? "";
  const body = architectureDocBody(content || meta.body);
  const chapters = parseArchitectureChapters(content || meta.body);
  const issues: ArchitectureCheckIssue[] = [];
  const citedSources = extractWorkshopCitations(body);

  const missingChapters = chapters.filter((chapter) => !chapter.present);
  if (missingChapters.length > 0) {
    issues.push({
      kind: "missing_chapters",
      severity: "warning",
      message: `缺少固定章节：${missingChapters.map((chapter) => chapter.label).join("、")}。`,
    });
  }
  for (const chapter of chapters) {
    if (!chapter.present) continue;
    if (chapter.missingSections.length > 0) {
      issues.push({
        kind: "missing_sections",
        severity: "warning",
        message: `${chapter.label} 缺少小节：${chapter.missingSections.join("、")}。`,
      });
    }
  }

  const known = new Set<string>();
  for (const id of [
    ...meta.sourceKnowledgeIds,
    ...meta.relatedRequirements,
    ...meta.sourceRequirementIds,
  ]) {
    if (id.trim()) known.add(id.trim().toUpperCase());
  }
  for (const match of meta.upstreamRevision.matchAll(/([A-Za-z0-9_-]+)@(\d+)/g)) {
    known.add(`${match[1]}@${match[2]}`.toUpperCase());
    known.add(match[1]!.toUpperCase());
  }
  if (input.context) {
    for (const source of architectureContextSources(input.context)) {
      known.add(source.id.toUpperCase());
      known.add(source.ref.toUpperCase());
    }
    for (const doc of input.context.knowledgeDocs) {
      known.add(doc.docId.toUpperCase());
      known.add(`${doc.docId}@${doc.revision}`.toUpperCase());
    }
  }
  if (input.catalog) {
    for (const entry of allKnowledgeEntries(input.catalog)) known.add(entry.id.toUpperCase());
    for (const doc of input.catalog.stageDocs) {
      if (doc.docId) {
        known.add(doc.docId.toUpperCase());
        known.add(`${doc.docId}@${doc.revision ?? 0}`.toUpperCase());
      }
    }
    for (const category of input.catalog.knowledge) {
      for (const doc of category.documents) {
        known.add(doc.id.toUpperCase());
        known.add(`${doc.id}@${doc.revision}`.toUpperCase());
      }
    }
  }

  if (citedSources.length === 0) {
    issues.push({
      kind: "missing_sources",
      severity: "warning",
      message: "正文缺少来源引用，请为关键事实补充（来源：知识条目 ID / 依据：docId@revision）。",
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
    for (const source of architecturePendingSources(input.context)) pendingIds.add(source.id.toUpperCase());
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
    issues.push({
      kind: "sensitive_info",
      severity: meta.audience.includes("客户") || meta.audience.includes("对外") ? "warning" : "info",
      message: `正文包含内部标识/信息：${[...sensitiveHits].join("、")}，对外分享前请脱敏。`,
    });
  }

  return {
    ok: issues.every((issue) => issue.severity !== "warning"),
    issues,
    chapters,
    citedSources,
  };
}

/* -------------------------------------------------------------------------- */
/* Assistant prompt                                                           */
/* -------------------------------------------------------------------------- */

export function buildArchitectureAssistantMessage(input: {
  mode: "outline" | "body" | "update";
  context: ArchitectureContext;
  outline?: string;
  body?: string;
  instruction?: string;
  changes?: readonly ArchitectureChangeItem[];
}): string {
  const { context } = input;
  const includedLayers = ARCHITECTURE_CHAPTERS.filter((chapter) => context.params.layers[chapter.key])
    .map((chapter) => chapter.label)
    .join("、");
  const lines: string[] = [
    `【任务】生成或更新项目「${context.projectName}」的项目级 4A 架构基线文档。`,
    `【参数】受众：${context.params.audience}；详略：${context.params.detail}；纳入层级：${includedLayers || "无"}。`,
  ];
  if (context.params.instruction.trim()) {
    lines.push(`【补充指令】${context.params.instruction.trim()}`);
  }
  lines.push(
    "",
    "【固定结构】必须包含四章：业务架构、应用架构、数据架构、技术架构；每章包含小节：现状、约束、关键决策、待确认缺口。",
  );
  lines.push("", "【依据来源】");
  if (context.knowledge.length > 0) {
    lines.push("知识条目：");
    for (const source of context.knowledge) lines.push(sourceBullet(source));
  }
  if (context.openQuestions.length > 0) {
    lines.push("未决 OQ：");
    for (const source of context.openQuestions) {
      lines.push(`- ${source.id} ${source.title}（待确认，来源：${source.ref}）`);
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
    for (const source of context.stageDocs) {
      lines.push(`- ${source.title}（依据：${source.ref}）`);
    }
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
    "- 只使用以上依据，不编造不存在的系统、接口、数据、指标或结论；缺失信息写「待确认」或「（待补充：需要确认的事实）」。",
    "- 未确认知识或未决 OQ 必须标注「待确认」，不得写成已确认结论。",
    "- 关键事实后标注来源，例如（来源：BR-001）或（依据：docId@revision）。",
    "- 不输出 HTML 注释或流程标记。",
    "",
  );
  if (input.mode === "outline") {
    lines.push("【输出】请先输出 4A 架构基线大纲（四章及每章的现状/约束/关键决策/待确认缺口），只输出大纲。");
  } else if (input.mode === "body") {
    lines.push(
      "【已确认大纲】",
      input.outline?.trim() || buildLocalArchitectureOutline(context.params),
      "",
      "【输出】请按大纲输出四章正文 Markdown，每章包含 ### 现状 / ### 约束 / ### 关键决策 / ### 待确认缺口，只输出正文。",
    );
  } else {
    lines.push(
      "【已有基线】",
      input.body?.trim() || "（无）",
      "",
      "【上游变更】",
      ...(input.changes && input.changes.length > 0
        ? input.changes.map(
            (item) =>
              `- ${item.operation === "add" ? "新增" : item.operation === "remove" ? "删除" : "修改"}：${item.title}（${item.basisRef}，影响章节：${item.affectedChapters
                .map((key) => ARCHITECTURE_CHAPTERS.find((chapter) => chapter.key === key)?.label ?? key)
                .join("、")}）`,
          )
        : ["- 未检测到上游变更"]),
      "",
      `【修改意见】${input.instruction?.trim() || "请仅针对受影响的章节给出修订建议，保留人工已确认内容，不要重写未受影响章节。"}`,
      "",
      "【输出】请输出受影响章节的修订建议（按 ## 章节标题 + ### 小节组织），只输出修订内容，不要覆盖人工内容；必须保留人工已确认内容。",
    );
  }
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* Incremental change detection                                               */
/* -------------------------------------------------------------------------- */

export interface ArchitectureUpstreamRef {
  kind: string;
  docId: string;
  revision: number;
  raw: string;
}

/** Parses `docId@revision` references out of an `上游 revision` header string. */
export function parseArchitectureUpstreamRefs(value: string): ArchitectureUpstreamRef[] {
  const refs: ArchitectureUpstreamRef[] = [];
  const seen = new Set<string>();
  const pattern =
    /(?:(调研成稿|会议纪要|PRD|UED|契约|4A 架构|知识|既有基线|需求)\s+)?([A-Za-z0-9_-]+)@(\d+)/g;
  for (const match of value.matchAll(pattern)) {
    const kind = match[1]?.trim() || "";
    const docId = match[2] ?? "";
    const revision = Number.parseInt(match[3] ?? "", 10);
    if (!docId || !Number.isFinite(revision)) continue;
    const key = `${docId}@${revision}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ kind, docId, revision, raw: match[0] });
  }
  return refs;
}

export type ArchitectureChangeOperation = "add" | "modify" | "remove";

export interface ArchitectureChangeItem {
  kind: "stage_doc" | "knowledge_doc" | "requirement" | "impact";
  operation: ArchitectureChangeOperation;
  id: string;
  title: string;
  category: string;
  fromRevision: number | null;
  toRevision: number | null;
  reason: string;
  basisRef: string;
  affectedChapters: ArchitectureChapterKey[];
  detail?: string;
}

export interface ArchitectureChangeSet {
  baseline: { docId: string; title: string; revision: number | null; upstreamRevision: string } | null;
  recordedRefs: ArchitectureUpstreamRef[];
  items: ArchitectureChangeItem[];
  affectedChapters: ArchitectureChapterKey[];
  changed: boolean;
  summary: string;
}

export interface ArchitectureImpactConclusion {
  requirementId: string;
  conclusion: string;
  changed: boolean;
  targetChapters?: readonly string[];
  prdRef?: string;
  uedRef?: string;
}

const CATEGORY_CHAPTERS: Record<string, ArchitectureChapterKey[]> = {
  PRD: ["business", "application", "data"],
  UED: ["application"],
  契约与决策: ["application", "data", "technology"],
  "4A 架构": ["technology"],
  调研成稿: ["business", "application"],
  会议纪要: ["business", "application"],
};

function chaptersFromLabels(labels: readonly string[] | undefined): ArchitectureChapterKey[] {
  if (!labels || labels.length === 0) return ARCHITECTURE_CHAPTERS.map((chapter) => chapter.key);
  const keys = ARCHITECTURE_CHAPTERS.filter((chapter) => labels.includes(chapter.label)).map(
    (chapter) => chapter.key,
  );
  return keys.length > 0 ? keys : ["technology"];
}

function uniqueChapters(values: readonly ArchitectureChapterKey[]): ArchitectureChapterKey[] {
  return ARCHITECTURE_CHAPTERS.filter((chapter) => values.includes(chapter.key)).map(
    (chapter) => chapter.key,
  );
}

/**
 * Detects upstream changes since the baseline's recorded revision trail:
 * changed/added/removed stage docs (PRD/UED/契约), changed knowledge docs
 * (from `DocsKnowledgeChanges` and catalog document revisions), new related
 * requirements, and G5 architecture impact conclusions marked changed.
 */
export function detectArchitectureChanges(input: {
  baseline: { docId: string; title: string; revision: number | null; content: string } | null;
  catalog: DocsCatalog | null;
  requirements?: readonly WorkbenchRequirement[];
  knowledgeChanges?: DocsKnowledgeChanges | null;
  impacts?: readonly ArchitectureImpactConclusion[];
}): ArchitectureChangeSet {
  const baselineMeta = input.baseline
    ? parseArchitectureDocMeta(input.baseline.content)
    : null;
  const upstreamRevision = baselineMeta?.upstreamRevision ?? "";
  const recordedRefs = parseArchitectureUpstreamRefs(upstreamRevision);
  const recorded = new Map<string, ArchitectureUpstreamRef>();
  for (const ref of recordedRefs) recorded.set(`${ref.kind}|${ref.docId}`, ref);

  const items: ArchitectureChangeItem[] = [];
  const catalog = input.catalog;

  const currentStageDocs = (catalog?.stageDocs ?? []).filter((doc) =>
    Object.prototype.hasOwnProperty.call(CATEGORY_CHAPTERS, doc.category),
  );
  const currentStageIds = new Set<string>();
  for (const doc of currentStageDocs) {
    if (!doc.docId) continue;
    currentStageIds.add(doc.docId);
    const prefix = stageDocCategoryPrefix(doc.category);
    const prior =
      recorded.get(`${prefix}|${doc.docId}`) ??
      recordedRefs.find((ref) => ref.docId === doc.docId);
    const currentRevision = doc.revision ?? 0;
    if (!prior) {
      items.push({
        kind: "stage_doc",
        operation: "add",
        id: doc.docId,
        title: doc.docTitle,
        category: doc.category,
        fromRevision: null,
        toRevision: currentRevision,
        reason: `新增或首次纳入的 ${doc.category} 文档`,
        basisRef: `${doc.docId}@${currentRevision}`,
        affectedChapters: CATEGORY_CHAPTERS[doc.category] ?? ["technology"],
      });
    } else if (prior.revision !== currentRevision) {
      items.push({
        kind: "stage_doc",
        operation: "modify",
        id: doc.docId,
        title: doc.docTitle,
        category: doc.category,
        fromRevision: prior.revision,
        toRevision: currentRevision,
        reason: `${doc.category} 文档 revision 由 ${prior.revision} 更新到 ${currentRevision}`,
        basisRef: `${doc.docId}@${currentRevision}`,
        affectedChapters: CATEGORY_CHAPTERS[doc.category] ?? ["technology"],
      });
    }
  }
  for (const ref of recordedRefs) {
    if (ref.kind === "需求" || ref.kind === "既有基线" || ref.kind === "知识") continue;
    if (ref.docId === input.baseline?.docId) continue;
    if (!currentStageIds.has(ref.docId)) {
      items.push({
        kind: "stage_doc",
        operation: "remove",
        id: ref.docId,
        title: ref.docId,
        category: ref.kind,
        fromRevision: ref.revision,
        toRevision: null,
        reason: `基线记录的 ${ref.kind} 文档 ${ref.docId} 已不在项目阶段文档中（删除/归档）`,
        basisRef: `${ref.docId}@${ref.revision}`,
        affectedChapters: CATEGORY_CHAPTERS[ref.kind === "契约" ? "契约与决策" : ref.kind] ?? [
          "technology",
        ],
      });
    }
  }

  if (catalog) {
    for (const category of catalog.knowledge) {
      for (const doc of category.documents) {
        if (!doc.id) continue;
        const prior = recorded.get(`知识|${doc.id}`) ?? recordedRefs.find((ref) => ref.docId === doc.id);
        const currentRevision = doc.revision ?? 0;
        if (!prior) continue;
        if (prior.revision === currentRevision) continue;
        items.push({
          kind: "knowledge_doc",
          operation: "modify",
          id: doc.id,
          title: doc.title || category.title,
          category: category.title,
          fromRevision: prior.revision,
          toRevision: currentRevision,
          reason: `知识文档「${category.title}」revision 由 ${prior.revision} 更新到 ${currentRevision}`,
          basisRef: `${doc.id}@${currentRevision}`,
          affectedChapters: ["business", "data"],
        });
      }
    }
  }
  if (input.knowledgeChanges) {
    for (const [entryId, change] of Object.entries(input.knowledgeChanges.entries)) {
      if (change.change === "unchanged") continue;
      const docId = change.docId;
      if (!docId) continue;
      const existing = items.find((item) => item.kind === "knowledge_doc" && item.id === docId);
      if (existing) {
        existing.detail = `${existing.detail ? `${existing.detail}；` : ""}${entryId} ${
          change.change === "added" ? "新增" : "修订"
        }`;
        continue;
      }
      const prior = recorded.get(`知识|${docId}`);
      if (prior && prior.revision >= change.revision) continue;
      const category = categoriesForEntry(catalog, entryId);
      items.push({
        kind: "knowledge_doc",
        operation: change.change === "added" ? "add" : "modify",
        id: docId,
        title: category?.title || docId,
        category: category?.title || "业务知识",
        fromRevision: prior?.revision ?? null,
        toRevision: change.revision,
        reason: `知识条目 ${entryId} ${change.change === "added" ? "新增" : "修订"}（revision ${change.revision}）`,
        basisRef: `${docId}@${change.revision}`,
        affectedChapters: ["business", "data"],
        detail: entryId,
      });
    }
  }

  const baselineRequirements = upperSet(baselineMeta?.relatedRequirements ?? []);
  if (input.requirements) {
    for (const row of input.requirements) {
      if (baselineRequirements.size > 0 && baselineRequirements.has(row.id.toUpperCase())) continue;
      items.push({
        kind: "requirement",
        operation: "add",
        id: row.id,
        title: row.title,
        category: "关联需求",
        fromRevision: null,
        toRevision: null,
        reason: `自上次基线以来关联了新需求 ${row.id}（状态：${row.status || "未知"}）`,
        basisRef: row.id,
        affectedChapters: ARCHITECTURE_CHAPTERS.map((chapter) => chapter.key),
      });
    }
  }

  for (const impact of input.impacts ?? []) {
    if (!impact.changed) continue;
    const chapters = chaptersFromLabels(impact.targetChapters);
    const refs = [impact.prdRef, impact.uedRef].filter((value): value is string => Boolean(value));
    items.push({
      kind: "impact",
      operation: "modify",
      id: impact.requirementId,
      title: `契约确认架构影响：${impact.requirementId}`,
      category: "架构影响结论",
      fromRevision: null,
      toRevision: null,
      reason: impact.conclusion || "契约确认判定涉及架构变更",
      basisRef: refs.length > 0 ? refs.join("；") : impact.requirementId,
      affectedChapters: chapters,
      detail: impact.conclusion,
    });
  }

  const affectedChapters = uniqueChapters(items.flatMap((item) => item.affectedChapters));
  const changed = items.length > 0;
  const summary = changed
    ? `检测到 ${items.length} 项上游变更，影响章节：${affectedChapters
        .map((key) => ARCHITECTURE_CHAPTERS.find((chapter) => chapter.key === key)?.label ?? key)
        .join("、")}`
    : "未检测到自上次基线以来的上游变更";

  return {
    baseline: input.baseline
      ? {
          docId: input.baseline.docId,
          title: input.baseline.title,
          revision: input.baseline.revision,
          upstreamRevision,
        }
      : null,
    recordedRefs,
    items,
    affectedChapters,
    changed,
    summary,
  };
}

function categoriesForEntry(
  catalog: DocsCatalog | null,
  entryId: string,
): DocsKnowledgeCategory | null {
  if (!catalog) return null;
  for (const category of catalog.knowledge) {
    if (category.entries.some((entry) => entry.id.toUpperCase() === entryId.toUpperCase())) {
      return category;
    }
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Revision draft (human-edit preserving)                                     */
/* -------------------------------------------------------------------------- */

function chapterLabel(key: ArchitectureChapterKey): string {
  return ARCHITECTURE_CHAPTERS.find((chapter) => chapter.key === key)?.label ?? key;
}

function changeBlockLines(input: {
  chapter: ArchitectureChapterKey;
  changes: readonly ArchitectureChangeItem[];
  upstreamRevision: string;
  assistantLines?: readonly string[];
}): string[] {
  const relevant = input.changes.filter((item) => item.affectedChapters.includes(input.chapter));
  const groups: Record<ArchitectureChangeOperation, string[]> = {
    add: [],
    modify: [],
    remove: [],
  };
  for (const item of relevant) {
    const label = item.operation === "add" ? "新增" : item.operation === "remove" ? "删除" : "修改";
    const range =
      item.fromRevision !== null && item.toRevision !== null
        ? ` revision ${item.fromRevision} → ${item.toRevision}`
        : item.toRevision !== null
          ? ` revision ${item.toRevision}`
          : "";
    groups[item.operation].push(
      `- ${label}：${item.title}${range}（依据：${item.basisRef}；${item.reason}）`,
    );
  }
  const lines = [
    "### 变更记录（AI 草稿）",
    `<!-- 4a:change chapter=${input.chapter} upstream=${encodeURIComponent(input.upstreamRevision)} -->`,
  ];
  if (groups.add.length > 0) lines.push(...groups.add);
  if (groups.modify.length > 0) lines.push(...groups.modify);
  if (groups.remove.length > 0) lines.push(...groups.remove);
  if ((input.assistantLines ?? []).length > 0) {
    lines.push("- AI 修订建议（待人工确认）：");
    for (const line of (input.assistantLines ?? []).slice(0, 8)) {
      lines.push(`  - ${line.replace(/^[-*]\s+/, "").trim()}`);
    }
  }
  if (relevant.length === 0) {
    lines.push("- 上游变更依据：待补充");
  }
  lines.push("<!-- 说明：保留本节人工内容，确认后仅更新该变更记录块 -->");
  return lines;
}

function assistantLinesByChapter(
  reply: string | undefined,
): Map<ArchitectureChapterKey, string[]> {
  const map = new Map<ArchitectureChapterKey, string[]>();
  if (!reply || !reply.trim()) return map;
  const lines = reply.replace(/\r\n?/g, "\n").split("\n");
  let current: ArchitectureChapterKey | null = null;
  for (const raw of lines) {
    const heading = /^#{2,3}\s+(.+?)\s*$/.exec(raw.trim());
    if (heading) {
      const label = heading[1]!.replace(/（.*）$/, "").replace(/^###\s*/, "").trim();
      const found = ARCHITECTURE_CHAPTERS.find(
        (chapter) => label === chapter.label || label.includes(chapter.label),
      );
      if (found) current = found.key;
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (!current) continue;
    const list = map.get(current) ?? [];
    if (list.length < 6) list.push(trimmed);
    map.set(current, list);
  }
  return map;
}

function replaceChapterBlock(
  lines: string[],
  chapter: ArchitectureChapterKey,
  blockLines: readonly string[],
): string[] {
  const label = chapterLabel(chapter);
  const markerPattern = new RegExp(`<!--\\s*4a:change\\s+chapter=${chapter}\\b`);
  const chapterIndex = lines.findIndex(
    (line) => new RegExp(`^##\\s+${label}\\s*$`).test(line.trim()),
  );
  if (chapterIndex < 0) {
    const next = [...lines];
    while (next.length > 0 && next[next.length - 1]!.trim() === "") next.pop();
    return [...next, "", `## ${label}`, "", ...blockLines];
  }
  let chapterEnd = lines.length;
  for (let index = chapterIndex + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index]!.trim())) {
      chapterEnd = index;
      break;
    }
  }
  const markerIndex = lines.findIndex(
    (line, index) => index > chapterIndex && index < chapterEnd && markerPattern.test(line),
  );
  if (markerIndex >= 0) {
    let start = markerIndex;
    if (start > chapterIndex + 1 && /^###\s+变更记录/.test(lines[start - 1]!.trim())) start -= 1;
    let end = markerIndex + 1;
    while (end < chapterEnd && !/^#{2,3}\s+/.test(lines[end]!.trim())) end += 1;
    while (end > markerIndex + 1 && lines[end - 1]!.trim() === "") end -= 1;
    const next = [...lines];
    next.splice(start, end - start, ...blockLines);
    return next;
  }
  let insertAt = chapterEnd;
  while (insertAt > chapterIndex + 1 && lines[insertAt - 1]!.trim() === "") insertAt -= 1;
  const next = [...lines];
  next.splice(insertAt, 0, "", ...blockLines);
  return next;
}

/**
 * Builds the new revision for an existing 4A baseline from detected changes.
 * Only the managed `### 变更记录（AI 草稿）` block is inserted/replaced under
 * affected chapters; all human-authored chapter content is preserved. Header
 * lists are append-only and `上游 revision` is updated to the new trail.
 */
export function buildArchitectureUpdateContent(input: {
  existingContent: string;
  context: ArchitectureContext;
  changes: readonly ArchitectureChangeItem[];
  upstreamRevision: string;
  assistantReply?: string;
  addRequirements?: readonly string[];
  addKnowledgeIds?: readonly string[];
}): { content: string; changed: boolean; affectedChapters: ArchitectureChapterKey[] } {
  const original = input.existingContent.replace(/\r\n?/g, "\n");
  const affected = uniqueChapters(input.changes.flatMap((item) => item.affectedChapters));
  if (input.changes.length === 0) {
    return { content: original, changed: false, affectedChapters: [] };
  }
  const assistantMap = assistantLinesByChapter(input.assistantReply);
  let lines = original.split("\n");
  for (const chapter of affected) {
    const block = changeBlockLines({
      chapter,
      changes: input.changes,
      upstreamRevision: input.upstreamRevision,
      assistantLines: assistantMap.get(chapter),
    });
    lines = replaceChapterBlock(lines, chapter, block);
  }
  let content = lines.join("\n");
  content = replaceHeaderField(content, "上游 revision", input.upstreamRevision);
  if (input.addRequirements && input.addRequirements.length > 0) {
    content = appendHeaderList(content, "关联需求", input.addRequirements);
  }
  if (input.addKnowledgeIds && input.addKnowledgeIds.length > 0) {
    content = appendHeaderList(content, "来源知识条目", input.addKnowledgeIds);
  }
  return { content, changed: content !== original, affectedChapters: affected };
}

/* -------------------------------------------------------------------------- */
/* Knowledge / OQ write-back suggestions                                      */
/* -------------------------------------------------------------------------- */

export interface ArchitectureWritebackSuggestion {
  key: string;
  entryId: string;
  categoryKey: string;
  categoryTitle: string;
  docId: string;
  docTitle: string;
  title: string;
  content: string;
  kind: "new" | "update" | "oq";
  source: string;
  relatedRequirements: string[];
  existingStatus: string | null;
  conflict: boolean;
  conflictReason: string | null;
}

function knowledgeCategories(catalog: DocsCatalog | null): DocsKnowledgeCategory[] {
  return catalog ? [...catalog.knowledge] : [];
}

function pickCategory(
  catalog: DocsCatalog | null,
  kind: "knowledge" | "oq",
): DocsKnowledgeCategory | null {
  const categories = knowledgeCategories(catalog);
  if (kind === "oq") {
    return (
      categories.find(
        (category) => category.prefix.toUpperCase() === "OQ" || category.key.toLowerCase() === "oq",
      ) ?? null
    );
  }
  return (
    categories.find(
      (category) => category.prefix.toUpperCase() !== "OQ" && category.key.toLowerCase() !== "oq",
    ) ??
    categories[0] ??
    null
  );
}

function nextSuggestionId(
  catalog: DocsCatalog | null,
  category: DocsKnowledgeCategory,
  offset: number,
): string {
  const base = nextEntryIdForCategory(catalog, category);
  if (offset === 0) return base;
  const match = /^([A-Z]+-)(\d+)$/.exec(base);
  if (!match) return `${base}-${offset + 1}`;
  const current = Number.parseInt(match[2] ?? "0", 10);
  return `${match[1]}${String(current + offset).padStart(3, "0")}`;
}

/**
 * Suggestions for `02 业务知识` / `OQ-` write-back discovered while generating
 * or updating the 4A baseline: changed upstream artifacts become knowledge
 * entries (待确认 by default), changed G5 impact conclusions become open
 * questions, and existing unconfirmed entries get a source-only update.
 * Confirmed entries are never silently overwritten; conflicts are flagged.
 */
export function buildArchitectureWritebackSuggestions(input: {
  changes: ArchitectureChangeSet;
  context: ArchitectureContext;
  catalog: DocsCatalog | null;
  baselineDocId?: string | null;
  assistantText?: string;
}): ArchitectureWritebackSuggestion[] {
  const suggestions: ArchitectureWritebackSuggestion[] = [];
  const existingEntries = new Map(
    allKnowledgeEntries(input.catalog).map((entry) => [entry.id.toUpperCase(), entry]),
  );
  const baselineRef = input.baselineDocId ? `4A 架构基线：${input.baselineDocId}` : "";
  const counterByCategory = new Map<string, number>();
  const allocate = (category: DocsKnowledgeCategory, entryId?: string): string => {
    if (entryId) return entryId;
    const offset = counterByCategory.get(category.key) ?? 0;
    counterByCategory.set(category.key, offset + 1);
    return nextSuggestionId(input.catalog, category, offset);
  };

  const addSuggestion = (inputSuggestion: {
    category: DocsKnowledgeCategory;
    entryId?: string;
    title: string;
    content: string;
    kind: "new" | "update" | "oq";
    source: string;
    relatedRequirements: readonly string[];
  }): void => {
    const doc = categoryDocForWriteback(inputSuggestion.category);
    if (!doc) return;
    const entryId = allocate(inputSuggestion.category, inputSuggestion.entryId);
    const existing = existingEntries.get(entryId.toUpperCase());
    const existingStatus = existing?.status ?? null;
    const confirmed = existingStatus === "已确认";
    const differs =
      Boolean(existing) &&
      (existing!.title.trim() !== inputSuggestion.title.trim() ||
        existing!.content.trim() !== inputSuggestion.content.trim());
    const conflict = confirmed && differs;
    if (suggestions.some((item) => item.entryId === entryId)) return;
    suggestions.push({
      key: `${entryId}-${suggestions.length}`,
      entryId,
      categoryKey: inputSuggestion.category.key,
      categoryTitle: inputSuggestion.category.title,
      docId: doc.id,
      docTitle: doc.title,
      title: inputSuggestion.title.trim() || existing?.title || entryId,
      content: inputSuggestion.content.trim() || existing?.content || "",
      kind: existing ? "update" : inputSuggestion.kind,
      source: mergeKnowledgeSource(existing?.source ?? "", [
        inputSuggestion.source,
        baselineRef,
        ...inputSuggestion.relatedRequirements.map((id) => `需求：${id}`),
      ]),
      relatedRequirements: [
        ...new Set([...(existing?.relatedRequirements ?? []), ...inputSuggestion.relatedRequirements]),
      ],
      existingStatus,
      conflict,
      conflictReason: conflict
        ? `与已确认知识条目 ${entryId} 不一致，覆盖前需人工显式确认`
        : null,
    });
  };

  const knowledgeCategory = pickCategory(input.catalog, "knowledge");
  const oqCategory = pickCategory(input.catalog, "oq");

  for (const change of input.changes.items) {
    if (change.kind === "stage_doc" || change.kind === "knowledge_doc") {
      if (!knowledgeCategory) continue;
      const related = input.context.requirements.map((source) => source.id);
      addSuggestion({
        category: knowledgeCategory,
        title: `${change.category} 架构事实：${change.title}`,
        content: `${change.reason}；请确认是否形成新的业务规则/约束（来源 ${change.basisRef}）。`,
        kind: "new",
        source: `依据：${change.basisRef}`,
        relatedRequirements: related.slice(0, 4),
      });
    }
    if (change.kind === "impact" && oqCategory) {
      addSuggestion({
        category: oqCategory,
        title: `架构影响待确认：${change.id}`,
        content: change.detail || change.reason,
        kind: "oq",
        source: `依据：${change.basisRef}`,
        relatedRequirements: [change.id],
      });
      continue;
    }
    if (change.kind === "impact" && !oqCategory && knowledgeCategory) {
      addSuggestion({
        category: knowledgeCategory,
        title: `架构影响待确认：${change.id}`,
        content: change.detail || change.reason,
        kind: "new",
        source: `依据：${change.basisRef}`,
        relatedRequirements: [change.id],
      });
    }
  }

  // Unconfirmed knowledge / OQ encountered during generation get a
  // source-only update suggestion so humans can confirm or extend them.
  for (const source of architecturePendingSources(input.context)) {
    if (!knowledgeCategory) continue;
    const entry = existingEntries.get(source.id.toUpperCase());
    if (!entry) continue;
    if (entry.status === "已确认") continue;
    const category = categoryForEntry(input.catalog, entry.id) ?? knowledgeCategory;
    addSuggestion({
      category,
      entryId: entry.id,
      title: entry.title,
      content: entry.content,
      kind: entry.id.toUpperCase().startsWith("OQ-") ? "oq" : "update",
      source: baselineRef || `4A 架构基线`,
      relatedRequirements: entry.relatedRequirements,
    });
  }

  // Explicit assistant proposals formatted as `建议回写：<类别>|<标题>|<内容>|<来源>`.
  if (input.assistantText) {
    for (const rawLine of input.assistantText.replace(/\r\n?/g, "\n").split("\n")) {
      const match = /建议回写[：:]\s*(.+)$/.exec(rawLine.trim());
      if (!match) continue;
      const parts = (match[1] ?? "").split("|").map((part) => part.trim());
      const title = parts[1] || parts[0] || "";
      if (!title) continue;
      const isOq = /^(待确认问题|OQ)$/i.test(parts[0] ?? "") || title.startsWith("OQ-");
      const category = isOq ? oqCategory : knowledgeCategory;
      if (!category) continue;
      addSuggestion({
        category,
        title,
        content: parts[2] || `由 4A 架构维护发现：${title}`,
        kind: isOq ? "oq" : "new",
        source: parts[3] || "4A 架构基线维护",
        relatedRequirements: input.context.requirements.map((source) => source.id).slice(0, 4),
      });
    }
  }

  return suggestions.filter((suggestion) => suggestion.docId);
}

/**
 * Applies one human-confirmed write-back suggestion to the current knowledge
 * doc content. Existing source links are kept and the confirmed status of an
 * existing entry is preserved (new entries start as 待确认).
 */
export function applyArchitectureWriteback(input: {
  suggestion: ArchitectureWritebackSuggestion;
  currentContent: string;
}): string {
  const status = input.suggestion.existingStatus ?? "待确认";
  return upsertKnowledgeEntry(input.currentContent, {
    id: input.suggestion.entryId,
    title: input.suggestion.title,
    content: input.suggestion.content,
    source: input.suggestion.source,
    relatedRequirements: input.suggestion.relatedRequirements,
    status,
  });
}

/** Re-exports used by the UI/tests to classify knowledge sources consistently. */
export function isArchitectureBaselineDoc(doc: DocsStageDoc): boolean {
  return doc.category === ARCHITECTURE_DOC_CATEGORY && Boolean(doc.docId);
}

export function architectureBaselineDocsFromCatalog(catalog: DocsCatalog | null): DocsStageDoc[] {
  if (!catalog) return [];
  return catalog.stageDocs
    .filter((doc) => isArchitectureBaselineDoc(doc))
    .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0));
}
