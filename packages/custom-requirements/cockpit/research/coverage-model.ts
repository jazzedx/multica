/**
 * Pure knowledge-coverage model (no React, no network).
 *
 * A category only counts as covered when it holds at least one confirmed,
 * non-deprecated entry. Materials that are still parsing / unextracted /
 * failed to extract block the "complete" state so an unrefined project can
 * never present a full 100% coverage.
 */
import { parseMaterialMeta } from "./evidence-model";
import { buildOutlineCoverage, type OutlineGroupCoverage } from "./gap-model";
import {
  entryReviewState,
  isMaterialExtracted,
  materialHasExtractionSource,
  type EntryChangeInfo,
  type ProjectKnowledgeBase,
} from "./model";

/** Fixed denominator: the six standard knowledge categories (catalog order). */
export const KNOWLEDGE_COVERAGE_CATEGORIES = [
  { key: "business_process", title: "业务流程" },
  { key: "business_rule", title: "业务规则" },
  { key: "business_term", title: "业务术语" },
  { key: "role_responsibility", title: "角色与职责" },
  { key: "pain_goal", title: "业务痛点与目标" },
  { key: "open_question", title: "待确认问题" },
] as const;

export type CoverageCategoryState = "covered" | "pending_review" | "missing";
export type KnowledgeCoverageState = "complete" | "partial" | "pending" | "empty";

/** Structurally compatible with MULT-251's refinement summary (all fields optional). */
export interface CoverageRefinementInput {
  parsingCount?: number;
  parseFailedCount?: number;
  unextractedReadyCount?: number;
  extractingCount?: number;
  failedRetryableCount?: number;
  failedManualCount?: number;
  notExtractableCount?: number;
}

export interface CoverageRefinementCounts {
  /** 导入中 / 解析中 */
  parsing: number;
  /** 解析失败 */
  parseFailed: number;
  /** 已解析、待提炼 */
  unextracted: number;
  /** 提炼中 */
  extracting: number;
  /** 提炼失败（可重试 + 需人工） */
  extractionFailed: number;
  /** 无可检索文本且无可解析附件（待补录正文） */
  notExtractable: number;
  /** Sum of every blocking bucket above. */
  blocking: number;
}

export interface KnowledgeCoverageCategory {
  key: string;
  title: string;
  /** Non-deprecated entries in this category. */
  count: number;
  /** Entries confirmed by a human (deprecated excluded). */
  confirmedCount: number;
  /** Active entries still awaiting review. */
  pendingReviewCount: number;
  state: CoverageCategoryState;
  covered: boolean;
}

/** Primary coverage caliber: the 21-item standard research outline. */
export interface OutlineCoverageSummary {
  covered: number;
  total: number;
  missing: number;
  /** Outline coverage percent (primary display value). */
  percent: number;
  /** 7-group outline progress from `buildOutlineCoverage(catalog).groups`. */
  groups: readonly OutlineGroupCoverage[];
}

export interface KnowledgeCoverage {
  state: KnowledgeCoverageState;
  /** Compatibility field: category coverage (auxiliary caliber). */
  percent: number;
  coveredCategories: number;
  categoryCount: number;
  pendingReviewCategories: number;
  missingCategories: readonly string[];
  categoryCoverage: readonly KnowledgeCoverageCategory[];
  outline: OutlineCoverageSummary;
  refinement: CoverageRefinementCounts;
  /** Only `state === "complete"` may present the full 100% bar. */
  canShowFull: boolean;
}

function categoryTitle(key: string, title: string): string {
  const trimmed = title.trim();
  if (trimmed) return trimmed;
  return KNOWLEDGE_COVERAGE_CATEGORIES.find((category) => category.key === key)?.title ?? key;
}

/** Counts blocking material states derived from the catalog alone. */
export function deriveCoverageRefinement(
  catalog: ProjectKnowledgeBase | null,
): CoverageRefinementCounts {
  let parsing = 0;
  let parseFailed = 0;
  let unextracted = 0;
  let notExtractable = 0;

  for (const material of catalog?.materials ?? []) {
    const { status } = parseMaterialMeta(material);
    if (status === "导入中" || status === "解析中") {
      parsing += 1;
      continue;
    }
    if (status === "解析失败") {
      parseFailed += 1;
      continue;
    }
    if (isMaterialExtracted(material, catalog)) continue;
    if (!materialHasExtractionSource(material)) {
      notExtractable += 1;
    } else {
      unextracted += 1;
    }
  }

  return {
    parsing,
    parseFailed,
    unextracted,
    extracting: 0,
    extractionFailed: 0,
    notExtractable,
    blocking: parsing + parseFailed + unextracted + notExtractable,
  };
}

