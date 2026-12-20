import type { AnalysisPackage } from "./analysis-model";
import {
  PRD_DRAFT_SOURCE_AI,
  PRD_GENERATION_METHOD,
  prdRequirementReferences,
  type PrdDraftBundle,
} from "./prd-model";
import {
  UED_DRAFT_SOURCE_AI,
  UED_GENERATION_METHOD,
  type UedDraftBundle,
  type UedPrdSource,
} from "./ued-model";
import { allKnowledgeEntries, buildStageDocContent, type DocsCatalog } from "./model";
import { parsePrdSpec } from "./studio-model";

/**
 * Contract between the docs workbench and the server `spec_draft` intent
 * (`server/internal/custom/workbench/spec.go`): the server renders canonical
 * PRD/UED Markdown (parseable by the existing G3/G4 prechecks) together with
 * validated source citations and pending-confirmation annotations.
 */
export interface SpecDraftCitation {
  type: string;
  id: string;
  title: string;
  quote: string;
}

export type SpecDraftReply =
  | {
      available: true;
      kind: "prd" | "ued";
      body: string;
      citations: SpecDraftCitation[];
      pending: string[];
    }
  | { available: false; reason: string };

const UNUSABLE_REASON = "AI 草稿返回内容无法识别";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseCitations(value: unknown): SpecDraftCitation[] {
  if (!Array.isArray(value)) return [];
  const citations: SpecDraftCitation[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const id = asString(record.id);
    if (!id) continue;
    citations.push({
      type: asString(record.type) || "material",
      id,
      title: asString(record.title) || id,
      quote: asString(record.quote),
    });
  }
  return citations;
}

function parsePending(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed || result.includes(trimmed)) continue;
    result.push(trimmed);
  }
  return result;
}

/** Validates one `spec_draft` response before the page uses it. */
export function parseSpecDraftReply(raw: unknown, kind: "prd" | "ued"): SpecDraftReply {
  const record = asRecord(raw);
  if (!record) return { available: false, reason: UNUSABLE_REASON };
  if (record.available !== true) {
    const reason = asString(record.reason);
    return { available: false, reason: reason || UNUSABLE_REASON };
  }
  const body = asString(record.body);
  if (!body) return { available: false, reason: UNUSABLE_REASON };
  return {
    available: true,
    kind,
    body,
    citations: parseCitations(record.citations),
    pending: parsePending(record.pending),
  };
}

function uniqueStrings(values: readonly string[]): string[] {
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || result.includes(trimmed)) continue;
    result.push(trimmed);
  }
  return result;
}

function citationKnowledgeIds(citations: readonly SpecDraftCitation[]): string[] {
  return citations
    .filter((citation) => citation.type !== "material")
    .map((citation) => citation.id);
}

/** Wraps an AI-authored PRD body into the same stage doc header as the template. */
export function buildPrdDraftFromAi(input: {
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog: DocsCatalog | null;
  pkg: AnalysisPackage;
  body: string;
  citations?: readonly SpecDraftCitation[];
}): PrdDraftBundle {
  const confirmedRules = allKnowledgeEntries(input.catalog).filter(
    (entry) => entry.id.toUpperCase().startsWith("BR-") && entry.status.trim() === "已确认",
  );
  const sourceKnowledgeIds = uniqueStrings([
    ...input.pkg.knowledge.filter((ref) => ref.found).map((ref) => ref.id),
    ...confirmedRules.map((entry) => entry.id),
    ...citationKnowledgeIds(input.citations ?? []),
  ]);
  const upstreamDocs = input.pkg.stageDocs
    .filter((doc) => doc.category.trim() !== "PRD")
    .map((doc) => `${doc.docId}@${doc.revision ?? "?"}`);
  const upstreamRevision = upstreamDocs.length > 0 ? upstreamDocs.join("；") : null;
  const title = `PRD - ${input.requirementId} ${input.requirementTitle}`.trim();
  const content = buildStageDocContent({
    title,
    project: input.projectName,
    relatedRequirements: [input.requirementId],
    category: "PRD",
    versionNote: PRD_GENERATION_METHOD,
    sourceKnowledgeIds,
    body: input.body,
    generationMethod: PRD_GENERATION_METHOD,
    draftSource: PRD_DRAFT_SOURCE_AI,
    ...(upstreamRevision ? { upstreamRevision } : {}),
  });
  return {
    title,
    content,
    requirementId: input.requirementId,
    requirements: parsePrdSpec(content).requirements,
    sourceKnowledgeIds,
    upstreamRevision,
  };
}

/** Wraps an AI-authored UED body into the same stage doc header as the template. */
export function buildUedDraftFromAi(input: {
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog?: DocsCatalog | null;
  prd: UedPrdSource;
  body: string;
  citations?: readonly SpecDraftCitation[];
}): UedDraftBundle {
  const spec = parsePrdSpec(input.prd.content ?? "");
  const requirementIds = spec.requirements.map((requirement) => requirement.id);
  const sourceKnowledgeIds: string[] = [];
  for (const requirement of spec.requirements) {
    for (const ref of prdRequirementReferences(requirement)) {
      if (!sourceKnowledgeIds.includes(ref)) sourceKnowledgeIds.push(ref);
    }
  }
  for (const id of citationKnowledgeIds(input.citations ?? [])) {
    if (!sourceKnowledgeIds.includes(id)) sourceKnowledgeIds.push(id);
  }
  const title = `UED - ${input.requirementId} ${input.requirementTitle}`.trim();
  const upstreamRevision = `PRD ${input.prd.docId}@${input.prd.revision}`;
  const content = buildStageDocContent({
    title,
    project: input.projectName,
    relatedRequirements: [input.requirementId],
    category: "UED",
    versionNote: UED_GENERATION_METHOD,
    sourceKnowledgeIds,
    sourceRequirementIds: requirementIds,
    body: input.body,
    generationMethod: UED_GENERATION_METHOD,
    draftSource: UED_DRAFT_SOURCE_AI,
    upstreamRevision,
  });
  return {
    title,
    content,
    requirementId: input.requirementId,
    requirementIds,
    sourceKnowledgeIds,
    upstreamDocId: input.prd.docId,
    upstreamRevision: input.prd.revision,
  };
}
