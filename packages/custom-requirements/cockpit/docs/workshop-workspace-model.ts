import {
  parseWorkshopDocMeta,
  type WorkshopContext,
  type WorkshopDocMeta,
  type WorkshopDocStatus,
  type WorkshopParams,
  type WorkshopScope,
  type WorkshopTemplateKey,
} from "./workshop-model";
import type { DocumentCitation, MaterialUsage } from "./material-model";
import {
  allKnowledgeEntries,
  categoryForEntry,
  isOpenQuestion,
  type DocsCatalog,
} from "./model";

export { buildWorkshopBasisCounts, type WorkshopBasisCounts } from "./count-model";

/**
 * MULT-133 pure projections for the conversational docs workshop workspace:
 * four-step progress, context capsules, right-rail preview/citations/versions
 * and the session snapshot restored across work-type switches.
 */

export const WORKSHOP_FLOW_STEPS = ["params", "outline", "body", "review"] as const;
export type WorkshopFlowStep = (typeof WORKSHOP_FLOW_STEPS)[number];
export type WorkshopStepState = "done" | "now" | "pending";

export interface WorkshopFlowStepStatus {
  key: WorkshopFlowStep;
  state: WorkshopStepState;
}

export function buildWorkshopSteps(input: {
  step: WorkshopFlowStep;
  docStatus?: WorkshopDocStatus | null;
}): WorkshopFlowStepStatus[] {
  if (input.docStatus) {
    return WORKSHOP_FLOW_STEPS.map((key) => {
      if (input.docStatus === "已定稿") return { key, state: "done" };
      if (key === "review") return { key, state: "now" };
      return { key, state: "done" };
    });
  }
  const currentIndex = WORKSHOP_FLOW_STEPS.indexOf(input.step);
  return WORKSHOP_FLOW_STEPS.map((key, index) => ({
    key,
    state: index < currentIndex ? "done" : index === currentIndex ? "now" : "pending",
  }));
}

export type WorkshopRedactionState = "internal" | "external_unconfirmed" | "external_confirmed";

export interface WorkshopCapsules {
  audience: string;
  purpose: string;
  scope: WorkshopScope;
  redaction: WorkshopRedactionState;
  relatedCount: number;
  stageDocCount: number;
  archiveDocCount: number;
}

export function buildWorkshopCapsules(input: {
  params?: Pick<
    WorkshopParams,
    "audience" | "purpose" | "scope" | "relatedRequirements"
  > | null;
  context?: Pick<WorkshopContext, "stageDocs" | "archiveDocs"> | null;
  meta?: Pick<
    WorkshopDocMeta,
    | "audience"
    | "purpose"
    | "scope"
    | "redactionAck"
    | "relatedRequirements"
    | "basisStageDocs"
    | "basisArchiveDocs"
  > | null;
}): WorkshopCapsules {
  const meta = input.meta ?? null;
  const params = input.params ?? null;
  const audience = (meta ? meta.audience : params?.audience ?? "").trim();
  const purpose = (meta ? meta.purpose : params?.purpose ?? "").trim();
  const scope: WorkshopScope =
    (meta ? meta.scope : params?.scope ?? "内部").trim() === "对外" ? "对外" : "内部";
  const redaction: WorkshopRedactionState =
    scope === "内部"
      ? "internal"
      : meta
        ? meta.redactionAck
          ? "external_confirmed"
          : "external_unconfirmed"
        : "external_unconfirmed";
  const relatedCount = meta
    ? meta.relatedRequirements.length
    : (params?.relatedRequirements.length ?? 0);
  const stageDocCount = meta
    ? meta.basisStageDocs.length
    : (input.context?.stageDocs.length ?? 0);
  const archiveDocCount = meta
    ? (meta.basisArchiveDocs?.length ?? 0)
    : (input.context?.archiveDocs.length ?? 0);
  return {
    audience,
    purpose,
    scope,
    redaction,
    relatedCount,
    stageDocCount,
    archiveDocCount,
  };
}

export interface WorkshopPreviewSection {
  heading: string;
  lines: string[];
}

export interface WorkshopPreview {
  title: string;
  source: "outline" | "body";
  sections: WorkshopPreviewSection[];
  plainText: string;
}

function parseMarkdownSections(text: string): WorkshopPreviewSection[] {
  const sections: WorkshopPreviewSection[] = [];
  let current: WorkshopPreviewSection | null = null;
  const pushLine = (line: string) => {
    if (!current) {
      current = { heading: "", lines: [] };
      sections.push(current);
    }
    current.lines.push(line);
  };
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (heading) {
      current = { heading: heading[1]!.trim(), lines: [] };
      sections.push(current);
      continue;
    }
    pushLine(trimmed);
  }
  return sections;
}

