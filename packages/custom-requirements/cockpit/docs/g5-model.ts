import type { AnalysisPackage } from "./analysis-model";
import {
  allKnowledgeEntries,
  buildStageDocContent,
  type DocsCatalog,
  type DocsKnowledgeEntry,
} from "./model";
import { prdRequirementReferences, stageDocHeaderField } from "./prd-model";
import {
  extractAssetIds,
  parsePrdSpec,
  type PrdSpec,
  type SpecRequirement,
} from "./studio-model";
import {
  interactionCorresponds,
  parseUedDocument,
  type ParsedUedDoc,
  type UedReqBlock,
} from "./ued-model";

/**
 * MULT-102 pure model for the G5 contract station:
 *
 * - 4A architecture impact analysis (business / application / data /
 *   technology) and chapter-level baseline draft/update that never overwrites
 *   human content;
 * - deterministic 契约与决策 (API contract, data model, ADR, coverage mapping)
 *   draft generation from the approved PRD and UED;
 * - G5 precheck (registration + revision traceability, contract coverage of
 *   PRD REQ and UED fields/interactions, data-model consistency, architecture
 *   update when changed, unresolved OQ / unconfirmed knowledge);
 * - handoff manifest rendered into a requirement issue comment with the
 *   `analysis:handoff` marker after G5 approval.
 *
 * State stays in the stage doc metadata header and requirement issue comments;
 * no new table, store or route is added.
 */

export const ARCHITECTURE_GENERATION_METHOD = "AI 草稿";
export const CONTRACT_GENERATION_METHOD = "AI 草稿";

/* -------------------------------------------------------------------------- */
/* Shared text helpers                                                         */
/* -------------------------------------------------------------------------- */

function normalizeText(value: string): string {
  return value.replace(/\*\*|__/g, "").replace(/\s+/g, " ").trim();
}

function sameText(left: string, right: string): boolean {
  const a = normalizeText(left).toLowerCase();
  const b = normalizeText(right).toLowerCase();
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function uniqueStrings(values: readonly string[]): string[] {
  const result: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!value || result.includes(value)) continue;
    result.push(value);
  }
  return result;
}

function splitInlineList(value: string): string[] {
  return uniqueStrings(
    value
      .split(/[、,，;；]+/)
      .map((part) => part.trim())
      .filter((part) => part && part !== "无" && part !== "-" && part !== "—"),
  );
}

function uedFieldsOf(block: UedReqBlock | undefined, requirement: SpecRequirement): string[] {
  const uedFields = (block?.fields ?? [])
    .map((field) => field.name.trim())
    .filter((name) => Boolean(name) && name !== "待补充");
  if (uedFields.length > 0) return uniqueStrings(uedFields);
  return uniqueStrings(
    requirement.fields.map((field) => field.name.trim()).filter((name) => Boolean(name) && name !== "待补充"),
  );
}

function uedInteractionsOf(block: UedReqBlock | undefined, requirement: SpecRequirement): string[] {
  const interactions = (block?.interactions ?? []).map((item) => item.trim()).filter(Boolean);
  if (interactions.length > 0) return uniqueStrings(interactions);
  return uniqueStrings(requirement.interactions.map((item) => item.trim()).filter(Boolean));
}

/* -------------------------------------------------------------------------- */
/* 4A architecture impact                                                      */
/* -------------------------------------------------------------------------- */

export const ARCHITECTURE_DIMENSIONS = [
  { key: "business", label: "业务架构" },
  { key: "application", label: "应用架构" },
  { key: "data", label: "数据架构" },
  { key: "technology", label: "技术架构" },
] as const;

export type ArchitectureDimensionKey = (typeof ARCHITECTURE_DIMENSIONS)[number]["key"];

export interface ArchitectureBaseline {
  docId: string;
  title: string;
  revision: number | null;
  content: string;
}

export interface ArchitectureDimensionImpact {
  key: ArchitectureDimensionKey;
  label: string;
  changed: boolean;
  points: string[];
  basis: string[];
  missing: string[];
  summarizable?: boolean;
}

export interface ArchitectureImpactAnalysis {
  requirementId: string;
  requirementTitle: string;
  changed: boolean;
  conclusion: string;
  dimensions: ArchitectureDimensionImpact[];
  targetChapters: string[];
  basis: string[];
  baseline: { docId: string; title: string; revision: number | null } | null;
}

export interface ArchitectureImpactInput {
  requirementId: string;
  requirementTitle: string;
  prdContent: string;
  uedContent: string;
  baseline: ArchitectureBaseline | null;
}

const TECHNOLOGY_SIGNAL_PATTERN = /(接口|API|权限|角色|集成|同步|消息|队列|缓存|并发|性能|加密|第三方|外部系统|审批流)/i;

function baselineIncludes(baselineText: string, fact: string): boolean {
  const wanted = normalizeText(fact).toLowerCase();
  if (!wanted) return false;
  return baselineText.includes(wanted);
}

function impactPointCovered(baselineText: string, requirementId: string, title: string): boolean {
  if (!baselineText) return false;
  return (
    baselineIncludes(baselineText, requirementId) ||
    (Boolean(title) && baselineIncludes(baselineText, title))
  );
}

/**
 * Deterministically analyses the 4A architecture impact of a requirement from
 * the approved PRD/UED and the project's existing 4A architecture baseline.
 * When no baseline exists any substantive requirement is treated as changing
 * the architecture (a baseline draft is needed); when a baseline exists, only
 * facts it does not cover count as changes.
 */
export function analyzeArchitectureImpact(input: ArchitectureImpactInput): ArchitectureImpactAnalysis {
  const prd = parsePrdSpec(input.prdContent ?? "");
  const ued = parseUedDocument(input.uedContent ?? "");
  const uedById = new Map(
    ued.blocks.map((block) => [block.id.toUpperCase(), block] as const),
  );
  const baselineText = normalizeText(input.baseline?.content ?? "").toLowerCase();
  const hasBaseline = Boolean(input.baseline);
  const managedForRequirement =
    hasBaseline &&
    baselineText.includes(
      `<!-- 4a:req ${input.requirementId.trim().toLowerCase()} dimension=`,
    );

  const dimensions: ArchitectureDimensionImpact[] = [];
  const businessPoints: string[] = [];
  const businessBasis: string[] = [];
  const businessMissing: string[] = [];
  const appPoints: string[] = [];
  const appBasis: string[] = [];
  const appMissing: string[] = [];
  const dataPoints: string[] = [];
  const dataBasis: string[] = [];
  const dataMissing: string[] = [];
  const techPoints: string[] = [];
  const techBasis: string[] = [];
  const techMissing: string[] = [];

  for (const requirement of prd.requirements) {
    const id = requirement.id.toUpperCase();
    const uedBlock = uedById.get(id);
    const fields = uedFieldsOf(uedBlock, requirement);
    const interactions = uedInteractionsOf(uedBlock, requirement);
    const ruleRefs = uniqueStrings(prdRequirementReferences(requirement));

    businessPoints.push(`${id}「${requirement.title}」：业务能力与范围影响`);
    businessBasis.push(`${id}${ruleRefs.length > 0 ? `（依据 ${ruleRefs.join("、")}）` : ""}`);
    if (hasBaseline && !impactPointCovered(baselineText, id, requirement.title)) {
      businessMissing.push(`${id}「${requirement.title}」未在基线中引用`);
    }

    appPoints.push(
      `${id}「${requirement.title}」：${fields.length} 个字段 / ${interactions.length} 条交互`,
    );
    appBasis.push(...(interactions.length > 0 ? interactions : [`${id} 字段规格`]));
    if (hasBaseline) {
      const appFacts = [requirement.title, ...fields, ...interactions].filter(Boolean);
      for (const fact of appFacts) {
        if (!baselineIncludes(baselineText, fact)) appMissing.push(`应用架构未覆盖「${fact}」`);
      }
    }

    if (fields.length > 0) {
      dataPoints.push(`${id}：新增/调整数据字段 ${fields.join("、")}`);
      dataBasis.push(...fields.map((field) => `${id} ${field}`));
      if (hasBaseline) {
        for (const field of fields) {
          if (!baselineIncludes(baselineText, field)) dataMissing.push(`数据架构未覆盖字段「${field}」`);
        }
      }
    }

    const techText = [
      requirement.description,
      ...requirement.interactions,
      ...requirement.acceptance,
      ...interactions,
    ].join(" ");
    const signals = uniqueStrings(
      techText.match(new RegExp(TECHNOLOGY_SIGNAL_PATTERN.source, "gi")) ?? [],
    );
    if (signals.length > 0) {
      techPoints.push(`${id}：涉及 ${signals.join("、")} 的技术能力调整`);
      techBasis.push(...signals.map((signal) => `${id} 技术关键词 ${signal}`));
      if (hasBaseline) {
        for (const signal of signals) {
          if (!baselineIncludes(baselineText, signal)) {
            techMissing.push(`技术架构未覆盖「${signal}」`);
          }
        }
      }
    }
  }

  if (!hasBaseline && prd.requirements.length > 0) {
    businessMissing.push("项目尚无 4A 架构基线");
    appMissing.push("项目尚无 4A 架构基线");
    if (dataPoints.length > 0) dataMissing.push("项目尚无 4A 架构基线");
    if (techPoints.length > 0) techMissing.push("项目尚无 4A 架构基线");
  } else if (!hasBaseline && prd.requirements.length === 0) {
    // No REQ content yet: no architecture facts to analyse.
  }

  const pushDimension = (
    key: ArchitectureDimensionKey,
    label: string,
    points: string[],
    basis: string[],
    missing: string[],
  ) => {
    const changed =
      points.length > 0 && (!hasBaseline || missing.length > 0 || managedForRequirement);
    dimensions.push({
      key,
      label,
      changed,
      points,
      basis: uniqueStrings(basis),
      missing: uniqueStrings(missing),
    });
  };

  pushDimension("business", "业务架构", businessPoints, businessBasis, businessMissing);
  pushDimension("application", "应用架构", appPoints, appBasis, appMissing);
  pushDimension("data", "数据架构", dataPoints, dataBasis, dataMissing);
  pushDimension("technology", "技术架构", techPoints, techBasis, techMissing);

  const changedDimensions = dimensions.filter((dimension) => dimension.changed);
  const changed = changedDimensions.length > 0;
  const targetChapters = changedDimensions.map((dimension) => dimension.label);
  const changedMissing = uniqueStrings(
    changedDimensions.flatMap((dimension) => dimension.missing),
  );
  const conclusion = changed
    ? !hasBaseline
      ? `未找到项目级 4A 架构基线：检测到架构影响，需新建 4A 架构草稿（${targetChapters.join("、")}）`
      : changedMissing.length === 0 && managedForRequirement
        ? `已检测到架构变更：4A 架构已引用/更新当前需求章节（${targetChapters.join("、")}）`
        : `检测到架构变更：现有 4A 架构基线未覆盖以下影响（${changedMissing.join("；")}），需更新章节（${targetChapters.join("、")}）`
    : hasBaseline
      ? "未检测到架构变更：现有 4A 架构基线已覆盖 PRD/UED 的需求、字段与交互"
      : "未检测到架构变更：PRD/UED 尚无可分析的架构影响事实";

  const basis: string[] = [];
  if (prd.requirements.length > 0) {
    basis.push(`PRD REQ：${prd.requirements.map((item) => item.id).join("、")}`);
  }
  if (ued.blocks.length > 0) {
    basis.push(`UED REQ：${ued.blocks.map((item) => item.id).join("、")}`);
  }
  if (hasBaseline && input.baseline) {
    basis.push(
      `现有基线：${input.baseline.title}${
        input.baseline.revision === null ? "" : ` revision ${input.baseline.revision}`
      }`,
    );
  } else {
    basis.push("现有基线：无（将生成项目级 4A 架构草稿）");
  }
  if (changedDimensions.length > 0) {
    for (const dimension of changedDimensions) {
      basis.push(`${dimension.label}依据：${dimension.basis.slice(0, 3).join("；") || "无"}`);
    }
  }

  return {
    requirementId: input.requirementId,
    requirementTitle: input.requirementTitle,
    changed,
    conclusion,
    dimensions,
    targetChapters,
    basis,
    baseline: input.baseline
      ? {
          docId: input.baseline.docId,
          title: input.baseline.title,
          revision: input.baseline.revision,
        }
      : null,
  };
}