function pickCount(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.trunc(value));
}

/**
 * Resolves the blocking counts for coverage. When a MULT-251 refinement
 * summary is supplied, each supplied field overrides the catalog-derived
 * value; omitted fields fall back to the catalog derivation.
 */
export function resolveCoverageRefinement(
  catalog: ProjectKnowledgeBase | null,
  refinement?: CoverageRefinementInput | null,
): CoverageRefinementCounts {
  const base = deriveCoverageRefinement(catalog);
  if (!refinement) return base;

  const parsing = pickCount(refinement.parsingCount, base.parsing);
  const parseFailed = pickCount(refinement.parseFailedCount, base.parseFailed);
  const unextracted = pickCount(refinement.unextractedReadyCount, base.unextracted);
  const extracting = pickCount(refinement.extractingCount, base.extracting);
  const extractionFailed =
    pickCount(refinement.failedRetryableCount, 0) + pickCount(refinement.failedManualCount, 0);
  const notExtractable = pickCount(refinement.notExtractableCount, base.notExtractable);

  return {
    parsing,
    parseFailed,
    unextracted,
    extracting,
    extractionFailed,
    notExtractable,
    blocking: parsing + parseFailed + unextracted + extracting + extractionFailed + notExtractable,
  };
}

export function buildKnowledgeCoverage(input: {
  catalog: ProjectKnowledgeBase | null;
  changes?: Readonly<Record<string, EntryChangeInfo>>;
  refinement?: CoverageRefinementInput | null;
}): KnowledgeCoverage {
  const catalog = input.catalog;
  const changes = input.changes ?? {};

  const categoryCoverage: KnowledgeCoverageCategory[] = (catalog?.knowledge ?? []).map(
    (category) => {
      let count = 0;
      let confirmedCount = 0;
      for (const entry of category.entries) {
        const state = entryReviewState(entry, changes[entry.id] ?? null);
        if (state === "deprecated") continue;
        count += 1;
        if (state === "confirmed") confirmedCount += 1;
      }
      const pendingReviewCount = count - confirmedCount;
      const state: CoverageCategoryState =
        confirmedCount > 0 ? "covered" : count > 0 ? "pending_review" : "missing";
      return {
        key: category.key,
        title: categoryTitle(category.key, category.title),
        count,
        confirmedCount,
        pendingReviewCount,
        state,
        covered: state === "covered",
      };
    },
  );

  const categoryCount = categoryCoverage.length;
  const coveredCategories = categoryCoverage.filter(
    (category) => category.state === "covered",
  ).length;
  const pendingReviewCategories = categoryCoverage.filter(
    (category) => category.state === "pending_review",
  ).length;
  const missingCategories = categoryCoverage
    .filter((category) => category.state === "missing")
    .map((category) => category.key);

  const refinement = resolveCoverageRefinement(catalog, input.refinement ?? null);
  const outlineCoverage = buildOutlineCoverage(catalog);
  const outline: OutlineCoverageSummary = {
    covered: outlineCoverage.covered,
    total: outlineCoverage.total,
    missing: outlineCoverage.missing.length,
    percent: outlineCoverage.percent,
    groups: outlineCoverage.groups,
  };

  let state: KnowledgeCoverageState;
  if (categoryCount === 0) {
    state = "empty";
  } else if (refinement.blocking > 0) {
    state = "pending";
  } else if (outline.missing === 0) {
    state = "complete";
  } else {
    state = "partial";
  }

  const percent = categoryCount > 0 ? Math.round((coveredCategories / categoryCount) * 100) : 0;

  return {
    state,
    percent,
    coveredCategories,
    categoryCount,
    pendingReviewCategories,
    missingCategories,
    categoryCoverage,
    outline,
    refinement,
    canShowFull: state === "complete",
  };
}
