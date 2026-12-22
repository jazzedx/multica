import type { AnalysisGateId } from "../../lifecycle";
import { ANALYSIS_GATE_SEQUENCE, ANALYSIS_GATE_TITLES } from "../../lifecycle";
import type { WorkbenchRequirement } from "../workbench-model";
import type { GateQueueItem } from "./queue-model";
import {
  buildG3SoftRisks,
  inlineArtifactKindLabel,
  inlineArtifactRefForStageDoc,
  type InlineArtifactRef,
} from "./inline-artifact-model";
import {
  categoryForEntry,
  stageDocForRequirement,
  type DocsCatalog,
  type DocsKnowledgeCategory,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
} from "./model";

/**
 * MULT-185 pure model for the v2「待我拍板」unified decision cards.
 * Every card is projected from real requirement queues and the catalog; the
 * AI next-step text is derived from those real fields (never invented), and a
 * jump target is only produced when a real stage doc is linked.
 */

export type PendingDecisionKind = "gate" | "knowledge" | "oq";

export type PendingKindFilter = "all" | PendingDecisionKind;
export type PendingWaitBucket = "under1h" | "1to24h" | "over24h";
export type PendingWaitFilter = "all" | PendingWaitBucket;

export interface PendingWaitInfo {
  bucket: PendingWaitBucket;
  minutes: number;
}

export interface PendingDecisionJump {
  ref: InlineArtifactRef;
  label: string;
  locateId: string;
}

export interface PendingDecisionBase {
  key: string;
  kind: PendingDecisionKind;
  id: string;
  title: string;
  suggestion: string;
  jump: PendingDecisionJump | null;
  /** Real ISO timestamp the item started waiting; null when no timestamp exists. */
  waitingSince: string | null;
  wait: PendingWaitInfo | null;
}

export interface PendingGateDecision extends PendingDecisionBase {
  kind: "gate";
  requirementId: string;
  requirementTitle: string;
  status: string;
  gateId: AnalysisGateId;
  gateShortLabel: string;
  gateTitle: string;
  risks: string[];
  relatedDoc: DocsStageDoc | null;
  /** Hard problems, soft risks or full artifact review block batch approval. */
  highRisk: boolean;
  highRiskReason: string | null;
}

export interface PendingKnowledgeDecision extends PendingDecisionBase {
  kind: "knowledge";
  entry: DocsKnowledgeEntry;
  categoryKey: string | null;
  categoryTitle: string;
  source: string;
  relatedRequirements: readonly string[];
}

export interface PendingOqDecision extends PendingDecisionBase {
  kind: "oq";
  entry: DocsKnowledgeEntry;
  categoryKey: string | null;
  categoryTitle: string;
  source: string;
  relatedRequirements: readonly string[];
  relatedRequirementId: string | null;
  relatedRequirementTitle: string | null;
}

export type PendingDecision = PendingGateDecision | PendingKnowledgeDecision | PendingOqDecision;

export interface PendingDecisionCounts {
  total: number;
  gate: number;
  knowledge: number;
  oq: number;
}

export function pendingWaitInfo(
  waitingSince: string | null | undefined,
  now: number,
): PendingWaitInfo | null {
  if (!waitingSince || !Number.isFinite(now)) return null;
  const since = Date.parse(waitingSince);
  if (!Number.isFinite(since)) return null;
  const elapsed = Math.max(0, now - since);
  const minutes = Math.floor(elapsed / 60000);
  const bucket: PendingWaitBucket =
    elapsed < 3600000 ? "under1h" : elapsed < 86400000 ? "1to24h" : "over24h";
  return { bucket, minutes };
}

export interface PendingFilterState {
  kind: PendingKindFilter;
  wait: PendingWaitFilter;
}

export interface PendingFilterCounts {
  kinds: Readonly<Record<PendingKindFilter, number>>;
  waits: Readonly<Record<PendingWaitFilter, number>>;
}

export function pendingFilterCounts(
  decisions: readonly PendingDecision[],
  filter: PendingFilterState,
): PendingFilterCounts {
  const kinds: Record<PendingKindFilter, number> = {
    all: 0,
    gate: 0,
    knowledge: 0,
    oq: 0,
  };
  const waits: Record<PendingWaitFilter, number> = {
    all: 0,
    under1h: 0,
    "1to24h": 0,
    over24h: 0,
  };
  for (const decision of decisions) {
    if (filter.wait === "all" || decision.wait?.bucket === filter.wait) {
      kinds.all += 1;
      kinds[decision.kind] += 1;
    }
    if (filter.kind === "all" || decision.kind === filter.kind) {
      waits.all += 1;
      if (decision.wait) waits[decision.wait.bucket] += 1;
    }
  }
  return { kinds, waits };
}