/* -------------------------------------------------------------------------- */
/* Architecture doc draft / update / marker                                    */
/* -------------------------------------------------------------------------- */

export interface ArchitectureSourceRef {
  docId: string;
  title?: string;
  revision: number;
  content: string;
}

export interface ArchitectureDraftBundle {
  title: string;
  content: string;
  requirementId: string;
  requirementIds: readonly string[];
  sourceKnowledgeIds: readonly string[];
  upstreamRevision: string;
}

export function architectureUpstreamText(input: {
  requirementId: string;
  prd: Pick<ArchitectureSourceRef, "docId" | "revision">;
  ued: Pick<ArchitectureSourceRef, "docId" | "revision">;
}): string {
  return `PRD ${input.prd.docId}@${input.prd.revision}；UED ${input.ued.docId}@${input.ued.revision}；需求 ${input.requirementId}`;
}

function architectureImpactLines(
  analysisChanged: boolean,
  dimension: ArchitectureDimensionImpact,
): string[] {
  const points = dimension.points.length > 0 ? dimension.points : ["无直接影响"];
  const lines = [
    `- 影响点：`,
    ...points.map((point) => `  - ${point}`),
    `- 依据：${dimension.basis.length > 0 ? dimension.basis.join("；") : "PRD/UED"}`,
  ];
  if (dimension.missing.length > 0) {
    lines.push(`- 缺口：${dimension.missing.join("；")}`);
  }
  lines.push(`- 结论：${analysisChanged ? "涉及架构变更" : "未检测到架构变更"}`);
  return lines;
}

/**
 * Creates a project-level 4A architecture baseline draft with the fixed four
 * chapters (business / application / data / technology), each carrying the
 * current requirement's impact points, basis, upstream relation and insertion
 * location.
 */
export function generateArchitectureBaselineDraft(input: {
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog?: DocsCatalog | null;
  prd: ArchitectureSourceRef;
  ued: ArchitectureSourceRef;
  analysis: ArchitectureImpactAnalysis;
}): ArchitectureDraftBundle {
  const prdSpec = parsePrdSpec(input.prd.content ?? "");
  const requirementIds = prdSpec.requirements.map((requirement) => requirement.id);
  const upstreamRevision = architectureUpstreamText({
    requirementId: input.requirementId,
    prd: input.prd,
    ued: input.ued,
  });
  const sourceKnowledgeIds: string[] = [];
  for (const requirement of prdSpec.requirements) {
    for (const ref of prdRequirementReferences(requirement)) {
      if (!sourceKnowledgeIds.includes(ref)) sourceKnowledgeIds.push(ref);
    }
  }
  const chapters = ARCHITECTURE_DIMENSIONS.map((definition) => {
    const dimension =
      input.analysis.dimensions.find((entry) => entry.key === definition.key) ?? {
        key: definition.key,
        label: definition.label,
        changed: false,
        points: [],
        basis: [],
        missing: [],
      };
    return [
      `## ${definition.label}`,
      `### 现状与约束`,
      `- 现状：待确认（项目尚无 4A 架构基线，以下为按当前需求推导的草稿）`,
      `- 上游 revision：${upstreamRevision}`,
      `### 需求 ${input.requirementId} 架构影响`,
      `<!-- 4a:req ${input.requirementId} dimension=${definition.key} -->`,
      `- 插入位置：${definition.label} > 需求 ${input.requirementId} 架构影响`,
      ...architectureImpactLines(input.analysis.changed, dimension),
      `### 待确认缺口`,
      dimension.missing.length > 0
        ? `- ${dimension.missing.join("；")}`
        : `- 待确认：项目既有架构现状、接口清单与部署拓扑需人工补充`,
    ].join("\n");
  });
  const body = chapters.join("\n\n");
  const title = `4A 架构基线 - ${input.projectName}`.trim();
  const content = buildStageDocContent({
    title,
    project: input.projectName,
    relatedRequirements: [input.requirementId],
    category: "4A 架构",
    versionNote: ARCHITECTURE_GENERATION_METHOD,
    sourceKnowledgeIds,
    sourceRequirementIds: requirementIds,
    upstreamRevision,
    generationMethod: ARCHITECTURE_GENERATION_METHOD,
    body,
  });
  return {
    title,
    content,
    requirementId: input.requirementId,
    requirementIds,
    sourceKnowledgeIds,
    upstreamRevision,
  };
}

