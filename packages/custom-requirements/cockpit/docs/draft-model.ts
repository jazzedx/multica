import type { ContractRecord } from "@multica/custom-omac/model";
import type { WorkbenchRequirement } from "../workbench-model";
import type { DocsCatalog, DocsStageDoc } from "./model";
import {
  WORKSHOP_DOC_STATUSES,
  assembleWorkshopContext,
  buildWorkshopDocContent,
  defaultWorkshopParams,
  parseWorkshopDocMeta,
  replaceWorkshopDocBody,
  setWorkshopDocStatus,
  workshopDiffLines,
  workshopDocsFromCatalog,
  workshopTemplate,
  type WorkshopContext,
  type WorkshopDiffLine,
  type WorkshopDocMeta,
  type WorkshopDocStatus,
  type WorkshopParams,
  type WorkshopTemplate,
} from "./workshop-model";
import {
  detectWorkshopDocStaleness,
  matchWorkshopTemplate,
  paramsFromMasterMeta,
} from "./variant-model";

/**
 * MULT-107 pure model for rhythmic auto-drafting (按节奏起草周报/阶段汇报)
 * without any new scheduler or queue: a human clicks to generate a draft that
 * only enters the draft box as `AI 草稿` (never auto-sent or auto-finalized),
 * and drafts whose basis docs / requirement facts changed are flagged stale
 * with a reviewable diff update.
 */

export interface AutoDraftRhythm {
  key: "weekly" | "milestone";
  label: string;
  rhythm: string;
  titlePrefix: string;
  purpose: string;
  periodPlaceholder: string;
}

export const AUTO_DRAFT_RHYTHMS: readonly AutoDraftRhythm[] = [
  {
    key: "weekly",
    label: "按节奏起草周报",
    rhythm: "每周",
    titlePrefix: "阶段进展周报",
    purpose: "同步本周阶段进展与里程碑状态",
    periodPlaceholder: "例如：第 12 周",
  },
  {
    key: "milestone",
    label: "按节奏起草阶段汇报",
    rhythm: "每里程碑",
    titlePrefix: "阶段汇报",
    purpose: "同步里程碑阶段进展与交付状态",
    periodPlaceholder: "例如：里程碑 M2",
  },
];

export type AutoDraftRhythmKey = AutoDraftRhythm["key"];

export function autoDraftRhythm(key: AutoDraftRhythmKey): AutoDraftRhythm {
  return AUTO_DRAFT_RHYTHMS.find((entry) => entry.key === key) ?? AUTO_DRAFT_RHYTHMS[0]!;
}

export function normalizeDraftPeriod(periodLabel: string): string {
  return periodLabel.trim() || "本期";
}

export function buildAutoDraftTitle(
  projectName: string,
  rhythmKey: AutoDraftRhythmKey,
  periodLabel: string,
): string {
  const rhythm = autoDraftRhythm(rhythmKey);
  return `${rhythm.titlePrefix} - ${projectName.trim() || "项目"} - ${normalizeDraftPeriod(periodLabel)}`;
}

export function buildAutoDraftParams(
  rhythmKey: AutoDraftRhythmKey,
  periodLabel: string,
): WorkshopParams {
  const rhythm = autoDraftRhythm(rhythmKey);
  const period = normalizeDraftPeriod(periodLabel);
  return defaultWorkshopParams("progress_report", {
    audience: "内部项目组 / 管理层",
    purpose: `${rhythm.purpose}（${period}）`,
    scope: "内部",
    length: "中等",
    instruction: `${rhythm.label}：${period}；仅生成待审草稿，不自动发送或定稿`,
  });
}

export function buildAutoDraftContext(input: {
  projectName: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  contracts?: readonly ContractRecord[];
  rhythmKey: AutoDraftRhythmKey;
  periodLabel: string;
  excludeStageDocIds?: readonly string[];
}): WorkshopContext {
  const params = buildAutoDraftParams(input.rhythmKey, input.periodLabel);
  return assembleWorkshopContext({
    projectName: input.projectName,
    catalog: input.catalog,
    requirements: input.requirements,
    templateKey: "progress_report",
    params,
    contracts: input.contracts,
    excludeStageDocIds: input.excludeStageDocIds,
  });
}

export interface AutoDraftDraftResult {
  title: string;
  content: string;
  meta: WorkshopDocMeta;
  context: WorkshopContext;
  template: WorkshopTemplate;
  params: WorkshopParams;
  rhythm: AutoDraftRhythm;
}

export function buildAutoDraftContent(input: {
  projectName: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  contracts?: readonly ContractRecord[];
  rhythmKey: AutoDraftRhythmKey;
  periodLabel: string;
  body: string;
}): AutoDraftDraftResult {
  const rhythm = autoDraftRhythm(input.rhythmKey);
  const period = normalizeDraftPeriod(input.periodLabel);
  const template = workshopTemplate("progress_report");
  const params = buildAutoDraftParams(input.rhythmKey, input.periodLabel);
  const context = buildAutoDraftContext(input);
  const content = buildWorkshopDocContent({
    projectName: input.projectName,
    template,
    params,
    context,
    body: input.body,
    status: "AI 草稿",
    generationMethod: "按节奏起草（人工点击触发，不自动发送/定稿）",
    draftRhythm: `${rhythm.rhythm} · ${period}`,
  });
  return {
    title: buildAutoDraftTitle(input.projectName, input.rhythmKey, input.periodLabel),
    content,
    meta: parseWorkshopDocMeta(content),
    context,
    template,
    params,
    rhythm,
  };
}

