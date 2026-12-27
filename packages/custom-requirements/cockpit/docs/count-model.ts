import { materialStatusConfirmed } from "./material-model";
import { isOpenQuestion } from "./model";
import type { AnalysisPackage } from "./analysis-model";
import type {
  WorkshopContext,
  WorkshopMaterialOption,
  WorkshopMaterialSelection,
} from "./workshop-model";

/**
 * MULT-254 shared counting contract for the docs workbench (专注审阅 + 文档工坊).
 * Both surfaces derive every displayed material/knowledge count from these pure
 * helpers so the same status always lands in the same bucket.
 */

export type KnowledgeStatusBucket = "confirmed" | "pending" | "deprecated" | "missing";
export type MaterialStatusBucket = "confirmed" | "pending";

export interface KnowledgeCountBreakdown {
  total: number;
  confirmed: number;
  pending: number;
  deprecated: number;
  missing: number;
}

export function knowledgeStatusBucket(ref: {
  found?: boolean;
  status?: string | null;
}): KnowledgeStatusBucket {
  if (ref.found === false) return "missing";
  const status = (ref.status ?? "").trim();
  if (status === "已确认") return "confirmed";
  if (status === "已废弃") return "deprecated";
  return "pending";
}

export function materialStatusBucket(status?: string | null): MaterialStatusBucket {
  return materialStatusConfirmed(status) ? "confirmed" : "pending";
}

export function summarizeKnowledgeRefs(
  refs: readonly { found?: boolean; status?: string | null }[],
): KnowledgeCountBreakdown {
  const breakdown: KnowledgeCountBreakdown = {
    total: 0,
    confirmed: 0,
    pending: 0,
    deprecated: 0,
    missing: 0,
  };
  for (const ref of refs) {
    breakdown.total += 1;
    breakdown[knowledgeStatusBucket(ref)] += 1;
  }
  return breakdown;
}

export interface AnalysisCountSummary {
  materials: { traceTotal: number; traceFound: number; traceMissing: number };
  extra: { selected: number; total: number };
  projectMaterialsTotal: number;
  knowledge: KnowledgeCountBreakdown;
  openQuestions: number;
  stageDocs: number;
}

export function summarizeAnalysisCounts(input: {
  pkg: Pick<AnalysisPackage, "materials" | "knowledge" | "openQuestions" | "stageDocs">;
  extraSelectedIds: readonly string[];
  extraOptions: readonly { id: string }[];
}): AnalysisCountSummary {
  const traceTotal = input.pkg.materials.length;
  const traceFound = input.pkg.materials.filter((material) => material.found).length;
  const traceMissing = traceTotal - traceFound;
  const knowledgeRefs = input.pkg.knowledge.filter((ref) => !isOpenQuestion({ id: ref.id }));
  const extraTotal = input.extraOptions.length;
  const extraOptionIds = new Set(
    input.extraOptions.map((option) => option.id.trim().toUpperCase()),
  );
  const extraSelected = input.extraSelectedIds.filter((id) =>
    extraOptionIds.has(id.trim().toUpperCase()),
  ).length;
  return {
    materials: { traceTotal, traceFound, traceMissing },
    extra: { selected: extraSelected, total: extraTotal },
    projectMaterialsTotal: traceFound + extraTotal,
    knowledge: summarizeKnowledgeRefs(knowledgeRefs),
    openQuestions: input.pkg.openQuestions.length,
    stageDocs: input.pkg.stageDocs.length,
  };
}

export interface WorkshopMaterialSelectionSummary {
  mode: "default_all" | "manual";
  selected: number;
  total: number;
  confirmed: number;
  pending: number;
  selectedIds: string[];
  selectedOptions: readonly WorkshopMaterialOption[];
  breakdown: string;
}

const BREAKDOWN_LIMIT = 8;

export function summarizeWorkshopMaterialSelection(
  selection: Pick<WorkshopMaterialSelection, "options" | "selectedIds" | "mode">,
): WorkshopMaterialSelectionSummary {
  const selectedIdSet = new Set(selection.selectedIds);
  const selectedOptions = selection.options.filter((option) => selectedIdSet.has(option.id));
  const confirmed = selectedOptions.filter((option) => option.confirmed).length;
  const items = selectedOptions.map(
    (option) => `${option.id} ${option.confirmed ? "已处理" : "待确认"}`,
  );
  const visibleItems =
    items.length > BREAKDOWN_LIMIT
      ? `${items.slice(0, BREAKDOWN_LIMIT).join("、")} 等 ${items.length} 份`
      : items.join("、");
  return {
    mode: selection.mode,
    selected: selection.selectedIds.length,
    total: selection.options.length,
    confirmed,
    pending: selectedOptions.length - confirmed,
    selectedIds: [...selection.selectedIds],
    selectedOptions,
    breakdown: visibleItems || "无",
  };
}

export interface WorkshopBasisCounts {
  knowledge: KnowledgeCountBreakdown;
  openQuestions: number;
  stageDocs: number;
  archiveDocs: number;
  materials: number;
  materialsConfirmed: number;
  materialsPending: number;
}

export function buildWorkshopBasisCounts(
  context: Pick<
    WorkshopContext,
    "knowledge" | "openQuestions" | "stageDocs" | "archiveDocs" | "materials"
  >,
): WorkshopBasisCounts {
  const knowledge = summarizeKnowledgeRefs(
    context.knowledge.map((source) => ({ found: true, status: source.status })),
  );
  const materialsConfirmed = context.materials.filter((source) =>
    materialStatusConfirmed(source.materialStatus),
  ).length;
  return {
    knowledge,
    openQuestions: context.openQuestions.length,
    stageDocs: context.stageDocs.length,
    archiveDocs: context.archiveDocs.length,
    materials: context.materials.length,
    materialsConfirmed,
    materialsPending: context.materials.length - materialsConfirmed,
  };
}