function parseOutlineSections(text: string): WorkshopPreviewSection[] {
  const sections: WorkshopPreviewSection[] = [];
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (heading) {
      sections.push({ heading: heading[1]!.trim(), lines: [] });
      continue;
    }
    sections.push({ heading: trimmed, lines: [] });
  }
  return sections;
}

/**
 * Structured preview of the current outline or draft. Existing workshop
 * documents are read through `parseWorkshopDocMeta`/`workshopDocBody` so the
 * metadata header never leaks into the document body preview.
 */
export function buildWorkshopPreview(input: {
  title?: string;
  outline?: string | null;
  body?: string | null;
  content?: string | null;
}): WorkshopPreview | null {
  const documentBody =
    input.content != null ? parseWorkshopDocMeta(input.content).body : "";
  const body = (input.body ?? documentBody).replace(/\r\n?/g, "\n").trim();
  const outline = (input.outline ?? "").replace(/\r\n?/g, "\n").trim();
  if (!body && !outline) return null;
  const source: "outline" | "body" = body ? "body" : "outline";
  const text = body || outline;
  const sections =
    source === "body" ? parseMarkdownSections(text) : parseOutlineSections(text);
  return {
    title: input.title ?? "",
    source,
    sections,
    plainText: text,
  };
}

export interface WorkshopCitationSource {
  id: string;
  title: string;
  ref?: string;
  docId?: string | null;
  categoryKey?: string | null;
  status?: string;
}

export interface WorkshopCitations {
  stageDocs: WorkshopCitationSource[];
  archiveDocs: WorkshopCitationSource[];
  confirmedKnowledge: WorkshopCitationSource[];
  excludedMaterials: WorkshopCitationSource[];
  unconfirmed: WorkshopCitationSource[];
}

function splitDocRef(token: string): { docId: string; revision: number | null } {
  const index = token.lastIndexOf("@");
  if (index <= 0) return { docId: token, revision: null };
  const docId = token.slice(0, index);
  const revision = Number(token.slice(index + 1));
  return { docId, revision: Number.isFinite(revision) ? revision : null };
}

function knowledgeCategoryKey(catalog: DocsCatalog | null | undefined, id: string): string | null {
  if (!catalog) return null;
  const entry = allKnowledgeEntries(catalog).find((item) => item.id === id);
  if (!entry) return null;
  return categoryForEntry(catalog, entry.id)?.key ?? null;
}

function citationFromContext(context: WorkshopContext): WorkshopCitations {
  const stageDocs: WorkshopCitationSource[] = context.stageDocs.map((source) => ({
    id: source.docId ?? source.id,
    title: source.title,
    ref: source.ref,
    docId: source.docId ?? null,
    status: source.status,
  }));
  const archiveDocs: WorkshopCitationSource[] = context.archiveDocs.map((source) => ({
    id: source.docId ?? source.id,
    title: source.title,
    ref: source.ref,
    docId: source.docId ?? null,
    status: source.status,
  }));
  const confirmedKnowledge: WorkshopCitationSource[] = context.knowledge
    .filter((source) => source.confirmed)
    .map((source) => ({
      id: source.id,
      title: source.title,
      ref: source.ref,
      status: source.status,
    }));
  const excludedMaterials: WorkshopCitationSource[] = context.materials.map((source) => ({
    id: source.id,
    title: source.title,
    ref: source.ref,
    status: source.status,
  }));
  const unconfirmed: WorkshopCitationSource[] = [
    ...context.knowledge
      .filter((source) => !source.confirmed)
      .map((source) => ({
        id: source.id,
        title: source.title,
        ref: source.ref,
        status: source.status || "待确认",
      })),
    ...context.openQuestions.map((source) => ({
      id: source.id,
      title: source.title,
      ref: source.ref,
      status: source.status || "待确认",
    })),
  ];
  return { stageDocs, archiveDocs, confirmedKnowledge, excludedMaterials, unconfirmed };
}