/** Status recorded in the stage doc summary's version note. */
export function stageDocWorkshopStatus(
  doc: Pick<DocsStageDoc, "versionNote">,
): WorkshopDocStatus | null {
  const note = doc.versionNote.trim();
  for (const status of WORKSHOP_DOC_STATUSES) {
    if (note === status || note.startsWith(`${status} `) || note.startsWith(`${status}·`)) {
      return status;
    }
  }
  return null;
}

/** Unfinalized workshop docs (AI 草稿 / 待审) that belong in the draft box. */
export function draftBoxCandidates(catalog: DocsCatalog | null): DocsStageDoc[] {
  return workshopDocsFromCatalog(catalog).filter((doc) => {
    if (!doc.docId) return false;
    const status = stageDocWorkshopStatus(doc);
    return status === "AI 草稿" || status === "待审";
  });
}

export interface DraftBoxEntry {
  docId: string;
  title: string;
  category: string;
  status: WorkshopDocStatus;
  revision: number | null;
  stale: boolean;
  staleReasons: string[];
}

export function buildDraftBoxEntry(input: {
  doc: DocsStageDoc;
  content: string;
  catalog: DocsCatalog | null;
  requirements?: readonly WorkbenchRequirement[];
}): DraftBoxEntry {
  const meta = parseWorkshopDocMeta(input.content);
  const status =
    meta.status ??
    stageDocWorkshopStatus(input.doc) ??
    "AI 草稿";
  const stale = detectWorkshopDocStaleness(
    input.content,
    input.catalog,
    input.requirements,
  );
  return {
    docId: input.doc.docId ?? "",
    title: input.doc.docTitle,
    category: meta.category || input.doc.category,
    status,
    revision: input.doc.revision,
    stale: stale.stale,
    staleReasons: stale.reasons,
  };
}

/**
 * Builds updated content for a stale draft/workshop doc from the freshest
 * context, preserving its status/header settings. The caller shows the diff
 * and applies it with the latest base revision so manual edits are never
 * overwritten silently.
 */
export function refreshWorkshopDocContent(input: {
  existingContent: string;
  /** The document being updated, excluded from its own basis. */
  docId?: string;
  projectName: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  contracts?: readonly ContractRecord[];
  body: string;
}): { nextContent: string; diff: WorkshopDiffLine[]; meta: WorkshopDocMeta } {
  const existingMeta = parseWorkshopDocMeta(input.existingContent);
  const template = matchWorkshopTemplate(existingMeta);
  const baseParams = paramsFromMasterMeta(existingMeta, template, {
    scope: existingMeta.scope === "对外" ? "对外" : "内部",
    length: template.defaultLength,
    instruction: existingMeta.purpose,
  });
  const context = assembleWorkshopContext({
    projectName: input.projectName || existingMeta.project || "项目",
    catalog: input.catalog,
    requirements: input.requirements,
    templateKey: template.key,
    params: baseParams,
    contracts: input.contracts,
    ...(input.docId ? { excludeStageDocIds: [input.docId] } : {}),
  });
  const rebuilt = buildWorkshopDocContent({
    projectName: input.projectName || existingMeta.project || "项目",
    template,
    params: baseParams,
    context,
    body: input.body,
    status: existingMeta.status,
    ...(existingMeta.variantLabel ? { variantLabel: existingMeta.variantLabel } : {}),
    ...(existingMeta.sourceMaster ? { sourceMaster: existingMeta.sourceMaster } : {}),
    ...(existingMeta.variantLabel ? { redactionAck: false } : {}),
    ...(existingMeta.generationMethod ? { generationMethod: existingMeta.generationMethod } : {}),
    ...(existingMeta.draftRhythm ? { draftRhythm: existingMeta.draftRhythm } : {}),
  });
  const nextContent = setWorkshopDocStatus(rebuilt, existingMeta.status);
  return {
    nextContent,
    diff: workshopDiffLines(input.existingContent, nextContent),
    meta: parseWorkshopDocMeta(nextContent),
  };
}

/** Replaces only the body for a quick one-click stale refresh keeping the header fields. */
export function replaceDraftBodyKeepingHeader(content: string, body: string): string {
  return replaceWorkshopDocBody(content, body);
}

/** Builds draft-box entries from already-loaded document contents. */
export function draftBoxEntriesFromDetails(input: {
  details: readonly { docId: string; content: string }[];
  catalog: DocsCatalog | null;
  requirements?: readonly WorkbenchRequirement[];
}): DraftBoxEntry[] {
  const entries: DraftBoxEntry[] = [];
  for (const item of input.details) {
    const meta = parseWorkshopDocMeta(item.content);
    if (meta.status !== "AI 草稿" && meta.status !== "待审") continue;
    const summary = input.catalog?.stageDocs.find((doc) => doc.docId === item.docId);
    const doc: DocsStageDoc = summary ?? {
      docId: item.docId,
      docTitle: `${meta.template || "文档"} - ${meta.project || "项目"}`,
      revision: null,
      category: meta.category,
      project: meta.project,
      relatedRequirements: meta.relatedRequirements,
      versionNote: meta.versionNote,
      sourceKnowledgeIds: meta.sourceKnowledgeIds,
      issues: [],
    };
    entries.push(
      buildDraftBoxEntry({
        doc,
        content: item.content,
        catalog: input.catalog,
        requirements: input.requirements,
      }),
    );
  }
  return entries.sort((left, right) => left.title.localeCompare(right.title));
}