export function filterPendingDecisions(
  decisions: readonly PendingDecision[],
  filter: PendingFilterState,
): PendingDecision[] {
  return decisions.filter(
    (decision) =>
      (filter.kind === "all" || decision.kind === filter.kind) &&
      (filter.wait === "all" || decision.wait?.bucket === filter.wait),
  );
}

export interface PendingBatchPolicy {
  batchable: boolean;
  highRisk: boolean;
  reason: string | null;
}

/**
 * Batch handling policy: only knowledge confirmation is batchable. Gate
 * sign-offs always stay manual per-item prechecked actions, and high-risk
 * gates explicitly block any batch path with a visible reason.
 */
export function pendingBatchPolicy(decision: PendingDecision): PendingBatchPolicy {
  if (decision.kind === "knowledge") {
    return {
      batchable: false,
      highRisk: false,
      reason: "待确认知识请到调研工作台确认或修订，文档工作台只读",
    };
  }
  if (decision.kind === "oq") {
    return {
      batchable: false,
      highRisk: false,
      reason: "未决 OQ 需到调研工作台逐条回答或延期，不参与批量",
    };
  }
  if (decision.highRisk) {
    return {
      batchable: false,
      highRisk: true,
      reason: `高风险门禁禁止批量通过：${decision.highRiskReason ?? "需要完整审阅"}`,
    };
  }
  return {
    batchable: false,
    highRisk: false,
    reason: "门禁签认需逐条人工点击并通过预检",
  };
}

export function deriveGateWaitingSince(
  gateId: AnalysisGateId,
  comments: readonly { content?: string | null; created_at?: string | null }[],
): string | null {
  const index = ANALYSIS_GATE_SEQUENCE.indexOf(gateId);
  if (index <= 0) return null;
  const previousGate = ANALYSIS_GATE_SEQUENCE[index - 1];
  if (!previousGate) return null;
  const marker = new RegExp(`<!--\\s*pipeline:gate\\s+gate=${previousGate}\\s*-->`);
  const timestamps = comments
    .filter(
      (comment) =>
        typeof comment.created_at === "string" &&
        Number.isFinite(Date.parse(comment.created_at)) &&
        marker.test(comment.content ?? ""),
    )
    .map((comment) => comment.created_at as string)
    .sort((left, right) => left.localeCompare(right));
  return timestamps.length > 0 ? timestamps[timestamps.length - 1]! : null;
}

export function pendingDecisionCounts(
  decisions: readonly PendingDecision[],
): PendingDecisionCounts {
  const counts: PendingDecisionCounts = { total: decisions.length, gate: 0, knowledge: 0, oq: 0 };
  for (const decision of decisions) counts[decision.kind] += 1;
  return counts;
}

const GATE_DOC_CATEGORIES: Partial<Record<AnalysisGateId, string>> = {
  gate_3: "PRD",
  gate_4: "UED",
  gate_5: "契约与决策",
};

function normalizeId(value: string): string {
  return value.trim().toUpperCase();
}

function docPriority(doc: DocsStageDoc, order: readonly string[]): number {
  const category = doc.category.trim();
  const index = order.findIndex((entry) => category === entry || category.includes(entry));
  return index < 0 ? order.length : index;
}

function findStageDocForEntry(
  catalog: DocsCatalog | null,
  entry: DocsKnowledgeEntry,
  relatedRequirementIds: readonly string[],
  preferOrder: readonly string[],
): DocsStageDoc | null {
  if (!catalog) return null;
  const docs = catalog.stageDocs.filter((doc): doc is DocsStageDoc & { docId: string } =>
    Boolean(doc.docId),
  );
  if (docs.length === 0) return null;
  const entryId = normalizeId(entry.id);
  const sourceMatches = docs.filter((doc) =>
    doc.sourceKnowledgeIds.some((id) => normalizeId(id) === entryId),
  );
  const related = relatedRequirementIds.map(normalizeId);
  const requirementMatches =
    related.length === 0
      ? []
      : docs.filter((doc) =>
          doc.relatedRequirements.some((id) => related.includes(normalizeId(id))),
        );
  const candidates = sourceMatches.length > 0 ? sourceMatches : requirementMatches;
  if (candidates.length === 0) return null;
  return [...candidates].sort(
    (left, right) =>
      docPriority(left, preferOrder) - docPriority(right, preferOrder) ||
      (right.revision ?? 0) - (left.revision ?? 0),
  )[0]!;
}