function citationFromMeta(
  meta: WorkshopDocMeta,
  catalog: DocsCatalog | null | undefined,
): WorkshopCitations {
  const stageDocs: WorkshopCitationSource[] = meta.basisStageDocs.map((token) => {
    const { docId } = splitDocRef(token);
    const doc = catalog?.stageDocs.find((entry) => entry.docId === docId);
    return {
      id: docId,
      title: doc?.docTitle ?? token,
      ref: token,
      docId,
      status: doc?.category ?? "",
    };
  });
  const archiveDocs: WorkshopCitationSource[] = (meta.basisArchiveDocs ?? []).map((token) => {
    const { docId } = splitDocRef(token);
    const doc = catalog?.archiveDocs?.find((entry) => entry.id === docId);
    return {
      id: docId,
      title: doc?.title ?? token,
      ref: token,
      docId,
      status: "04 复盘归档",
    };
  });
  const excludedMaterials: WorkshopCitationSource[] = meta.basisMaterials.map((token) => {
    const material = catalog?.materials.find(
      (entry) =>
        entry.materialId === token || entry.docId === token || entry.materialId === splitDocRef(token).docId,
    );
    return {
      id: token,
      title: material ? material.name || material.docTitle : token,
      ref: token,
      status: "原始素材",
    };
  });
  const confirmedKnowledge: WorkshopCitationSource[] = [];
  const unconfirmed: WorkshopCitationSource[] = [];
  const entries = catalog ? allKnowledgeEntries(catalog) : [];
  for (const id of meta.sourceKnowledgeIds) {
    const entry = entries.find((item) => item.id === id);
    const item: WorkshopCitationSource = {
      id,
      title: entry?.title ?? id,
      ref: id,
      categoryKey: knowledgeCategoryKey(catalog, id),
      status: entry?.status ?? "待确认",
    };
    if (entry && entry.status === "已确认" && !isOpenQuestion(entry)) {
      confirmedKnowledge.push(item);
    } else {
      unconfirmed.push(item);
    }
  }
  return { stageDocs, archiveDocs, confirmedKnowledge, excludedMaterials, unconfirmed };
}

/**
 * Generation basis for the right-rail 引用 tab. Existing documents read their
 * persisted metadata header; new drafts read the assembled workshop context.
 * Raw materials and unconfirmed knowledge/OQ stay outside the confirmed basis.
 */
export function buildWorkshopCitations(input: {
  context?: WorkshopContext | null;
  meta?: WorkshopDocMeta | null;
  catalog?: DocsCatalog | null;
}): WorkshopCitations {
  const result = input.meta
    ? citationFromMeta(input.meta, input.catalog)
    : input.context
      ? citationFromContext(input.context)
      : {
          stageDocs: [],
          archiveDocs: [],
          confirmedKnowledge: [],
          excludedMaterials: [],
          unconfirmed: [],
        };
  const withCategory = (item: WorkshopCitationSource): WorkshopCitationSource =>
    item.categoryKey !== undefined
      ? item
      : { ...item, categoryKey: knowledgeCategoryKey(input.catalog, item.id) };
  return {
    stageDocs: result.stageDocs,
    archiveDocs: result.archiveDocs,
    confirmedKnowledge: result.confirmedKnowledge.map(withCategory),
    excludedMaterials: result.excludedMaterials,
    unconfirmed: result.unconfirmed.map(withCategory),
  };
}

export function workshopCitationsEmpty(citations: WorkshopCitations): boolean {
  return (
    citations.stageDocs.length === 0 &&
    citations.archiveDocs.length === 0 &&
    citations.confirmedKnowledge.length === 0 &&
    citations.excludedMaterials.length === 0 &&
    citations.unconfirmed.length === 0
  );
}

export type WorkshopRightTab = "preview" | "citations" | "versions";

export interface WorkshopWorkspaceSnapshot {
  panel: "workshop" | "architecture" | "variants";
  templateKey: WorkshopTemplateKey;
  templateLabel: string;
  title: string;
  step: WorkshopFlowStep;
  selectedDocId: string | null;
  docStatus: WorkshopDocStatus | null;
  revision: number | null;
  outline: string;
  body: string;
  params: WorkshopParams;
  context: WorkshopContext;
  meta: WorkshopDocMeta | null;
  docContent: string | null;
  docLoading: boolean;
  docError: boolean;
  docTitle: string | null;
  steps: WorkshopFlowStepStatus[];
  capsules: WorkshopCapsules;
  seedCategory: string | null;
  seedRequirementId: string | null;
  /** Citations and material usage returned by the latest outline/body/revise reply. */
  citations?: DocumentCitation[];
  materialUsage?: MaterialUsage | null;
}

export interface WorkshopSessionSeed {
  templateKey?: WorkshopTemplateKey;
  params?: WorkshopParams;
  step?: WorkshopFlowStep;
  outline?: string;
  body?: string;
  title?: string;
  selectedDocId?: string | null;
  seedCategory?: string | null;
  seedRequirementId?: string | null;
  citations?: DocumentCitation[];
  materialUsage?: MaterialUsage | null;
}

export interface WorkshopEntryRequest {
  nonce: number;
  docId?: string | null;
  stageCategory?: string | null;
  requirementId?: string | null;
}
