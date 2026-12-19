import {
  analysisDecisionComment,
  type AnalysisDecision,
  type AnalysisDisposition,
  type AnalysisPackage,
} from "./analysis-model";
import {
  allKnowledgeEntries,
  categoryForEntry,
  mergeKnowledgeSource,
  type DocsCatalog,
  type DocsKnowledgeEntry,
  type KnowledgeEntryDraft,
} from "./model";
import type { ReviewStaleRef } from "./review-model";

export interface EvidenceKnowledgeItem {
  id: string;
  title: string;
  content: string;
  source: string;
  status: string;
  categoryKey: string | null;
  relatedRequirements: string[];
  disposition: AnalysisDisposition | null;
}

export interface EvidenceOqItem {
  id: string;
  title: string;
  content: string;
  source: string;
  status: string;
  categoryKey: string | null;
  disposition: AnalysisDisposition | null;
}

export interface EvidenceView {
  requirementId: string;
  requirementTitle: string;
  confirmed: EvidenceKnowledgeItem[];
  pending: EvidenceKnowledgeItem[];
  openQuestions: EvidenceOqItem[];
  stale: ReviewStaleRef[];
}

/** Loosely compares entry titles across punctuation and whitespace differences. */
export function normalizeEvidenceTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s，。、；;：:,.!?！？（）()【】「」『』"'“”‘’_\-—/\\]+/g, "");
}

function dispositionFor(
  pkg: AnalysisPackage,
  entryId: string,
): AnalysisDisposition | null {
  return pkg.scope.dispositions[entryId.trim().toUpperCase()] ?? null;
}

/**
 * Splits the requirement's referenced knowledge and open questions into the
 * three evidence groups used by the studio right column. Only catalog-backed
 * entries are returned; confirmed entries never mix with pending ones.
 */
export function buildEvidenceView(input: {
  pkg: AnalysisPackage;
  catalog: DocsCatalog | null;
  stale?: readonly ReviewStaleRef[];
}): EvidenceView {
  const entryById = new Map(
    allKnowledgeEntries(input.catalog).map((entry) => [
      entry.id.trim().toUpperCase(),
      entry,
    ]),
  );
  const confirmed: EvidenceKnowledgeItem[] = [];
  const pending: EvidenceKnowledgeItem[] = [];
  for (const ref of input.pkg.knowledge) {
    const entry = entryById.get(ref.id.trim().toUpperCase());
    if (!entry) continue;
    const status = entry.status.trim() || ref.status.trim();
    if (status === "已废弃") continue;
    const item: EvidenceKnowledgeItem = {
      id: entry.id,
      title: entry.title,
      content: entry.content,
      source: entry.source,
      status: status || "待确认",
      categoryKey: categoryForEntry(input.catalog, entry.id)?.key ?? ref.categoryKey,
      relatedRequirements: [...entry.relatedRequirements],
      disposition: dispositionFor(input.pkg, entry.id),
    };
    if (status === "已确认") confirmed.push(item);
    else pending.push(item);
  }

  const openQuestions: EvidenceOqItem[] = [];
  for (const ref of input.pkg.openQuestions) {
    const entry = entryById.get(ref.id.trim().toUpperCase());
    if (!entry) continue;
    const status = entry.status.trim() || ref.status.trim();
    if (status === "已确认" || status === "已废弃") continue;
    openQuestions.push({
      id: entry.id,
      title: entry.title,
      content: entry.content,
      source: entry.source,
      status: status || "待确认",
      categoryKey: categoryForEntry(input.catalog, entry.id)?.key ?? ref.categoryKey,
      disposition: dispositionFor(input.pkg, entry.id),
    });
  }

  return {
    requirementId: input.pkg.requirementId,
    requirementTitle: input.pkg.requirementTitle,
    confirmed,
    pending,
    openQuestions,
    stale: [...(input.stale ?? [])],
  };
}

/**
 * Finds another catalog entry with the same normalized title that is already
 * 已确认 or 已废弃, blocking a writeback from overwriting a locked decision.
 */
export function findLockedSameTitleEntry(
  catalog: DocsCatalog | null,
  entryId: string,
  title: string,
): DocsKnowledgeEntry | null {
  const wantedId = entryId.trim().toUpperCase();
  const wantedTitle = normalizeEvidenceTitle(title);
  if (!wantedTitle) return null;
  const entries = allKnowledgeEntries(catalog);
  const self = entries.find((entry) => entry.id.trim().toUpperCase() === wantedId);
  if (self && (self.status === "已确认" || self.status === "已废弃")) return null;
  for (const entry of entries) {
    if (entry.id.trim().toUpperCase() === wantedId) continue;
    if (entry.status !== "已确认" && entry.status !== "已废弃") continue;
    if (normalizeEvidenceTitle(entry.title) === wantedTitle) return entry;
  }
  return null;
}

export function buildEvidenceWritebackDraft(
  current: DocsKnowledgeEntry,
  patch: { title?: string; content?: string; status?: string },
  requirementId?: string,
): KnowledgeEntryDraft {
  const requirement = requirementId?.trim();
  const source = requirement
    ? mergeKnowledgeSource(current.source, [`需求：${requirement}`])
    : current.source.trim();
  return {
    id: current.id,
    title: (patch.title ?? current.title).trim(),
    content: (patch.content ?? current.content).trim(),
    source,
    relatedRequirements: [...current.relatedRequirements],
    status: (patch.status ?? current.status).trim() || "待确认",
  };
}

/** Builds a decision comment that updates one OQ disposition without losing others. */
export function buildOqDecisionComment(input: {
  requirementId: string;
  decision: AnalysisDecision;
  id: string;
  choice: string;
  owner?: string;
  note?: string;
}): string {
  const targetId = input.id.trim().toUpperCase();
  const existing = input.decision.dispositions[targetId];
  const next: AnalysisDisposition = {
    id: targetId,
    decision: input.choice.trim(),
    owner: (input.owner ?? existing?.owner ?? "").trim(),
    note: (input.note ?? existing?.note ?? "").trim(),
  };
  const dispositions: AnalysisDisposition[] = [];
  let replaced = false;
  for (const item of Object.values(input.decision.dispositions)) {
    if (item.id.trim().toUpperCase() === targetId) {
      dispositions.push(next);
      replaced = true;
    } else {
      dispositions.push(item);
    }
  }
  if (!replaced) dispositions.push(next);
  return analysisDecisionComment({
    requirementId: input.requirementId,
    scope: input.decision.scope,
    exclusions: input.decision.exclusions,
    exclusionsExplicit: input.decision.exclusionsRecorded,
    dispositions,
  });
}

export function buildOqAnswerDraft(
  current: DocsKnowledgeEntry,
  answer: string,
): KnowledgeEntryDraft {
  const base = current.content.trim();
  const reply = `回答：${answer.trim()}`;
  return {
    id: current.id,
    title: current.title,
    content: base ? `${base}\n\n${reply}` : reply,
    source: current.source,
    relatedRequirements: [...current.relatedRequirements],
    status: "已确认",
  };
}

/** Prefills the analysis session input; it never sends or fabricates a reply. */
export function evidenceAgentQuestion(
  entry: Pick<DocsKnowledgeEntry, "id" | "title" | "content" | "status">,
  requirementId: string,
): string {
  const lines = [
    `请结合需求 ${requirementId.trim()} 的上下文，帮我确认知识条目 ${entry.id}「${entry.title}」。`,
  ];
  if (entry.content.trim()) lines.push(`条目内容：${entry.content.trim()}`);
  lines.push("请说明它与本需求的关系、影响，以及建议的确认结论。");
  return lines.join("\n");
}