function setHeaderField(content: string, field: string, value: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const pattern = new RegExp(`^\\s*-\\s*${field}\\s*[：:]`);
  const index = lines.findIndex((line) => pattern.test(line));
  const nextLine = `- ${field}：${value}`;
  if (index >= 0) {
    lines[index] = nextLine;
    return lines.join("\n");
  }
  const firstHeading = lines.findIndex((line) => /^##\s+/.test(line.trim()));
  if (firstHeading > 0) {
    let insertAt = firstHeading;
    while (insertAt > 0 && lines[insertAt - 1]!.trim() === "") insertAt -= 1;
    lines.splice(insertAt, 0, nextLine);
    return lines.join("\n");
  }
  if (firstHeading === 0) {
    return `${nextLine}\n${normalized}`;
  }
  const trimmed = normalized.replace(/\n+$/, "");
  return trimmed ? `${trimmed}\n${nextLine}\n` : `${nextLine}\n`;
}

function architectureBlockLines(input: {
  requirementId: string;
  dimension: ArchitectureDimensionImpact;
  upstreamRevision: string;
  analysisChanged?: boolean;
}): string[] {
  return [
    `### 需求 ${input.requirementId} 架构影响（AI 草稿）`,
    `<!-- 4a:req ${input.requirementId} dimension=${input.dimension.key} -->`,
    `- 上游 revision：${input.upstreamRevision}`,
    `- 插入位置：${input.dimension.label} > 需求 ${input.requirementId} 架构影响`,
    ...architectureImpactLines(input.analysisChanged ?? true, input.dimension),
  ];
}

/**
 * Applies the architecture impact update to an existing 4A baseline: human
 * content is preserved, only the managed per-requirement block under each
 * affected chapter is inserted or replaced, and the upstream revision header is
 * updated. Returns a reviewable draft; callers persist it with baseRevision.
 */
export function buildArchitectureUpdate(input: {
  existingContent: string;
  analysis: ArchitectureImpactAnalysis;
  upstreamRevision: string;
}): { content: string; changed: boolean; targetChapters: string[] } {
  const original = (input.existingContent ?? "").replace(/\r\n?/g, "\n");
  if (!input.analysis.changed) {
    return { content: original, changed: false, targetChapters: [] };
  }
  let lines = original.split("\n");
  const affected = input.analysis.dimensions.filter(
    (dimension) => dimension.changed && dimension.points.length > 0,
  );
  const targetChapters = affected.map((dimension) => dimension.label);

  for (const dimension of affected) {
    const blockLines = architectureBlockLines({
      requirementId: input.analysis.requirementId,
      dimension,
      upstreamRevision: input.upstreamRevision,
      analysisChanged: input.analysis.changed,
    });
    const marker = `<!-- 4a:req ${input.analysis.requirementId} dimension=${dimension.key} -->`;
    const markerIndex = lines.findIndex((line) => line.trim() === marker);
    if (markerIndex >= 0) {
      let start = markerIndex;
      if (start > 0 && /^###\s+/.test(lines[start - 1]!.trim())) start -= 1;
      let end = markerIndex + 1;
      while (end < lines.length && !/^#{2,3}\s+/.test(lines[end]!.trim())) end += 1;
      while (end > markerIndex + 1 && lines[end - 1]!.trim() === "") end -= 1;
      lines.splice(start, end - start, ...blockLines);
      continue;
    }
    const chapterPattern = new RegExp(`^##\\s+${dimension.label}\\s*$`);
    const chapterIndex = lines.findIndex((line) => chapterPattern.test(line.trim()));
    if (chapterIndex < 0) {
      while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
      lines = [...lines, "", `## ${dimension.label}`, "", ...blockLines];
      continue;
    }
    let insertAt = lines.length;
    for (let index = chapterIndex + 1; index < lines.length; index += 1) {
      if (/^##\s+/.test(lines[index]!.trim())) {
        insertAt = index;
        break;
      }
    }
    while (insertAt > chapterIndex + 1 && lines[insertAt - 1]!.trim() === "") insertAt -= 1;
    lines.splice(insertAt, 0, "", ...blockLines);
  }

  const content = setHeaderField(lines.join("\n"), "上游 revision", input.upstreamRevision);
  return {
    content,
    changed: content !== original,
    targetChapters,
  };
}

export interface ArchitectureDiffSummary {
  previousAvailable: boolean;
  changedChapters: string[];
  addedBlocks: string[];
  headerChanged: boolean;
  summary: string;
}

function chapterSections(content: string): Map<string, string> {
  const sections = new Map<string, string>();
  const lines = (content ?? "").replace(/\r\n?/g, "\n").split("\n");
  let current: string | null = null;
  let buffer: string[] = [];
  const flush = () => {
    if (current) sections.set(current, buffer.join("\n").trim());
    buffer = [];
  };
  for (const line of lines) {
    const heading = /^##\s+(.+)$/.exec(line.trim());
    if (heading) {
      flush();
      current = heading[1]!.trim();
      continue;
    }
    if (current) buffer.push(line);
  }
  flush();
  return sections;
}

export function diffArchitectureDocuments(
  previous: string | null | undefined,
  current: string,
): ArchitectureDiffSummary {
  if (previous === null || previous === undefined) {
    return {
      previousAvailable: false,
      changedChapters: [],
      addedBlocks: [],
      headerChanged: false,
      summary: "首个版本，无上一版差异",
    };
  }
  const before = chapterSections(previous);
  const after = chapterSections(current);
  const changedChapters: string[] = [];
  const addedBlocks: string[] = [];
  for (const [label, body] of after) {
    const had = before.get(label);
    if (had === undefined) {
      changedChapters.push(label);
      continue;
    }
    if (had !== body) {
      changedChapters.push(label);
      const markerPattern = /<!--\s*4a:req\s+([^\s]+)\s+dimension=([^\s]+)\s*-->/g;
      const beforeMarkers = new Set<string>();
      for (const match of had.matchAll(markerPattern)) {
        beforeMarkers.add(`${match[1]}:${match[2]}`);
      }
      for (const match of body.matchAll(markerPattern)) {
        const key = `${match[1]}:${match[2]}`;
        if (!beforeMarkers.has(key)) addedBlocks.push(`${label} ${match[1]}`);
      }
    }
  }
  for (const label of before.keys()) {
    if (!after.has(label)) changedChapters.push(label);
  }
  const previousHeader = stageDocHeaderField(previous, "上游 revision");
  const currentHeader = stageDocHeaderField(current, "上游 revision");
  const headerChanged = previousHeader !== currentHeader;
  const parts: string[] = [];
  if (changedChapters.length > 0) parts.push(`更新章节：${changedChapters.join("、")}`);
  if (addedBlocks.length > 0) parts.push(`新增章节块：${addedBlocks.join("、")}`);
  if (headerChanged) parts.push(`上游 revision 更新`);
  return {
    previousAvailable: true,
    changedChapters,
    addedBlocks,
    headerChanged,
    summary: parts.length > 0 ? parts.join("；") : "与上一版一致",
  };
}

const IMPACT_MARKER = /<!--\s*analysis:impact\s+([^>]*?)\s*-->/;
const ATTRIBUTE = /([a-z]+)=([^\s]+)/g;

export interface ArchitectureImpactMarker {
  requirementId: string;
  changed: boolean;
  prdDocId: string | null;
  prdRevision: number | null;
  uedDocId: string | null;
  uedRevision: number | null;
  conclusion: string;
}

export function architectureImpactComment(input: {
  analysis: ArchitectureImpactAnalysis;
  prd: Pick<ArchitectureSourceRef, "docId" | "revision">;
  ued: Pick<ArchitectureSourceRef, "docId" | "revision">;
}): string {
  const attributes = [
    `requirement=${input.analysis.requirementId}`,
    `changed=${input.analysis.changed ? "yes" : "no"}`,
    `prd=${input.prd.docId}@${input.prd.revision}`,
    `ued=${input.ued.docId}@${input.ued.revision}`,
  ].join(" ");
  const lines = [
    "/note",
    `<!-- analysis:impact ${attributes} -->`,
    "",
    `4A 架构影响分析：${input.analysis.conclusion}`,
  ];
  for (const dimension of input.analysis.dimensions) {
    lines.push(
      `- ${dimension.label}：${
        dimension.points.length > 0 ? dimension.points.join("；") : "无直接影响"
      }${dimension.changed ? "（需更新）" : ""}`,
    );
  }
  lines.push(`- 依据：${input.analysis.basis.join("；")}`);
  return lines.join("\n");
}

export function parseArchitectureImpact(
  comments: readonly { content?: string | null; created_at: string }[],
  requirementId: string,
): ArchitectureImpactMarker | null {
  const wanted = requirementId.trim().toUpperCase();
  let found: ArchitectureImpactMarker | null = null;
  const ordered = [...comments].sort((a, b) =>
    (a.created_at ?? "").localeCompare(b.created_at ?? ""),
  );
  for (const comment of ordered) {
    const content = comment.content ?? "";
    const match = IMPACT_MARKER.exec(content);
    if (!match) continue;
    const attributes: Record<string, string> = {};
    for (const attr of (match[1] ?? "").matchAll(ATTRIBUTE)) {
      attributes[attr[1] ?? ""] = attr[2] ?? "";
    }
    if ((attributes.requirement ?? "").toUpperCase() !== wanted) continue;
    const parseRef = (value: string | undefined) => {
      if (!value) return { docId: null, revision: null };
      const ref = /^(.+?)@(\d+)$/.exec(value);
      if (!ref) return { docId: value, revision: null };
      const revision = Number.parseInt(ref[2] ?? "", 10);
      return { docId: ref[1] ?? null, revision: Number.isFinite(revision) ? revision : null };
    };
    const prd = parseRef(attributes.prd);
    const ued = parseRef(attributes.ued);
    const conclusionLine = content
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("4A 架构影响分析："));
    found = {
      requirementId,
      changed: attributes.changed === "yes",
      prdDocId: prd.docId,
      prdRevision: prd.revision,
      uedDocId: ued.docId,
      uedRevision: ued.revision,
      conclusion: conclusionLine?.replace(/^4A 架构影响分析：\s*/, "") ?? "",
    };
  }
  return found;
}

/* -------------------------------------------------------------------------- */
/* 契约与决策 (contract / data model / ADR) generation & parsing              */
/* -------------------------------------------------------------------------- */

export interface ContractSourceRef {
  docId: string;
  title?: string;
  revision: number;
  content: string;
}

export interface ContractDraftBundle {
  title: string;
  content: string;
  requirementId: string;
  requirementIds: readonly string[];
  sourceKnowledgeIds: readonly string[];
  upstreamRevision: string;
  prdDocId: string;
  prdRevision: number;
  uedDocId: string;
  uedRevision: number;
}

export function contractUpstreamText(input: {
  prd: Pick<ContractSourceRef, "docId" | "revision">;
  ued: Pick<ContractSourceRef, "docId" | "revision">;
}): string {
  return `PRD ${input.prd.docId}@${input.prd.revision}；UED ${input.ued.docId}@${input.ued.revision}`;
}

function knowledgeEntryMap(catalog: DocsCatalog | null | undefined): Map<string, DocsKnowledgeEntry> {
  return new Map(
    allKnowledgeEntries(catalog ?? null).map((entry) => [entry.id.trim().toUpperCase(), entry]),
  );
}

interface ContractRequirementBlock {
  id: string;
  title: string;
  coveredReqIds: string[];
  coveredFields: string[];
  coveredInteractions: string[];
  dataFields: { name: string; control: string; validation: string; raw: string }[];
  pendingItems: string[];
  rawLines: string[];
}

function renderContractBlock(input: {
  requirement: SpecRequirement;
  uedBlock: UedReqBlock | undefined;
  entries: Map<string, DocsKnowledgeEntry>;
}): { lines: string[]; pending: string[] } {
  const { requirement, uedBlock, entries } = input;
  const id = requirement.id.toUpperCase();
  const fields = uedFieldsOf(uedBlock, requirement);
  const interactions = uedInteractionsOf(uedBlock, requirement);
  const ruleRefs = uniqueStrings([
    ...requirement.ruleRefs,
    ...requirement.fields.flatMap((field) => field.ruleRefs),
    ...extractAssetIds(
      [
        requirement.title,
        requirement.description,
        ...requirement.interactions,
        ...requirement.acceptance,
        ...(uedBlock?.interactions ?? []),
      ].join(" "),
    ),
  ]);
  const pending: string[] = [];

  const dataRows: string[] = [];
  const prdFields = requirement.fields;
  if (prdFields.length > 0) {
    for (const field of prdFields) {
      const validation = field.validation.trim();
      if (!validation || validation === "—" || validation === "待确认") {
        pending.push(`${field.name} 校验约束待确认`);
      }
      dataRows.push(
        `  - 字段：${field.name} | ${field.control.trim() || "待确认"} | ${
          validation && validation !== "—" ? validation : "待确认"
        } | ${field.ruleRefs.length > 0 ? `关联 ${field.ruleRefs.join("、")}` : "无"}`,
      );
    }
  } else if (fields.length > 0) {
    for (const name of fields) {
      pending.push(`${name} 字段类型与约束待确认`);
      dataRows.push(`  - 字段：${name} | 待确认 | 待确认 | 无`);
    }
  } else {
    pending.push("数据模型字段待补充");
    dataRows.push(`  - 字段：待确认 | 待确认 | 待确认 | 无`);
  }

  for (const ref of ruleRefs) {
    const entry = entries.get(ref.toUpperCase());
    if (!entry) {
      pending.push(`未知引用 ${ref}（待确认）`);
      continue;
    }
    if (entry.status.trim() !== "已确认" && entry.status.trim() !== "已废弃") {
      pending.push(`${entry.id} 状态为「${entry.status || "待确认"}」（待确认，不作为定论）`);
    }
  }

  const acceptance = requirement.acceptance.map((item) => item.trim()).filter(Boolean);
  if (acceptance.length === 0) pending.push("输出/验收标准待确认");

  const validations = uniqueStrings(
    requirement.fields
      .map((field) => field.validation.trim())
      .filter((value) => Boolean(value) && value !== "—" && value !== "待确认"),
  );
  const decisionRefs = ruleRefs.map((ref) => {
    const entry = entries.get(ref.toUpperCase());
    return entry ? `${entry.id}「${entry.title}」` : ref;
  });
  const hasUnconfirmedRef = ruleRefs.some((ref) => {
    const entry = entries.get(ref.toUpperCase());
    return !entry || (entry.status.trim() !== "已确认" && entry.status.trim() !== "已废弃");
  });

  const uniquePending = uniqueStrings(pending);
  const lines = [
    `## ${id} ${requirement.title}`.trimEnd(),
    `- 覆盖 PRD REQ：${id}`,
    `- 覆盖 UED 字段：${fields.length > 0 ? fields.join("、") : "无"}`,
  ];
  if (interactions.length > 0) {
    lines.push(`- 覆盖 UED 交互：`);
    for (const interaction of interactions) lines.push(`  - ${interaction}`);
  } else {
    lines.push(`- 覆盖 UED 交互：无`);
  }
  lines.push(`- 接口/能力契约：`);
  lines.push(
    `  - 输入：${
      fields.length > 0 ? fields.join("、") : "待确认：PRD/UED 未定义输入字段"
    }${ruleRefs.length > 0 ? `（依据 ${ruleRefs.join("、")}）` : ""}`,
  );
  lines.push(
    `  - 输出：${
      acceptance.length > 0 ? acceptance.join("；") : "待确认：PRD 未定义验收标准/输出"
    }`,
  );
  lines.push(
    `  - 错误：${
      interactions.length > 0
        ? interactions.join("；")
        : "不适用（PRD/UED 未定义交互拦截规则）"
    }`,
  );
  lines.push(
    `  - 边界：${
      validations.length > 0
        ? validations.join("；")
        : "不适用（未定义字段校验约束）"
    }`,
  );
  lines.push(`- 数据模型：`, ...dataRows);
  lines.push(`- 关键决策与替代方案（ADR）：`);
  lines.push(
    `  - 决策：${
      decisionRefs.length > 0
        ? `按规则 ${decisionRefs.join("、")} 约束「${requirement.title}」的字段、交互与验收`
        : `按「${requirement.title}」的字段与交互约束实现，保留待确认项`
    }`,
  );
  lines.push(
    `  - 替代方案：${
      hasUnconfirmedRef
        ? "待确认（候选规则/方案尚未确认，不作为定论）"
        : "不适用（当前需求未涉及跨方案取舍）"
    }`,
  );
  if (uniquePending.length > 0) {
    lines.push(`- 待确认项：`);
    for (const item of uniquePending) lines.push(`  - ${item}`);
  } else {
    lines.push(`- 待确认项：无`);
  }
  return { lines, pending: uniquePending };
}

export function renderContractBody(
  prd: PrdSpec,
  ued: ParsedUedDoc,
  catalog: DocsCatalog | null | undefined,
): string {
  const entries = knowledgeEntryMap(catalog);
  const uedById = new Map(ued.blocks.map((block) => [block.id.toUpperCase(), block] as const));
  if (prd.requirements.length === 0) {
    return [
      "## REQ-001 待补充",
      "- 覆盖 PRD REQ：REQ-001",
      "- 覆盖 UED 字段：无",
      "- 覆盖 UED 交互：无",
      "- 接口/能力契约：",
      "  - 输入：待确认：PRD 尚无 REQ 规则条目",
      "  - 输出：待确认：PRD 尚无 REQ 规则条目",
      "  - 错误：待确认：PRD 尚无 REQ 规则条目",
      "  - 边界：待确认：PRD 尚无 REQ 规则条目",
      "- 数据模型：",
      "  - 字段：待确认 | 待确认 | 待确认 | 无",
      "- 关键决策与替代方案（ADR）：",
      "  - 决策：待确认（PRD 尚无规则条目）",
      "  - 替代方案：待确认（PRD 尚无规则条目）",
      "- 待确认项：",
      "  - PRD 尚无 REQ 规则条目",
    ].join("\n");
  }
  return prd.requirements
    .map((requirement) =>
      renderContractBlock({
        requirement,
        uedBlock: uedById.get(requirement.id.toUpperCase()),
        entries,
      }).lines.join("\n"),
    )
    .join("\n\n");
}

/**
 * Deterministically generates the 契约与决策 draft from the approved PRD and
 * UED: interface/capability contract (input/output/error/boundary), data model,
 * key decisions & alternatives (ADR) and coverage mapping per PRD REQ.
 */
export function generateContractDraftForRequirement(input: {
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog?: DocsCatalog | null;
  prd: ContractSourceRef;
  ued: ContractSourceRef;
}): ContractDraftBundle {
  const prdSpec = parsePrdSpec(input.prd.content ?? "");
  const uedDoc = parseUedDocument(input.ued.content ?? "");
  const requirementIds = prdSpec.requirements.map((requirement) => requirement.id);
  const sourceKnowledgeIds: string[] = [];
  for (const requirement of prdSpec.requirements) {
    for (const ref of prdRequirementReferences(requirement)) {
      if (!sourceKnowledgeIds.includes(ref)) sourceKnowledgeIds.push(ref);
    }
  }
  for (const block of uedDoc.blocks) {
    for (const ref of extractAssetIds([...block.interactions, ...block.rawLines].join(" "))) {
      if (!sourceKnowledgeIds.includes(ref)) sourceKnowledgeIds.push(ref);
    }
  }
  const upstreamRevision = contractUpstreamText({ prd: input.prd, ued: input.ued });
  const body = renderContractBody(prdSpec, uedDoc, input.catalog);
  const title = `契约与决策 - ${input.requirementId} ${input.requirementTitle}`.trim();
  const content = buildStageDocContent({
    title,
    project: input.projectName,
    relatedRequirements: [input.requirementId],
    category: "契约与决策",
    versionNote: CONTRACT_GENERATION_METHOD,
    sourceKnowledgeIds,
    sourceRequirementIds: requirementIds,
    upstreamRevision,
    generationMethod: CONTRACT_GENERATION_METHOD,
    body,
  });
  return {
    title,
    content,
    requirementId: input.requirementId,
    requirementIds,
    sourceKnowledgeIds,
    upstreamRevision,
    prdDocId: input.prd.docId,
    prdRevision: input.prd.revision,
    uedDocId: input.ued.docId,
    uedRevision: input.ued.revision,
  };
}

export interface ParsedContractDoc {
  blocks: ContractRequirementBlock[];
  hasUpstreamHeader: boolean;
  upstreamText: string | null;
  recordedPrdDocId: string | null;
  recordedPrdRevision: number | null;
  recordedUedDocId: string | null;
  recordedUedRevision: number | null;
}

function parseContractUpstreamHeader(content: string): {
  hasUpstreamHeader: boolean;
  upstreamText: string | null;
  recordedPrdDocId: string | null;
  recordedPrdRevision: number | null;
  recordedUedDocId: string | null;
  recordedUedRevision: number | null;
} {
  const header = stageDocHeaderField(content, "上游 revision");
  if (!header) {
    return {
      hasUpstreamHeader: false,
      upstreamText: null,
      recordedPrdDocId: null,
      recordedPrdRevision: null,
      recordedUedDocId: null,
      recordedUedRevision: null,
    };
  }
  const prdMatch = /PRD\s+([^\s@；;]+)@(\d+)/i.exec(header);
  const uedMatch = /UED\s+([^\s@；;]+)@(\d+)/i.exec(header);
  const prdRevision = prdMatch ? Number.parseInt(prdMatch[2] ?? "", 10) : NaN;
  const uedRevision = uedMatch ? Number.parseInt(uedMatch[2] ?? "", 10) : NaN;
  return {
    hasUpstreamHeader: true,
    upstreamText: header,
    recordedPrdDocId: prdMatch?.[1]?.trim() ?? null,
    recordedPrdRevision: Number.isFinite(prdRevision) ? prdRevision : null,
    recordedUedDocId: uedMatch?.[1]?.trim() ?? null,
    recordedUedRevision: Number.isFinite(uedRevision) ? uedRevision : null,
  };
}

/** Parses contract REQ blocks: coverage mapping, data model rows and pending items. */
export function parseContractDocument(content: string | null | undefined): ParsedContractDoc {
  const text = (content ?? "").replace(/\r\n?/g, "\n");
  const upstream = parseContractUpstreamHeader(text);
  const lines = text.split("\n");
  const blocks: ContractRequirementBlock[] = [];
  let current: ContractRequirementBlock | null = null;
  let mode: "fields" | "interactions" | "data" | "pending" | "" = "";

  const flush = () => {
    if (current) {
      blocks.push(current);
      current = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^##\s+/.test(line)) {
      const reqHeading = /^##\s+(REQ-\d+)\s*(.*)$/i.exec(line);
      flush();
      mode = "";
      if (!reqHeading) continue;
      current = {
        id: (reqHeading[1] ?? "REQ-001").toUpperCase(),
        title: normalizeText(reqHeading[2] ?? ""),
        coveredReqIds: [],
        coveredFields: [],
        coveredInteractions: [],
        dataFields: [],
        pendingItems: [],
        rawLines: [],
      };
      continue;
    }
    if (!current) continue;
    if (line) current.rawLines.push(line);
    if (!line) continue;

    const indentedBullet = /^\s+[-*+]\s+(.+)$/.exec(rawLine);
    if (indentedBullet) {
      const item = normalizeText(indentedBullet[1] ?? "");
      if (!item || item.startsWith("<!--")) continue;
      if (mode === "interactions") {
        if (item !== "无") current.coveredInteractions.push(item);
      } else if (mode === "pending") {
        current.pendingItems.push(item);
      } else if (mode === "data" || mode === "fields") {
        const fieldMatch = /^字段\s*[：:]\s*(.+)$/.exec(item);
        if (!fieldMatch) continue;
        const raw = (fieldMatch[1] ?? "").trim();
        const parts = raw.split(/[|｜]/).map((part) => part.trim());
        const name = parts[0] ?? "";
        if (mode === "data") {
          if (name && name !== "待确认") {
            current.dataFields.push({
              name,
              control: parts[1] ?? "",
              validation: parts[2] ?? "",
              raw,
            });
          } else {
            current.pendingItems.push("数据模型字段待补充");
          }
        }
      }
      continue;
    }

    const label = /^[-*+]\s+([^：:]+)[：:]\s*(.*)$/.exec(line);
    if (label) {
      const key = normalizeText(label[1] ?? "");
      const value = normalizeText(label[2] ?? "");
      if (key === "覆盖 PRD REQ") {
        current.coveredReqIds = uniqueStrings(
          value
            .split(/[、,，\s]+/)
            .map((item) => item.toUpperCase())
            .filter(Boolean),
        );
        mode = "";
        continue;
      }
      if (key === "覆盖 UED 字段") {
        current.coveredFields = splitInlineList(value);
        mode = "fields";
        continue;
      }
      if (key === "覆盖 UED 交互") {
        if (value && value !== "无") current.coveredInteractions.push(value);
        mode = "interactions";
        continue;
      }
      if (key === "数据模型") {
        mode = "data";
        continue;
      }
      if (key === "待确认项") {
        if (value && value !== "无") {
          current.pendingItems.push(...splitInlineList(value));
        }
        mode = "pending";
        continue;
      }
      if (key === "字段" && mode === "data") {
        const raw = (label[2] ?? "").trim();
        const parts = raw.split(/[|｜]/).map((part) => part.trim());
        const name = parts[0] ?? "";
        if (name && name !== "待确认") {
          current.dataFields.push({
            name,
            control: parts[1] ?? "",
            validation: parts[2] ?? "",
            raw,
          });
        } else {
          current.pendingItems.push("数据模型字段待补充");
        }
        continue;
      }
      if (key === "补充") {
        mode = "";
        continue;
      }
      mode = "";
      continue;
    }
  }
  flush();
  return { blocks, ...upstream };
}

export interface ContractDiffSummary {
  previousAvailable: boolean;
  added: string[];
  removed: string[];
  changed: string[];
  summary: string;
}

/** Diff summary between two contract docs by REQ block. */
export function diffContractDocuments(
  previous: string | null | undefined,
  current: string,
): ContractDiffSummary {
  if (previous === null || previous === undefined) {
    return {
      previousAvailable: false,
      added: [],
      removed: [],
      changed: [],
      summary: "首个版本，无上一版差异",
    };
  }
  const before = parseContractDocument(previous);
  const after = parseContractDocument(current);
  const beforeById = new Map(before.blocks.map((block) => [block.id, block]));
  const afterById = new Map(after.blocks.map((block) => [block.id, block]));
  const added = after.blocks.filter((block) => !beforeById.has(block.id)).map((block) => block.id);
  const removed = before.blocks.filter((block) => !afterById.has(block.id)).map((block) => block.id);
  const changed = after.blocks
    .filter((block) => {
      const had = beforeById.get(block.id);
      if (!had) return false;
      return had.rawLines.join("\n") !== block.rawLines.join("\n");
    })
    .map((block) => block.id);
  const parts: string[] = [];
  if (added.length > 0) parts.push(`新增 ${added.join("、")}`);
  if (changed.length > 0) parts.push(`修改 ${changed.join("、")}`);
  if (removed.length > 0) parts.push(`删除 ${removed.join("、")}`);
  if (before.upstreamText !== after.upstreamText) {
    parts.push(
      `上游 revision ${before.recordedPrdRevision ?? "?"}/${before.recordedUedRevision ?? "?"}→${
        after.recordedPrdRevision ?? "?"
      }/${after.recordedUedRevision ?? "?"}`,
    );
  }
  return {
    previousAvailable: true,
    added,
    removed,
    changed,
    summary: parts.length > 0 ? parts.join("；") : "与上一版一致",
  };
}

/**
 * Revises a contract doc from conversational feedback while preserving human
 * edits: appends a `补充` line to the referenced REQ block (or the first block).
 */
export function reviseContractFromFeedback(
  content: string,
  feedback: string,
): { content: string; changed: boolean; targetReqId: string | null } {
  const text = feedback.trim();
  if (!text) return { content, changed: false, targetReqId: null };
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const headingIndexes: number[] = [];
  lines.forEach((line, index) => {
    if (/^##\s+REQ-\d+/i.test(line.trim())) headingIndexes.push(index);
  });
  if (headingIndexes.length === 0) return { content, changed: false, targetReqId: null };
  const explicitReq = /REQ-\d+/i.exec(text)?.[0]?.toUpperCase() ?? null;
  let targetStart = -1;
  let targetId: string | null = null;
  for (const start of headingIndexes) {
    const match = /^##\s+(REQ-\d+)/i.exec(lines[start]!.trim());
    const id = (match?.[1] ?? "").toUpperCase();
    if (explicitReq && id !== explicitReq) continue;
    targetStart = start;
    targetId = id;
    break;
  }
  if (targetStart < 0 || !targetId) return { content, changed: false, targetReqId: null };
  const nextHeading = headingIndexes.find((index) => index > targetStart);
  const blockEnd = nextHeading === undefined ? lines.length : nextHeading;
  let insertAt = blockEnd;
  while (insertAt > targetStart + 1 && lines[insertAt - 1]?.trim() === "") insertAt -= 1;
  lines.splice(insertAt, 0, `- 补充：${text}`);
  const next = lines.join("\n");
  return { content: next, changed: next !== normalized, targetReqId: targetId };
}

/* -------------------------------------------------------------------------- */
/* G5 precheck                                                                 */
/* -------------------------------------------------------------------------- */

export interface G5DocRef {
  docId: string;
  title: string;
  revision: number | null;
  content: string;
}

export interface G5RegistrationFlags {
  prd: boolean;
  ued: boolean;
  contract: boolean;
  architecture: boolean;
}

export interface G5PrecheckInput {
  prd: G5DocRef | null;
  ued: G5DocRef | null;
  contract: G5DocRef | null;
  architecture: G5DocRef | null;
  registered: G5RegistrationFlags;
  architectureChanged: boolean;
  pkg?: AnalysisPackage | null;
}

export interface G5ArchitectureSummary {
  changed: boolean;
  required: boolean;
  registered: boolean;
  docId: string | null;
  revision: number | null;
  stale: boolean;
  message: string | null;
}

export interface G5ContractUpstreamSummary {
  recordedPrdDocId: string | null;
  recordedPrdRevision: number | null;
  recordedUedDocId: string | null;
  recordedUedRevision: number | null;
  currentPrdDocId: string | null;
  currentPrdRevision: number | null;
  currentUedDocId: string | null;
  currentUedRevision: number | null;
  stale: boolean;
  message: string | null;
}

export interface G5Precheck {
  prd: { docId: string | null; revision: number | null; registered: boolean };
  ued: { docId: string | null; revision: number | null; registered: boolean };
  contract: {
    docId: string | null;
    revision: number | null;
    registered: boolean;
    upstream: G5ContractUpstreamSummary;
  };
  architecture: G5ArchitectureSummary;
  reqCoverage: {
    total: number;
    covered: number;
    missing: string[];
    extra: string[];
  };
  fieldCoverage: {
    total: number;
    covered: number;
    missing: { reqId: string; field: string }[];
  };
  interactionCoverage: {
    total: number;
    covered: number;
    missing: { reqId: string; interaction: string }[];
  };
  dataModel: {
    total: number;
    covered: number;
    missing: { reqId: string; field: string }[];
    extra: { reqId: string; field: string }[];
    inconsistent: { reqId: string; field: string; issue: string }[];
    consistent: boolean;
  };
  pending: { reqId: string; item: string }[];
  knowledge: { unresolved: string[] };
  problems: string[];
  risks: string[];
}

function dispositionRecorded(pkg: AnalysisPackage | null | undefined, id: string): boolean {
  if (!pkg) return false;
  const disposition = pkg.scope.dispositions[id.trim().toUpperCase()];
  return Boolean(disposition && disposition.decision.trim());
}

/**
 * G5 precheck mirrors the server gate: PRD/UED/contract are registered with
 * traceable revisions; contract covers every PRD REQ and UED field/key
 * interaction; the data model is consistent with PRD/UED fields; the 4A
 * architecture is referenced/updated with recorded revision when the
 * architecture changes; unresolved OQ / unconfirmed knowledge are listed as
 * problems unless explicitly dispositioned.
 */
export function g5Precheck(input: G5PrecheckInput): G5Precheck {
  const { prd, ued, contract, architecture } = input;
  const problems: string[] = [];
  const risks: string[] = [];

  const prdRegistered = Boolean(prd?.docId) && input.registered.prd;
  const uedRegistered = Boolean(ued?.docId) && input.registered.ued;
  const contractRegistered = Boolean(contract?.docId) && input.registered.contract;
  if (!prd?.docId) {
    problems.push("契约确认预检：需要已登记的 PRD 阶段文档");
  } else if (!prdRegistered) {
    problems.push("契约确认预检：PRD 尚未登记产物");
  }
  if (!ued?.docId) {
    problems.push("契约确认预检：需要已登记的 UED 阶段文档");
  } else if (!uedRegistered) {
    problems.push("契约确认预检：UED 尚未登记产物");
  }
  if (!contract?.docId) {
    problems.push("契约确认预检：需要已登记的契约/数据模型/ADR 文档");
  } else if (!contractRegistered) {
    problems.push("契约确认预检：契约与决策尚未登记产物");
  }

  const prdSpec = parsePrdSpec(prd?.content ?? "");
  const uedDoc = parseUedDocument(ued?.content ?? "");
  const contractDoc = parseContractDocument(contract?.content ?? "");
  const uedById = new Map(uedDoc.blocks.map((block) => [block.id.toUpperCase(), block] as const));
  const contractById = new Map(
    contractDoc.blocks.map((block) => [block.id.toUpperCase(), block] as const),
  );

  // UED upstream PRD revision consistency.
  if (ued?.docId && prd?.docId) {
    if (!uedDoc.hasUpstreamHeader || uedDoc.upstreamRevision === null) {
      problems.push("契约确认预检：UED 缺少上游 PRD revision 记录");
    } else if (
      uedDoc.upstreamDocId &&
      prd.docId &&
      uedDoc.upstreamDocId !== prd.docId
    ) {
      problems.push("契约确认预检：上游 PRD 文档已变更，请基于当前 PRD 重新生成或复核 UED");
    } else if (
      prd.revision !== null &&
      uedDoc.upstreamRevision !== null &&
      uedDoc.upstreamRevision !== prd.revision
    ) {
      problems.push(
        `契约确认预检：上游 PRD 已变更（UED 依据 revision ${uedDoc.upstreamRevision}，PRD 当前 revision ${prd.revision}），请重新生成或复核 UED`,
      );
    }
  }

  // Contract upstream PRD/UED revision consistency.
  let contractStale = false;
  let contractStaleMessage: string | null = null;
  if (contract?.docId) {
    if (
      !contractDoc.hasUpstreamHeader ||
      contractDoc.recordedPrdRevision === null ||
      contractDoc.recordedUedRevision === null
    ) {
      problems.push("契约确认预检：契约缺少上游 PRD/UED revision 记录");
    } else {
      const prdDocChanged =
        Boolean(prd?.docId) &&
        Boolean(contractDoc.recordedPrdDocId) &&
        contractDoc.recordedPrdDocId !== prd?.docId;
      const uedDocChanged =
        Boolean(ued?.docId) &&
        Boolean(contractDoc.recordedUedDocId) &&
        contractDoc.recordedUedDocId !== ued?.docId;
      const prdRevChanged =
        prd?.revision !== null &&
        prd?.revision !== undefined &&
        contractDoc.recordedPrdRevision !== prd.revision;
      const uedRevChanged =
        ued?.revision !== null &&
        ued?.revision !== undefined &&
        contractDoc.recordedUedRevision !== ued.revision;
      if (prdDocChanged || uedDocChanged || prdRevChanged || uedRevChanged) {
        contractStale = true;
        contractStaleMessage = `契约确认预检：上游 PRD/UED 已变更（契约依据 PRD revision ${
          contractDoc.recordedPrdRevision ?? "?"
        }、UED revision ${contractDoc.recordedUedRevision ?? "?"}，当前 PRD revision ${
          prd?.revision ?? "?"
        }、UED revision ${ued?.revision ?? "?"}），请重新生成或复核契约`;
        problems.push(contractStaleMessage);
      }
    }
  }

  const prdIds = prdSpec.requirements.map((requirement) => requirement.id.toUpperCase());
  const contractIds = contractDoc.blocks.map((block) => block.id.toUpperCase());
  const missingReq = prdIds.filter((id) => !contractById.has(id));
  const extraReq = contractIds.filter((id) => !prdIds.includes(id));
  for (const id of missingReq) problems.push(`契约确认预检：契约缺少 ${id} 区块`);
  for (const id of extraReq) problems.push(`契约确认预检：契约包含 PRD 未定义的 ${id} 区块`);

  let fieldTotal = 0;
  let fieldCovered = 0;
  const fieldMissing: { reqId: string; field: string }[] = [];
  let interactionTotal = 0;
  let interactionCovered = 0;
  const interactionMissing: { reqId: string; interaction: string }[] = [];
  let dataTotal = 0;
  let dataCovered = 0;
  const dataMissing: { reqId: string; field: string }[] = [];
  const dataExtra: { reqId: string; field: string }[] = [];
  const dataInconsistent: { reqId: string; field: string; issue: string }[] = [];
  const pending: { reqId: string; item: string }[] = [];

  for (const requirement of prdSpec.requirements) {
    const id = requirement.id.toUpperCase();
    const block = contractById.get(id);
    const uedBlock = uedById.get(id);
    if (!uedBlock) {
      problems.push(`契约确认预检：UED 缺少 ${id} 区块`);
    }
    const fields = uedFieldsOf(uedBlock, requirement);
    const interactions = uedInteractionsOf(uedBlock, requirement);
    if (!block) {
      // Without a contract block, count all expected coverage as missing.
      fieldTotal += fields.length;
      for (const field of fields) fieldMissing.push({ reqId: id, field });
      interactionTotal += interactions.length;
      for (const interaction of interactions) {
        interactionMissing.push({ reqId: id, interaction });
      }
      continue;
    }

    for (const field of fields) {
      fieldTotal += 1;
      const covered = block.coveredFields.some((entry) => sameText(entry, field));
      if (covered) fieldCovered += 1;
      else {
        fieldMissing.push({ reqId: id, field });
        problems.push(`契约确认预检：契约 ${id} 缺少 UED 字段覆盖「${field}」`);
      }
    }
    for (const interaction of interactions) {
      interactionTotal += 1;
      const covered = block.coveredInteractions.some((entry) =>
        interactionCorresponds(interaction, entry),
      );
      if (covered) interactionCovered += 1;
      else {
        interactionMissing.push({ reqId: id, interaction });
        problems.push(`契约确认预检：契约 ${id} 缺少 UED 交互覆盖「${interaction}」`);
      }
    }

    const requiredFields = uniqueStrings([
      ...requirement.fields.map((field) => field.name.trim()).filter(Boolean),
      ...(uedFieldsOf(uedBlock, requirement) ?? []),
    ]).filter((name) => name !== "待补充" && name !== "待确认");
    for (const field of requiredFields) {
      dataTotal += 1;
      const row = block.dataFields.find((entry) => sameText(entry.name, field));
      if (!row) {
        dataCovered += 0;
        dataMissing.push({ reqId: id, field });
        problems.push(`契约确认预检：契约 ${id} 数据模型缺少字段「${field}」`);
        continue;
      }
      dataCovered += 1;
      const prdField = requirement.fields.find((entry) => sameText(entry.name, field));
      const expectedValidation = prdField?.validation.trim() ?? "";
      if (
        expectedValidation &&
        expectedValidation !== "—" &&
        expectedValidation !== "待确认" &&
        !sameText(row.validation, expectedValidation) &&
        !sameText(row.raw, expectedValidation)
      ) {
        dataInconsistent.push({
          reqId: id,
          field,
          issue: `约束与 PRD 不一致（PRD：${expectedValidation}，契约：${row.validation || "未填写"}）`,
        });
        problems.push(
          `契约确认预检：契约 ${id} 数据模型字段「${field}」约束与 PRD 不一致`,
        );
      }
    }
    for (const row of block.dataFields) {
      if (!requiredFields.some((field) => sameText(field, row.name))) {
        dataExtra.push({ reqId: id, field: row.name });
        problems.push(`契约确认预检：契约 ${id} 数据模型字段「${row.name}」未对应 PRD/UED 字段`);
      }
    }
    for (const item of block.pendingItems) {
      pending.push({ reqId: id, item });
      problems.push(`契约确认预检：契约 ${id} 存在待确认项「${item}」`);
    }
  }

  // Architecture revision/registration when changed.
  let archStale = false;
  let archMessage: string | null = null;
  const archRequired = input.architectureChanged;
  if (archRequired) {
    if (!architecture?.docId) {
      archMessage = "契约确认预检：涉架构变更的契约确认需要引用或更新 4A 架构章节";
      problems.push(archMessage);
    } else if (!input.registered.architecture) {
      archMessage = "契约确认预检：4A 架构尚未登记产物";
      problems.push(archMessage);
    } else {
      const header = stageDocHeaderField(architecture.content, "上游 revision");
      if (!header) {
        archStale = true;
        archMessage = "契约确认预检：4A 架构缺少上游 revision 记录";
        problems.push(archMessage);
      } else {
        const hasPrdRef =
          !prd?.docId || header.includes(`PRD ${prd.docId}@${prd.revision ?? ""}`);
        const hasUedRef =
          !ued?.docId || header.includes(`UED ${ued.docId}@${ued.revision ?? ""}`);
        if (!hasPrdRef || !hasUedRef) {
          archStale = true;
          archMessage = "契约确认预检：4A 架构依据的上游 revision 已变更，请更新或重新生成 4A 架构";
          problems.push(archMessage);
        }
      }
    }
  }

  // Unresolved OQ / unconfirmed knowledge must have a recorded disposition.
  const unresolvedKnowledge: string[] = [];
  if (input.pkg) {
    for (const ref of input.pkg.knowledge) {
      if (!ref.found) continue;
      if (ref.status === "已确认" || ref.status === "已废弃") continue;
      if (dispositionRecorded(input.pkg, ref.id)) {
        const disposition = input.pkg.scope.dispositions[ref.id.toUpperCase()];
        risks.push(`待确认知识 ${ref.id} 已处理：${disposition?.decision || "已记录"}（显式豁免）`);
        continue;
      }
      unresolvedKnowledge.push(ref.id);
      problems.push(`契约确认预检：待确认知识 ${ref.id} 尚未确认或显式豁免`);
    }
    for (const ref of input.pkg.openQuestions) {
      if (dispositionRecorded(input.pkg, ref.id)) {
        const disposition = input.pkg.scope.dispositions[ref.id.toUpperCase()];
        risks.push(`未决问题 ${ref.id} 已处理：${disposition?.decision || "已记录"}（显式豁免）`);
        continue;
      }
      unresolvedKnowledge.push(ref.id);
      problems.push(`契约确认预检：未决问题 ${ref.id} 尚无处理结论或显式豁免`);
    }
  }

  const architectureSummary: G5ArchitectureSummary = {
    changed: input.architectureChanged,
    required: archRequired,
    registered: Boolean(architecture?.docId) && input.registered.architecture,
    docId: architecture?.docId ?? null,
    revision: architecture?.revision ?? null,
    stale: archStale,
    message: archMessage,
  };

  const contractSummary = {
    docId: contract?.docId ?? null,
    revision: contract?.revision ?? null,
    registered: contractRegistered,
    upstream: {
      recordedPrdDocId: contractDoc.recordedPrdDocId,
      recordedPrdRevision: contractDoc.recordedPrdRevision,
      recordedUedDocId: contractDoc.recordedUedDocId,
      recordedUedRevision: contractDoc.recordedUedRevision,
      currentPrdDocId: prd?.docId ?? null,
      currentPrdRevision: prd?.revision ?? null,
      currentUedDocId: ued?.docId ?? null,
      currentUedRevision: ued?.revision ?? null,
      stale: contractStale,
      message: contractStaleMessage,
    },
  };

  return {
    prd: {
      docId: prd?.docId ?? null,
      revision: prd?.revision ?? null,
      registered: prdRegistered,
    },
    ued: {
      docId: ued?.docId ?? null,
      revision: ued?.revision ?? null,
      registered: uedRegistered,
    },
    contract: contractSummary,
    architecture: architectureSummary,
    reqCoverage: {
      total: prdIds.length,
      covered: prdIds.length - missingReq.length,
      missing: missingReq,
      extra: extraReq,
    },
    fieldCoverage: { total: fieldTotal, covered: fieldCovered, missing: fieldMissing },
    interactionCoverage: {
      total: interactionTotal,
      covered: interactionCovered,
      missing: interactionMissing,
    },
    dataModel: {
      total: dataTotal,
      covered: dataCovered,
      missing: dataMissing,
      extra: dataExtra,
      inconsistent: dataInconsistent,
      consistent: dataMissing.length === 0 && dataExtra.length === 0 && dataInconsistent.length === 0,
    },
    pending,
    knowledge: { unresolved: uniqueStrings(unresolvedKnowledge) },
    problems: uniqueStrings(problems),
    risks: uniqueStrings(risks),
  };
}

/* -------------------------------------------------------------------------- */
/* Handoff manifest                                                            */
/* -------------------------------------------------------------------------- */

export interface HandoffManifestInput {
  requirementId: string;
  requirementTitle: string;
  prd: G5DocRef;
  ued: G5DocRef;
  contract: G5DocRef;
  architecture: G5DocRef | null;
  architectureChanged: boolean;
  impact: ArchitectureImpactAnalysis | null;
  pkg?: AnalysisPackage | null;
  recordedDocuments?: readonly { kind: string; docId: string; title: string; revision: number }[];
}

export interface HandoffReqRow {
  reqId: string;
  title: string;
  acceptance: string[];
}

export interface HandoffManifest {
  requirementId: string;
  marker: string;
  refs: {
    prd: string;
    ued: string;
    contract: string;
    architecture: string | null;
  };
  reqRows: HandoffReqRow[];
  uedStates: { reqId: string; coverage: string[] }[];
  contractMapping: string[];
  uncovered: string[];
  exclusions: string[];
  comment: string;
}

function docRefAttribute(ref: G5DocRef | null): string | null {
  if (!ref?.docId) return null;
  return `${ref.docId}@${ref.revision ?? "?"}`;
}

function recordedRevisionOf(
  recorded: readonly { kind: string; docId: string; title: string; revision: number }[] | undefined,
  docId: string,
): number | null {
  const found = recorded?.find((entry) => entry.docId === docId);
  return found ? found.revision : null;
}

export function buildHandoffMarker(input: {
  requirementId: string;
  prd: G5DocRef;
  ued: G5DocRef;
  contract: G5DocRef;
  architecture: G5DocRef | null;
  architectureChanged: boolean;
}): string {
  const parts = [
    `requirement=${input.requirementId}`,
    `prd=${docRefAttribute(input.prd)}`,
    `ued=${docRefAttribute(input.ued)}`,
    `contract=${docRefAttribute(input.contract)}`,
  ];
  if (input.architectureChanged && input.architecture) {
    parts.push(`arch=${docRefAttribute(input.architecture)}`);
  } else {
    parts.push("arch=none");
  }
  return `<!-- analysis:handoff ${parts.join(" ")} -->`;
}

function uedStateCoverageLines(block: UedReqBlock | undefined): string[] {
  if (!block) return ["未找到对应 UED 区块"];
  const lines: string[] = [];
  for (const definition of [
    ["normal", "正常"],
    ["empty", "空状态"],
    ["loading", "加载中"],
    ["error", "异常"],
    ["boundary", "边界"],
  ] as const) {
    const entry = block.states[definition[0]];
    if (!entry) {
      lines.push(`${definition[1]}=缺失`);
      continue;
    }
    if (entry.status === "na") {
      lines.push(`${definition[1]}=不适用（${entry.reason || "已标注"}）`);
    } else if (entry.status === "pending") {
      lines.push(`${definition[1]}=待补充`);
    } else {
      lines.push(`${definition[1]}=已覆盖`);
    }
  }
  return lines;
}

export function buildHandoffManifest(input: HandoffManifestInput): HandoffManifest {
  const prdRevision = recordedRevisionOf(input.recordedDocuments, input.prd.docId) ?? input.prd.revision;
  const uedRevision = recordedRevisionOf(input.recordedDocuments, input.ued.docId) ?? input.ued.revision;
  const contractRevision =
    recordedRevisionOf(input.recordedDocuments, input.contract.docId) ?? input.contract.revision;
  const resolvedPrd: G5DocRef = { ...input.prd, revision: prdRevision };
  const resolvedUed: G5DocRef = { ...input.ued, revision: uedRevision };
  const resolvedContract: G5DocRef = { ...input.contract, revision: contractRevision };
  const resolvedArch = input.architecture
    ? {
        ...input.architecture,
        revision:
          recordedRevisionOf(input.recordedDocuments, input.architecture.docId) ??
          input.architecture.revision,
      }
    : null;

  const marker = buildHandoffMarker({
    requirementId: input.requirementId,
    prd: resolvedPrd,
    ued: resolvedUed,
    contract: resolvedContract,
    architecture: resolvedArch,
    architectureChanged: input.architectureChanged,
  });

  const prdSpec = parsePrdSpec(input.prd.content ?? "");
  const uedDoc = parseUedDocument(input.ued.content ?? "");
  const contractDoc = parseContractDocument(input.contract.content ?? "");
  const contractById = new Map(contractDoc.blocks.map((block) => [block.id, block]));
  const uedById = new Map(uedDoc.blocks.map((block) => [block.id, block]));

  const reqRows: HandoffReqRow[] = prdSpec.requirements.map((requirement) => ({
    reqId: requirement.id,
    title: requirement.title,
    acceptance: requirement.acceptance.map((item) => item.trim()).filter(Boolean),
  }));
  const uedStates = prdSpec.requirements.map((requirement) => ({
    reqId: requirement.id,
    coverage: uedStateCoverageLines(uedById.get(requirement.id.toUpperCase())),
  }));
  const contractMapping = prdSpec.requirements.map((requirement) => {
    const block = contractById.get(requirement.id.toUpperCase());
    if (!block) return `${requirement.id}：契约未覆盖`;
    return `${requirement.id}：字段 ${block.coveredFields.length} 个、交互 ${block.coveredInteractions.length} 条、数据模型字段 ${block.dataFields.length} 个、待确认项 ${block.pendingItems.length} 个`;
  });
  const uncovered: string[] = [];
  for (const row of uedStates) {
    const missing = row.coverage.filter((entry) => entry.includes("待补充") || entry.includes("缺失"));
    if (missing.length > 0) uncovered.push(`${row.reqId} UED 状态：${missing.join("；")}`);
  }
  for (const block of contractDoc.blocks) {
    for (const item of block.pendingItems) uncovered.push(`${block.id} 待确认项：${item}`);
  }
  const exclusions = input.pkg?.scope.exclusions?.length
    ? [...input.pkg.scope.exclusions]
    : ["无"];

  const link = (ref: G5DocRef) =>
    `[${ref.title || ref.docId}](mention://doc/${ref.docId})（${ref.docId}@${ref.revision ?? "?"}）`;

  const lines: string[] = [
    "/note",
    marker,
    "",
    "契约确认已通过，交接清单（自动生成，可进入研发工作台）：",
    "",
    "### 文档入口与 revision",
    `- PRD：${link(resolvedPrd)}`,
    `- UED：${link(resolvedUed)}`,
    `- 契约与决策：${link(resolvedContract)}`,
  ];
  if (resolvedArch && input.architectureChanged) {
    lines.push(`- 4A 架构：${link(resolvedArch)}`);
  } else if (resolvedArch) {
    lines.push(`- 4A 架构：无架构变更（现有基线：${link(resolvedArch)}）`);
  } else {
    lines.push("- 4A 架构：无架构变更");
  }
  lines.push("", "### REQ → AC 矩阵");
  for (const row of reqRows) {
    lines.push(
      `- ${row.reqId}「${row.title}」：${
        row.acceptance.length > 0 ? row.acceptance.join("；") : "无验收标准"
      }`,
    );
  }
  if (reqRows.length === 0) lines.push("- 无 PRD REQ");
  lines.push("", "### UED 状态覆盖");
  for (const row of uedStates) {
    lines.push(`- ${row.reqId}：${row.coverage.join("；")}`);
  }
  lines.push("", "### 契约 / 数据模型 / ADR 覆盖");
  for (const entry of contractMapping) lines.push(`- ${entry}`);
  lines.push("", "### 4A 架构影响结论");
  lines.push(
    `- 结论：${
      input.architectureChanged
        ? `架构变更（${input.impact?.targetChapters.join("、") || "需更新 4A 架构"}）`
        : "无架构变更"
    }`,
  );
  if (input.impact?.basis.length) lines.push(`- 依据：${input.impact.basis.join("；")}`);
  lines.push("", "### 未覆盖 / 排除项");
  lines.push(`- 排除项：${exclusions.join("、") || "无"}`);
  if (uncovered.length === 0) lines.push("- 未覆盖/未确认项：无（契约确认预检通过）");
  else for (const item of uncovered) lines.push(`- ${item}`);
  lines.push("", "> 需求已通过契约确认并自动进入研发工作台「分析通过的需求」切片。");
  const comment = lines.join("\n");

  return {
    requirementId: input.requirementId,
    marker,
    refs: {
      prd: docRefAttribute(resolvedPrd) ?? "",
      ued: docRefAttribute(resolvedUed) ?? "",
      contract: docRefAttribute(resolvedContract) ?? "",
      architecture:
        resolvedArch && input.architectureChanged ? docRefAttribute(resolvedArch) : null,
    },
    reqRows,
    uedStates,
    contractMapping,
    uncovered: uniqueStrings(uncovered),
    exclusions,
    comment,
  };
}

export interface ParsedHandoffMarker {
  requirementId: string;
  prd: string | null;
  ued: string | null;
  contract: string | null;
  architecture: string | null;
}

const HANDOFF_MARKER = /<!--\s*analysis:handoff\s+([^>]*?)\s*-->/;

/** Reads the latest handoff marker for a requirement from issue comments. */
export function parseHandoffMarker(
  comments: readonly { content?: string | null; created_at: string }[],
  requirementId: string,
): ParsedHandoffMarker | null {
  const wanted = requirementId.trim().toUpperCase();
  let found: ParsedHandoffMarker | null = null;
  const ordered = [...comments].sort((a, b) =>
    (a.created_at ?? "").localeCompare(b.created_at ?? ""),
  );
  for (const comment of ordered) {
    const content = comment.content ?? "";
    const match = HANDOFF_MARKER.exec(content);
    if (!match) continue;
    const attributes: Record<string, string> = {};
    for (const attr of (match[1] ?? "").matchAll(ATTRIBUTE)) {
      attributes[attr[1] ?? ""] = attr[2] ?? "";
    }
    if ((attributes.requirement ?? "").toUpperCase() !== wanted) continue;
    found = {
      requirementId,
      prd: attributes.prd ?? null,
      ued: attributes.ued ?? null,
      contract: attributes.contract ?? null,
      architecture:
        attributes.arch && attributes.arch !== "none" ? attributes.arch : null,
    };
  }
  return found;
}