function jumpForStageDoc(doc: DocsStageDoc, locateId: string): PendingDecisionJump {
  const ref = inlineArtifactRefForStageDoc(doc);
  const label = doc.category.trim() || inlineArtifactKindLabel(ref.kind);
  return { ref, label: `定位到 ${label}`, locateId };
}

export function gateRelatedDoc(
  catalog: DocsCatalog | null,
  requirementId: string,
  gateId: AnalysisGateId,
): DocsStageDoc | null {
  if (!catalog) return null;
  const category = GATE_DOC_CATEGORIES[gateId];
  if (category) {
    return stageDocForRequirement(catalog.stageDocs, requirementId, category);
  }
  for (const fallback of ["PRD", "UED", "契约与决策"]) {
    const doc = stageDocForRequirement(catalog.stageDocs, requirementId, fallback);
    if (doc?.docId) return doc;
  }
  return null;
}

export function suggestGateNextStep(input: {
  gateId: AnalysisGateId;
  requirementTitle: string;
  risks: readonly string[];
  relatedDoc: DocsStageDoc | null;
}): string {
  const title = input.requirementTitle.trim() || "该需求";
  switch (input.gateId) {
    case "gate_2":
      return `核对「${title}」的范围与排除项，确认无误后由你点击通过范围确认。`;
    case "gate_3":
      if (input.risks.length > 0) {
        return `PRD 确认有 ${input.risks.length} 项软风险待确认，建议逐项核对后由你点击记录风险并通过 PRD 确认。`;
      }
      return input.relatedDoc
        ? `PRD 草稿《${input.relatedDoc.docTitle}》已就绪，建议核对规则与预检后由你点击通过 PRD 确认。`
        : "建议先核对 PRD 草稿与预检结果，再由你点击通过 PRD 确认；AI 不能代签。";
    case "gate_4":
      return input.relatedDoc
        ? `UED《${input.relatedDoc.docTitle}》已就绪，建议核对交互与状态覆盖后由你点击通过设计确认。`
        : "建议先核对 UED 交互稿与状态覆盖，再由你点击通过设计确认；AI 不能代签。";
    case "gate_5":
      return input.relatedDoc
        ? `契约《${input.relatedDoc.docTitle}》已就绪，建议核对接口覆盖与 4A 影响后由你点击通过契约确认。`
        : "建议先核对契约文档与 4A 架构影响，再由你点击通过契约确认；AI 不能代签。";
  }
}

export function suggestKnowledgeNextStep(
  entry: DocsKnowledgeEntry,
  relatedRequirements: readonly string[] = entry.relatedRequirements,
): string {
  const source = entry.source.trim();
  if (!source) {
    return `条目 ${entry.id} 尚未填写来源，建议到调研工作台修订补充来源后再确认写入 02 业务知识。`;
  }
  if (relatedRequirements.length > 0) {
    return `来源「${source}」已记录并关联 ${relatedRequirements.join("、")}，请到调研工作台核对内容后确认或修订 02 业务知识。`;
  }
  return `来源「${source}」已记录，请到调研工作台核对内容后确认或修订 02 业务知识。`;
}

export function suggestOqNextStep(
  entry: DocsKnowledgeEntry,
  relatedRequirements: readonly string[] = entry.relatedRequirements,
): string {
  if (relatedRequirements.length > 0) {
    return `请到调研工作台回答 ${entry.id}，写回后将关闭对 ${relatedRequirements.join("、")} 的阻塞；暂无法回答可先延期留痕。`;
  }
  return `请到调研工作台回答 ${entry.id} 并写回 02 业务知识；暂无法回答可先延期留痕。`;
}

