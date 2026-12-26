import { researchDeliverableDocs } from "./deliverable-model";
import { isMaterialParseReady } from "./evidence-model";
import {
  emptyExtractionStore,
  summarizeMaterialRefinement,
  type ExtractionStore,
  type RefinementSummary,
} from "./extraction-model";
import {
  entryReviewState,
  materialDisplayName,
  researchStats,
  type EntryChangeInfo,
  type KnowledgeBaseCategory,
  type ProjectKnowledgeBase,
} from "./model";

/**
 * Pure model behind the research overview page. Every number is derived from
 * the data the workbench already holds (project knowledge base, entry changes,
 * project candidates and the doc tree) — no new request and no new table.
 */

export interface ResearchOverviewInput {
  catalog: ProjectKnowledgeBase | null;
  changes?: Readonly<Record<string, EntryChangeInfo>>;
  /** Current project candidate requirements (only their `updatedAt` is used). */
  candidates?: readonly { updatedAt?: string | null }[];
  /** `updatedAt` by doc id, from the workspace doc tree. Missing ids are ignored. */
  docUpdatedAt?: Readonly<Record<string, string>>;
  /** Pending change proposals in the local review store (`pendingProposalCount`). */
  pendingReviewCount?: number;
  /** Persisted per-material extraction state; defaults to an empty store. */
  extraction?: ExtractionStore;
  /** Pending draft counts by material id (`MAT-NNN`). */
  pendingDraftCounts?: ReadonlyMap<string, number>;
}

export interface ResearchOverviewCategoryCoverage {
  key: string;
  title: string;
  /** Non-deprecated entries in this category. */
  count: number;
  covered: boolean;
}

export interface ResearchOverviewModel {
  /** True when the project has no materials, no knowledge entries and no candidates. */
  empty: boolean;
  materialCount: number;
  knowledgeCount: number;
  confirmedKnowledgeCount: number;
  candidateCount: number;
  deliverableCount: number;
  /** 0–100: share of the knowledge categories holding at least one live entry. */
  coveragePercent: number;
  coveredCategories: number;
  categoryCount: number;
  categoryCoverage: readonly ResearchOverviewCategoryCoverage[];
  /** Entries still waiting for a human: pending / added / revised (never conflicts). */
  pendingCount: number;
  /** AI change proposals waiting for review (`pendingProposalCount` of the review store). */
  pendingReviewCount: number;
  conflictCount: number;
  /** Materials ready to be read / cited / extracted (已解析). */
  readyMaterialCount: number;
  /** Materials still importing or parsing. */
  parsingMaterialCount: number;
  /** Materials whose parse failed, with the reason for the overview card. */
  failedMaterials: readonly { id: string; name: string; parseError: string }[];
  /** Knowledge-refinement partition counts across the project's materials. */
  refinement: RefinementSummary;
  /** Newest timestamp across the project's knowledge docs and candidates, ISO-8601. */
  lastUpdatedAt: string | null;
}

/** Doc ids that belong to the project knowledge base (materials, knowledge, stage and archive docs). */
export function researchProjectDocIds(catalog: ProjectKnowledgeBase | null): string[] {
  if (!catalog) return [];
  const ids = new Set<string>();
  const add = (id?: string | null) => {
    if (id && id.trim()) ids.add(id.trim());
  };
  add(catalog.tree.indexDoc?.id);
  for (const material of catalog.materials) add(material.docId);
  for (const category of catalog.knowledge) {
    for (const document of category.documents) add(document.id);
  }
  for (const doc of catalog.stageDocs) add(doc.docId);
  for (const doc of catalog.archiveDocs ?? []) add(doc.id);
  return Array.from(ids);
}

function latestTimestamp(values: Iterable<string | null | undefined>): string | null {
  let best: string | null = null;
  let bestTime = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    const raw = value?.trim();
    if (!raw) continue;
    const time = Date.parse(raw);
    if (Number.isNaN(time)) continue;
    if (time > bestTime) {
      bestTime = time;
      best = raw;
    }
  }
  return best;
}

/** Formats a timestamp as `YYYY-MM-DD HH:mm` in the viewer's local time. */
export function formatResearchUpdatedAt(value: string | null): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  const date = new Date(time);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function categoryCount(category: KnowledgeBaseCategory): number {
  return category.entries.filter((entry) => entryReviewState(entry) !== "deprecated").length;
}

export function buildResearchOverview(input: ResearchOverviewInput): ResearchOverviewModel {
  const catalog = input.catalog;
  const changes = input.changes ?? {};
  const candidates = input.candidates ?? [];

  const categoryCoverage: ResearchOverviewCategoryCoverage[] = (catalog?.knowledge ?? []).map(
    (category) => {
      const count = categoryCount(category);
      return { key: category.key, title: category.title, count, covered: count > 0 };
    },
  );
  const categoryCountTotal = categoryCoverage.length;
  const coveredCategories = categoryCoverage.filter((item) => item.covered).length;
  const coveragePercent =
    categoryCountTotal > 0 ? Math.round((coveredCategories / categoryCountTotal) * 100) : 0;

  let knowledgeCount = 0;
  let confirmedKnowledgeCount = 0;
  let pendingCount = 0;
  for (const category of catalog?.knowledge ?? []) {
    for (const entry of category.entries) {
      const state = entryReviewState(entry, changes[entry.id] ?? null);
      if (state === "deprecated") continue;
      knowledgeCount += 1;
      if (state === "confirmed") confirmedKnowledgeCount += 1;
      if (state === "pending" || state === "added" || state === "revised") pendingCount += 1;
    }
  }

  const materialCount = catalog?.materials.length ?? 0;
  const materials = catalog?.materials ?? [];
  const readyMaterialCount = materials.filter((material) => isMaterialParseReady(material)).length;
  const parsingMaterialCount = materials.filter((material) => {
    const status = (material.parseStatus ?? "").trim();
    return status === "导入中" || status === "解析中";
  }).length;
  const failedMaterials = materials
    .filter((material) => (material.parseStatus ?? "").trim() === "解析失败")
    .map((material) => ({
      id: material.materialId,
      name: materialDisplayName(material),
      parseError: (material.parseError ?? "").trim(),
    }));
  const deliverableCount = researchDeliverableDocs(catalog).length;
  const conflictCount = researchStats(catalog, changes).conflicts;
  const refinement = summarizeMaterialRefinement(materials, {
    catalog,
    extraction: input.extraction ?? emptyExtractionStore(),
    pendingDraftCounts: input.pendingDraftCounts,
  });

  const docUpdatedAt = input.docUpdatedAt ?? {};
  const docTimestamps = researchProjectDocIds(catalog).map((id) => docUpdatedAt[id]);
  const candidateTimestamps = candidates.map((candidate) => candidate.updatedAt ?? null);
  const lastUpdatedAt = latestTimestamp([...docTimestamps, ...candidateTimestamps]);

  return {
    empty: materialCount === 0 && knowledgeCount === 0 && candidates.length === 0,
    materialCount,
    knowledgeCount,
    confirmedKnowledgeCount,
    candidateCount: candidates.length,
    deliverableCount,
    coveragePercent,
    coveredCategories,
    categoryCount: categoryCountTotal,
    categoryCoverage,
    pendingCount,
    pendingReviewCount: input.pendingReviewCount ?? 0,
    conflictCount,
    readyMaterialCount,
    parsingMaterialCount,
    failedMaterials,
    refinement,
    lastUpdatedAt,
  };
}