export function buildGateDecision(input: {
  todo: GateQueueItem;
  requirements: readonly WorkbenchRequirement[];
  catalog: DocsCatalog | null;
  waitingSince?: string | null;
  precheckProblems?: readonly string[];
  now?: number;
}): PendingGateDecision {
  const requirement =
    input.requirements.find((row) => row.id.toUpperCase() === input.todo.id.toUpperCase()) ?? null;
  const risks =
    input.todo.gate === "gate_3"
      ? buildG3SoftRisks({ catalog: input.catalog, requirementId: input.todo.id })
      : [];
  const relatedDoc = gateRelatedDoc(input.catalog, input.todo.id, input.todo.gate);
  const precheckProblems = input.precheckProblems ?? [];
  const highRiskReason =
    precheckProblems.length > 0
      ? `预检未通过（${precheckProblems.length} 项硬问题）`
      : risks.length > 0
        ? `存在 ${risks.length} 项软风险`
        : input.todo.gate !== "gate_2"
          ? "需要完整审阅产物"
          : null;
  const waitingSince = input.waitingSince ?? null;
  return {
    key: `gate:${input.todo.id}:${input.todo.gate}`,
    kind: "gate",
    id: input.todo.id,
    title: `${input.todo.id} ${input.todo.title}`.trim(),
    suggestion: suggestGateNextStep({
      gateId: input.todo.gate,
      requirementTitle: requirement?.title ?? input.todo.title,
      risks,
      relatedDoc,
    }),
    jump: relatedDoc?.docId
      ? jumpForStageDoc(relatedDoc, input.todo.id)
      : null,
    waitingSince,
    wait: pendingWaitInfo(waitingSince, input.now ?? Date.now()),
    requirementId: input.todo.id,
    requirementTitle: requirement?.title ?? input.todo.title,
    status: input.todo.status,
    gateId: input.todo.gate,
    gateShortLabel: input.todo.gateShortLabel,
    gateTitle: ANALYSIS_GATE_TITLES[input.todo.gate] ?? input.todo.gateTitle,
    risks,
    relatedDoc,
    highRisk: highRiskReason !== null,
    highRiskReason,
  };
}

function entryCategory(
  catalog: DocsCatalog | null,
  entry: DocsKnowledgeEntry,
): DocsKnowledgeCategory | null {
  return categoryForEntry(catalog, entry.id);
}

export function buildKnowledgeDecision(
  entry: DocsKnowledgeEntry,
  catalog: DocsCatalog | null,
  options: { waitingSince?: string | null; now?: number } = {},
): PendingKnowledgeDecision {
  const category = entryCategory(catalog, entry);
  const related = [...entry.relatedRequirements];
  const doc = findStageDocForEntry(catalog, entry, related, ["PRD", "契约与决策", "UED"]);
  const waitingSince = options.waitingSince ?? null;
  return {
    key: `knowledge:${entry.id}`,
    kind: "knowledge",
    id: entry.id,
    title: entry.title,
    suggestion: suggestKnowledgeNextStep(entry, related),
    jump: doc?.docId ? jumpForStageDoc(doc, entry.id) : null,
    waitingSince,
    wait: pendingWaitInfo(waitingSince, options.now ?? Date.now()),
    entry,
    categoryKey: category?.key ?? null,
    categoryTitle: category?.title ?? "",
    source: entry.source.trim(),
    relatedRequirements: related,
  };
}

export function buildOqDecision(
  entry: DocsKnowledgeEntry,
  catalog: DocsCatalog | null,
  requirements: readonly WorkbenchRequirement[] = [],
  options: { waitingSince?: string | null; now?: number } = {},
): PendingOqDecision {
  const category = entryCategory(catalog, entry);
  const related = [...entry.relatedRequirements];
  const doc = findStageDocForEntry(catalog, entry, related, ["UED", "PRD", "契约与决策"]);
  const matchedRequirement =
    related
      .map((id) =>
        requirements.find((row) => row.id.toUpperCase() === normalizeId(id)) ?? null,
      )
      .find((row): row is WorkbenchRequirement => Boolean(row)) ?? null;
  const waitingSince = options.waitingSince ?? null;
  return {
    key: `oq:${entry.id}`,
    kind: "oq",
    id: entry.id,
    title: entry.title,
    suggestion: suggestOqNextStep(entry, related),
    jump: doc?.docId ? jumpForStageDoc(doc, entry.id) : null,
    waitingSince,
    wait: pendingWaitInfo(waitingSince, options.now ?? Date.now()),
    entry,
    categoryKey: category?.key ?? null,
    categoryTitle: category?.title ?? "",
    source: entry.source.trim(),
    relatedRequirements: related,
    relatedRequirementId: matchedRequirement?.id ?? related[0] ?? null,
    relatedRequirementTitle: matchedRequirement?.title ?? null,
  };
}

function lookupString(
  map: Readonly<Record<string, string | null>> | undefined,
  id: string,
): string | null {
  if (!map) return null;
  const normalized = normalizeId(id);
  for (const [key, value] of Object.entries(map)) {
    if (normalizeId(key) === normalized && value) return value;
  }
  return null;
}

function lookupProblems(
  map: Readonly<Record<string, readonly string[]>> | undefined,
  key: string,
): readonly string[] {
  if (!map) return [];
  if (map[key]) return map[key];
  const normalized = key.toUpperCase();
  for (const [candidate, value] of Object.entries(map)) {
    if (candidate.toUpperCase() === normalized) return value;
  }
  return [];
}

/**
 * Builds the ordered pending decision list: gate sign-offs, pending knowledge,
 * then unresolved OQs. Kept as one flat list so Stage 7 compact mode can
 * re-render or filter the same structure without another data source.
 */
export function buildPendingDecisions(input: {
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  gateTodos: readonly GateQueueItem[];
  pendingKnowledge: readonly DocsKnowledgeEntry[];
  unresolvedOq: readonly DocsKnowledgeEntry[];
  dismissed?: ReadonlySet<string>;
  now?: number;
  gateWaitingSince?: Readonly<Record<string, string | null>>;
  knowledgeWaitingSince?: Readonly<Record<string, string | null>>;
  precheckProblems?: Readonly<Record<string, readonly string[]>>;
}): PendingDecision[] {
  const now = input.now ?? Date.now();
  const decisions: PendingDecision[] = [
    ...input.gateTodos.map((todo) => {
      const key = `gate:${todo.id}:${todo.gate}`;
      return buildGateDecision({
        todo,
        requirements: input.requirements,
        catalog: input.catalog,
        waitingSince: lookupString(input.gateWaitingSince, todo.id),
        precheckProblems: lookupProblems(input.precheckProblems, key),
        now,
      });
    }),
    ...input.pendingKnowledge.map((entry) =>
      buildKnowledgeDecision(entry, input.catalog, {
        waitingSince: lookupString(input.knowledgeWaitingSince, entry.id),
        now,
      }),
    ),
    ...input.unresolvedOq.map((entry) =>
      buildOqDecision(entry, input.catalog, input.requirements, {
        waitingSince: lookupString(input.knowledgeWaitingSince, entry.id),
        now,
      }),
    ),
  ];
  if (!input.dismissed || input.dismissed.size === 0) return decisions;
  return decisions.filter((decision) => !input.dismissed?.has(decision.key));
}

/**
 * Projects only the pending knowledge/OQ cards that belong to one requirement
 * (or its artifacts' source knowledge), for inline placement in the chat flow.
 */
export function buildInlinePendingDecisions(input: {
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  requirementId: string | null;
  sourceKnowledgeIds?: readonly string[];
  dismissed?: ReadonlySet<string>;
}): PendingDecision[] {
  if (!input.catalog) return [];
  const requirementId = input.requirementId?.trim().toUpperCase() ?? "";
  const sourceIds = new Set((input.sourceKnowledgeIds ?? []).map(normalizeId));
  const linkedToRequirement = (entry: DocsKnowledgeEntry): boolean => {
    if (sourceIds.has(normalizeId(entry.id))) return true;
    if (!requirementId) return false;
    return entry.relatedRequirements.some((id) => normalizeId(id) === requirementId);
  };
  const pendingKnowledge = input.catalog.knowledge
    .flatMap((category) => category.entries)
    .filter(
      (entry) =>
        entry.status === "待确认" &&
        !normalizeId(entry.id).startsWith("OQ-") &&
        linkedToRequirement(entry),
    );
  const unresolvedOq = input.catalog.knowledge
    .flatMap((category) => category.entries)
    .filter(
      (entry) =>
        normalizeId(entry.id).startsWith("OQ-") &&
        entry.status !== "已确认" &&
        entry.status !== "已废弃" &&
        linkedToRequirement(entry),
    );
  return buildPendingDecisions({
    catalog: input.catalog,
    requirements: input.requirements,
    gateTodos: [],
    pendingKnowledge,
    unresolvedOq,
    dismissed: input.dismissed,
  });
}

export function inlineEntryDecision(entry: DocsKnowledgeEntry, catalog: DocsCatalog | null): PendingDecision {
  if (normalizeId(entry.id).startsWith("OQ-")) return buildOqDecision(entry, catalog);
  return buildKnowledgeDecision(entry, catalog);
}