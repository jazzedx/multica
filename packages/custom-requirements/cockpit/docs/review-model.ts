import {
  ANALYSIS_GATE_SEQUENCE,
  ANALYSIS_GATE_TITLES,
  withGateTitle,
  type AnalysisGateId,
} from "../../lifecycle";
import {
  buildAnalysisPackage,
  g2PrecheckProblems,
  type AnalysisComment,
  type AnalysisKnowledgeSuggestion,
  type AnalysisPackage,
} from "./analysis-model";
import {
  allKnowledgeEntries,
  categoryDocForWriteback,
  categoryForEntry,
  mergeKnowledgeSource,
  nextEntryIdForCategory,
  splitIdList,
  type AnalysisArtifactKind,
  type DocsCatalog,
  type DocsKnowledgeCategory,
  type DocsKnowledgeChanges,
} from "./model";
import {
  g3Precheck,
  generatePrdDraftForRequirement,
  stageDocHeaderField,
  type PrdDraftBundle,
} from "./prd-model";
import {
  g4Precheck,
  generateUedDraftForRequirement,
  type UedDraftBundle,
} from "./ued-model";

/**
 * MULT-103 pure model for the consolidated analysis review sheet, upstream
 * stale detection / re-review drafts and knowledge/OQ write-back. All state
 * lives in the requirement timeline markers and the existing doc metadata
 * headers / version history — nothing here persists separately.
 */

export type ReviewMode = "review" | "strict";

export type AnalysisGateStatus =
  | "pending_analysis"
  | "prechecking"
  | "pending_confirm"
  | "approved";

export const ANALYSIS_GATE_STATUS_LABELS: Readonly<Record<AnalysisGateStatus, string>> = {
  pending_analysis: "待分析",
  prechecking: "预检中",
  pending_confirm: "待确认",
  approved: "已通过",
};

export interface ReviewDocSnapshot {
  docId: string;
  title: string;
  revision: number | null;
  content: string;
}

export interface ReviewUpstreamRef {
  label: string | null;
  docId: string;
  revision: number;
}

export interface ReviewStaleRef {
  artifactKind: AnalysisArtifactKind;
  artifactDocId: string;
  artifactLabel: string;
  upstreamKind: string;
  upstreamLabel: string;
  upstreamDocId: string;
  recordedDocId: string | null;
  recordedRevision: number | null;
  currentDocId: string | null;
  currentRevision: number | null;
  changedEntryId?: string;
  reason: string;
}

export interface ReviewStageSummary {
  lines: string[];
  pendingKnowledge: string[];
  openQuestions: string[];
}

export interface ReviewStage {
  gate: AnalysisGateId;
  title: string;
  status: AnalysisGateStatus;
  statusLabel: string;
  approved: boolean;
  docs: { kind: AnalysisArtifactKind; label: string; docId: string; title: string; revision: number | null }[];
  summary: ReviewStageSummary;
  problems: string[];
  orderProblems: string[];
  blockedReasons: string[];
  stale: ReviewStaleRef[];
  returnNote: string | null;
  eligible: boolean;
}

export interface ReviewWritebackRecord {
  entryId: string;
  docId: string;
  revision: number | null;
  title: string;
  status: string;
  at: string;
}

export interface AnalysisReview {
  requirementId: string;
  requirementTitle: string;
  pkg: AnalysisPackage;
  approvedGates: string[];
  stages: Record<AnalysisGateId, ReviewStage>;
  order: AnalysisGateId[];
  nextGate: AnalysisGateId | null;
  pendingStages: ReviewStage[];
  stale: ReviewStaleRef[];
  pendingKnowledge: string[];
  openQuestions: string[];
  returns: Record<string, string>;
  writebacks: ReviewWritebackRecord[];
  allApproved: boolean;
}

export interface AnalysisReviewInput {
  requirementId: string;
  requirementTitle: string;
  issueId: string;
  description: string | null | undefined;
  catalog: DocsCatalog | null;
  comments: readonly AnalysisComment[];
  approvedGates: readonly string[];
  docs: Partial<Record<AnalysisArtifactKind, ReviewDocSnapshot>>;
  changes?: DocsKnowledgeChanges | null;
}

const ARTIFACT_LABELS: Readonly<Record<AnalysisArtifactKind, string>> = {
  prd: "PRD",
  ued: "UED",
  contract: "契约与决策",
  architecture: "4A 架构",
};

const GATE_DOC_KINDS: Readonly<Record<AnalysisGateId, readonly AnalysisArtifactKind[]>> = {
  gate_2: [],
  gate_3: ["prd"],
  gate_4: ["prd", "ued"],
  gate_5: ["prd", "ued", "contract", "architecture"],
};

const RETURN_MARKER = /<!--\s*analysis:return\s+([^>]*?)\s*-->/;
const WRITEBACK_MARKER = /<!--\s*analysis:writeback\s+([^>]*?)\s*-->/;
const ATTRIBUTE = /([a-z]+)=([^\s]+)/gi;

function attributesOf(raw: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const match of raw.matchAll(ATTRIBUTE)) {
    values[(match[1] ?? "").toLowerCase()] = match[2] ?? "";
  }
  return values;
}

function orderedComments(comments: readonly AnalysisComment[]): AnalysisComment[] {
  return comments
    .map((comment, index) => ({ comment, index }))
    .sort(
      (left, right) =>
        (left.comment.created_at ?? "").localeCompare(right.comment.created_at ?? "") ||
        left.index - right.index,
    )
    .map((entry) => entry.comment);
}

function unique(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || out.includes(trimmed)) continue;
    out.push(trimmed);
  }
  return out;
}

/** Parses the `- 上游 revision：...` metadata header into `docId@revision` refs. */
export function parseUpstreamRevisionRefs(content: string | null | undefined): ReviewUpstreamRef[] {
  const header = stageDocHeaderField(content, "上游 revision");
  if (!header) return [];
  const refs: ReviewUpstreamRef[] = [];
  for (const rawSegment of header.split(/[；;，,]+/)) {
    const segment = rawSegment.trim();
    if (!segment) continue;
    const match = /^(?:(.+?)\s+)?([A-Za-z0-9_-]+)@(\d+)$/.exec(segment);
    if (!match) continue;
    const revision = Number.parseInt(match[3] ?? "", 10);
    if (!Number.isFinite(revision)) continue;
    refs.push({
      label: (match[1] ?? "").trim() || null,
      docId: (match[2] ?? "").trim(),
      revision,
    });
  }
  return refs;
}

function upstreamKindFromLabel(label: string | null): string | null {
  const text = (label ?? "").trim().toUpperCase();
  if (!text) return null;
  if (text.includes("PRD")) return "prd";
  if (text.includes("UED")) return "ued";
  if (text.includes("契约")) return "contract";
  if (text.includes("4A") || text.includes("架构")) return "architecture";
  if (text.includes("知识")) return "knowledge";
  return null;
}

export function knowledgeDocRevisions(
  catalog: DocsCatalog | null,
): Map<string, number> {
  const revisions = new Map<string, number>();
  for (const category of catalog?.knowledge ?? []) {
    for (const document of category.documents) {
      revisions.set(document.id, document.revision);
    }
  }
  return revisions;
}

function knowledgeDocForEntry(
  catalog: DocsCatalog | null,
  entryId: string,
): { docId: string; revision: number } | null {
  const category = categoryForEntry(catalog, entryId);
  if (!category) return null;
  const document = categoryDocForWriteback(category);
  if (!document) return null;
  return { docId: document.id, revision: document.revision };
}

function staleKey(stale: ReviewStaleRef): string {
  return `${stale.artifactKind}:${stale.upstreamKind}:${stale.upstreamDocId}:${stale.changedEntryId ?? ""}`;
}

/**
 * Compares each analysis artifact's recorded upstream `docId@revision` header
 * with the current upstream document revisions. Knowledge entries referenced
 * by a PRD without an explicit knowledge doc revision fall back to the
 * server-computed entry change set (`revised`).
 */
export function detectStaleArtifacts(input: {
  docs: Partial<Record<AnalysisArtifactKind, ReviewDocSnapshot>>;
  catalog: DocsCatalog | null;
  changes?: DocsKnowledgeChanges | null;
}): ReviewStaleRef[] {
  const stale: ReviewStaleRef[] = [];
  const seen = new Set<string>();
  const knowledgeRevisions = knowledgeDocRevisions(input.catalog);
  const docKindById = new Map<string, AnalysisArtifactKind>();
  for (const kind of Object.keys(input.docs) as AnalysisArtifactKind[]) {
    const snapshot = input.docs[kind];
    if (snapshot) docKindById.set(snapshot.docId, kind);
  }
  const add = (entry: ReviewStaleRef) => {
    const key = staleKey(entry);
    if (seen.has(key)) return;
    seen.add(key);
    stale.push(entry);
  };

  for (const kind of ["prd", "ued", "contract", "architecture"] as AnalysisArtifactKind[]) {
    const snapshot = input.docs[kind];
    if (!snapshot) continue;
    const artifactLabel = ARTIFACT_LABELS[kind];
    const refs = parseUpstreamRevisionRefs(snapshot.content);
    const explicitKnowledgeDocs = new Set<string>();
    for (const ref of refs) {
      let upstreamKind = upstreamKindFromLabel(ref.label);
      if (!upstreamKind) upstreamKind = docKindById.get(ref.docId) ?? null;
      if (!upstreamKind && knowledgeRevisions.has(ref.docId)) upstreamKind = "knowledge";
      if (!upstreamKind) continue;
      if (upstreamKind === "knowledge") {
        explicitKnowledgeDocs.add(ref.docId);
        const current = knowledgeRevisions.get(ref.docId);
        if (current === undefined || current === ref.revision) continue;
        add({
          artifactKind: kind,
          artifactDocId: snapshot.docId,
          artifactLabel,
          upstreamKind,
          upstreamLabel: "知识文档",
          upstreamDocId: ref.docId,
          recordedDocId: ref.docId,
          recordedRevision: ref.revision,
          currentDocId: ref.docId,
          currentRevision: current,
          reason: `上游知识文档 ${ref.docId} revision ${ref.revision}→${current}`,
        });
        continue;
      }
      const currentSnapshot = input.docs[upstreamKind as AnalysisArtifactKind];
      const currentRevision =
        currentSnapshot?.revision ?? knowledgeRevisions.get(ref.docId) ?? null;
      const currentDocId = currentSnapshot?.docId ?? null;
      if (currentSnapshot && currentSnapshot.docId !== ref.docId) {
        add({
          artifactKind: kind,
          artifactDocId: snapshot.docId,
          artifactLabel,
          upstreamKind,
          upstreamLabel: ARTIFACT_LABELS[upstreamKind as AnalysisArtifactKind] ?? upstreamKind,
          upstreamDocId: ref.docId,
          recordedDocId: ref.docId,
          recordedRevision: ref.revision,
          currentDocId: currentSnapshot.docId,
          currentRevision: currentSnapshot.revision,
          reason: `上游文档已从 ${ref.docId} 变更为 ${currentSnapshot.docId}`,
        });
        continue;
      }
      if (currentRevision !== null && currentRevision !== ref.revision) {
        add({
          artifactKind: kind,
          artifactDocId: snapshot.docId,
          artifactLabel,
          upstreamKind,
          upstreamLabel: ARTIFACT_LABELS[upstreamKind as AnalysisArtifactKind] ?? upstreamKind,
          upstreamDocId: ref.docId,
          recordedDocId: ref.docId,
          recordedRevision: ref.revision,
          currentDocId: currentDocId ?? ref.docId,
          currentRevision,
          reason: `上游 ${ARTIFACT_LABELS[upstreamKind as AnalysisArtifactKind] ?? upstreamKind} revision ${ref.revision}→${currentRevision}`,
        });
      }
    }

    if (kind !== "prd" || !input.changes) continue;
    const sourceHeader = stageDocHeaderField(snapshot.content, "来源知识条目");
    if (!sourceHeader) continue;
    for (const entryId of splitIdList(sourceHeader)) {
      const change = input.changes.entries[entryId.toUpperCase()];
      if (!change || change.change !== "revised") continue;
      const target = knowledgeDocForEntry(input.catalog, entryId);
      if (target && explicitKnowledgeDocs.has(target.docId)) continue;
      add({
        artifactKind: kind,
        artifactDocId: snapshot.docId,
        artifactLabel,
        upstreamKind: "knowledge",
        upstreamLabel: `知识条目 ${entryId.toUpperCase()}`,
        upstreamDocId: change.docId || target?.docId || "",
        recordedDocId: change.docId || target?.docId || null,
        recordedRevision: null,
        currentDocId: change.docId || target?.docId || null,
        currentRevision: change.revision ?? target?.revision ?? null,
        changedEntryId: entryId.toUpperCase(),
        reason: `知识条目 ${entryId.toUpperCase()} 已修订（${change.docId || "知识文档"} revision ${change.revision}）`,
      });
    }
  }
  return stale;
}

export function staleReviewMessage(stale: ReviewStaleRef): string {
  return `${stale.artifactLabel} 需复核（依据已变更）：${stale.reason}`;
}

function parseReviewReturns(comments: readonly AnalysisComment[]): Record<string, string> {
  const returns: Record<string, string> = {};
  for (const comment of orderedComments(comments)) {
    const content = comment.content ?? "";
    const gateMatch = /<!--\s*pipeline:gate\s+gate=([^\s]+)\s*-->/.exec(content);
    if (gateMatch?.[1]) {
      delete returns[gateMatch[1]];
    }
    const returnMatch = RETURN_MARKER.exec(content);
    if (!returnMatch) continue;
    const attrs = attributesOf(returnMatch[1] ?? "");
    const gate = attrs.gate;
    if (!gate) continue;
    const body = content
      .replace(/^\/note\s*/i, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" ");
    returns[gate] = body || "退回修改";
  }
  return returns;
}

/** Marker comment recording that a human returned one stage for changes. */
export function analysisReturnComment(input: {
  requirementId: string;
  gateId: AnalysisGateId;
  note: string;
}): string {
  const note = input.note.trim() || "请按评审意见修改后重新提交确认。";
  return [
    "/note",
    `<!-- analysis:return requirement=${input.requirementId.trim()} gate=${input.gateId} -->`,
    "",
    `${ANALYSIS_GATE_TITLES[input.gateId]} 退回修改：${note}`,
  ].join("\n");
}

export function parseWritebackRecords(
  comments: readonly AnalysisComment[],
): ReviewWritebackRecord[] {
  const records: ReviewWritebackRecord[] = [];
  for (const comment of orderedComments(comments)) {
    const content = comment.content ?? "";
    const match = WRITEBACK_MARKER.exec(content);
    if (!match) continue;
    const attrs = attributesOf(match[1] ?? "");
    const entryId = attrs.entry;
    if (!entryId) continue;
    const revision = Number.parseInt(attrs.revision ?? "", 10);
    const decode = (value: string | undefined): string => {
      if (!value) return "";
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    };
    records.push({
      entryId: entryId.toUpperCase(),
      docId: attrs.doc ?? "",
      revision: Number.isFinite(revision) ? revision : null,
      title: decode(attrs.title),
      status: decode(attrs.status),
      at: comment.created_at ?? "",
    });
  }
  return records;
}

export function writebackRecordComment(input: {
  requirementId: string;
  entryId: string;
  docId: string;
  revision: number | null;
  title: string;
  status: string;
  source: string;
}): string {
  const attrs = [
    `requirement=${input.requirementId.trim()}`,
    `entry=${input.entryId.trim().toUpperCase()}`,
    `doc=${input.docId.trim()}`,
    `revision=${input.revision ?? 0}`,
    `title=${encodeURIComponent(input.title.trim())}`,
    `status=${encodeURIComponent(input.status.trim())}`,
  ].join(" ");
  return [
    "/note",
    `<!-- analysis:writeback ${attrs} -->`,
    "",
    `知识回写：${input.entryId.trim().toUpperCase()} ${input.title.trim()}（${input.docId.trim()} revision ${input.revision ?? "?"}，状态：${input.status.trim()}）`,
    `来源：${input.source.trim()}`,
  ].join("\n");
}

function dedupe(values: readonly string[]): string[] {
  return unique(values);
}

/** Builds the consolidated G2–G5 review sheet from current evidence. */
export function buildAnalysisReview(input: AnalysisReviewInput): AnalysisReview {
  const pkg = buildAnalysisPackage({
    requirementId: input.requirementId,
    requirementTitle: input.requirementTitle,
    issueId: input.issueId,
    description: input.description,
    catalog: input.catalog,
    comments: input.comments,
  });
  const stale = detectStaleArtifacts({
    docs: input.docs,
    catalog: input.catalog,
    changes: input.changes,
  });
  const returns = parseReviewReturns(input.comments);
  const writebacks = parseWritebackRecords(input.comments);

  const prd = input.docs.prd;
  const ued = input.docs.ued;
  const contract = input.docs.contract;

  const prdPrecheck =
    prd && prd.content ? g3Precheck({ content: prd.content, catalog: input.catalog, pkg }) : null;
  const g4 =
    prd && ued && prd.content && ued.content
      ? g4Precheck({
          uedContent: ued.content,
          prdContent: prd.content,
          prdDocId: prd.docId,
          prdRevision: prd.revision,
        })
      : null;
  const pendingKnowledge = pkg.knowledge
    .filter((ref) => ref.found && ref.status !== "已确认" && ref.status !== "已废弃")
    .map((ref) => ref.id);
  const openQuestions = pkg.openQuestions.map((ref) => ref.id);

  const staleForGate = (gate: AnalysisGateId): ReviewStaleRef[] => {
    if (gate === "gate_2") return [];
    if (gate === "gate_3") return stale.filter((entry) => entry.artifactKind === "prd");
    if (gate === "gate_4") {
      return stale.filter((entry) => entry.artifactKind === "ued" || entry.artifactKind === "prd");
    }
    return [...stale];
  };

  const stageProblems = (gate: AnalysisGateId): string[] => {
    const problems: string[] = [];
    if (gate === "gate_2") {
      problems.push(...g2PrecheckProblems(pkg));
    } else if (gate === "gate_3") {
      if (!prd) problems.push("PRD 确认预检：需要先登记 PRD 阶段文档");
      else if (prdPrecheck) problems.push(...prdPrecheck.problems);
    } else if (gate === "gate_4") {
      if (!prd) problems.push("设计确认预检：需要已登记的 PRD 阶段文档");
      if (!ued) problems.push("设计确认预检：需要先登记 UED 阶段文档");
      if (prd && ued && g4) problems.push(...g4.problems);
    } else {
      if (!prd) problems.push("契约确认预检：需要已登记的 PRD 阶段文档");
      if (!ued) problems.push("契约确认预检：需要已登记的 UED 阶段文档");
      if (!contract) problems.push("契约确认预检：需要已登记的契约/决策文档");
    }
    const staleMessages = staleForGate(gate).map(staleReviewMessage);
    return dedupe([...problems, ...staleMessages]);
  };

  const stageDocs = (gate: AnalysisGateId) => {
    const docs: ReviewStage["docs"] = [];
    const kinds = GATE_DOC_KINDS[gate];
    for (const kind of kinds) {
      const snapshot = input.docs[kind];
      if (!snapshot) continue;
      docs.push({
        kind,
        label: ARTIFACT_LABELS[kind],
        docId: snapshot.docId,
        title: snapshot.title,
        revision: snapshot.revision,
      });
    }
    return docs;
  };

  const summaryFor = (gate: AnalysisGateId): ReviewStageSummary => {
    const lines: string[] = [];
    if (gate === "gate_2") {
      lines.push(`范围 ${pkg.scope.scope.length} 条；排除项 ${pkg.scope.exclusions.length} 条`);
      if (pkg.gaps.length > 0) lines.push(`分析包缺口 ${pkg.gaps.length} 项`);
    } else if (gate === "gate_3") {
      if (!prdPrecheck) {
        lines.push("PRD 尚未生成或加载");
      } else {
        lines.push(
          `REQ ${prdPrecheck.reqCount} 条；AC 覆盖 ${prdPrecheck.acceptanceCovered}/${prdPrecheck.reqCount}；已确认规则覆盖 ${prdPrecheck.ruleCovered}/${prdPrecheck.ruleTotal}（${prdPrecheck.rulePercent}%）`,
        );
        if (prdPrecheck.uncoveredRules.length > 0) {
          lines.push(
            `未覆盖规则：${prdPrecheck.uncoveredRules.map((rule) => rule.id).join("、")}`,
          );
        }
        if (prdPrecheck.unknownRefs.length > 0) {
          lines.push(`未知引用 ${prdPrecheck.unknownRefs.length} 项`);
        }
      }
    } else if (gate === "gate_4") {
      if (!g4) {
        lines.push("UED 或 PRD 尚未生成或加载");
      } else {
        lines.push(
          `覆盖 REQ ${g4.coveredReqCount}/${g4.prdReqCount}；状态覆盖 ${g4.stateSummary.covered + g4.stateSummary.na}/${g4.stateSummary.total}；待补充 ${g4.stateSummary.pending}；不适用 ${g4.stateSummary.na}`,
        );
        if (g4.missingReqIds.length > 0) {
          lines.push(`缺少 REQ 区块：${g4.missingReqIds.join("、")}`);
        }
        if (g4.upstream.recordedRevision !== null && g4.upstream.currentRevision !== null) {
          lines.push(
            `UED 依据 PRD revision ${g4.upstream.recordedRevision}；当前 PRD revision ${g4.upstream.currentRevision}`,
          );
        }
      }
    } else {
      const contractReqs = contract
        ? new Set((contract.content.match(/\bREQ-\d+\b/g) ?? []).map((id) => id.toUpperCase()))
            .size
        : 0;
      lines.push(
        `PRD ${prd ? `revision ${prd.revision ?? "?"}` : "缺失"}；UED ${
          ued ? `revision ${ued.revision ?? "?"}` : "缺失"
        }；契约 ${contract ? `revision ${contract.revision ?? "?"}` : "缺失"}${contract ? `（覆盖 REQ ${contractReqs} 条）` : ""}`,
      );
    }
    return { lines, pendingKnowledge, openQuestions };
  };

  const approved = new Set(input.approvedGates);
  const stages = {} as Record<AnalysisGateId, ReviewStage>;
  let previousApproved = true;
  for (const gate of ANALYSIS_GATE_SEQUENCE) {
    const gateApproved = approved.has(gate);
    const problems = stageProblems(gate);
    const orderProblems: string[] = [];
    if (!gateApproved && !previousApproved) {
      const earlierIndex = ANALYSIS_GATE_SEQUENCE.indexOf(gate) - 1;
      const earlier = ANALYSIS_GATE_SEQUENCE[earlierIndex];
      if (earlier) {
        orderProblems.push(withGateTitle("必须先通过", ANALYSIS_GATE_TITLES[earlier]));
      }
    }
    const kinds = GATE_DOC_KINDS[gate];
    const requiredMissing =
      gate !== "gate_2" &&
      kinds.some((kind) => (kind === "architecture" ? false : !input.docs[kind]));
    let status: AnalysisGateStatus;
    if (gateApproved) status = "approved";
    else if (!previousApproved || requiredMissing) status = "pending_analysis";
    else if (problems.length > 0) status = "prechecking";
    else status = "pending_confirm";
    const blockedReasons = dedupe([...orderProblems, ...problems]);
    stages[gate] = {
      gate,
      title: ANALYSIS_GATE_TITLES[gate],
      status,
      statusLabel: ANALYSIS_GATE_STATUS_LABELS[status],
      approved: gateApproved,
      docs: stageDocs(gate),
      summary: summaryFor(gate),
      problems,
      orderProblems,
      blockedReasons,
      stale: staleForGate(gate),
      returnNote: returns[gate] ?? null,
      eligible: !gateApproved && previousApproved && problems.length === 0,
    };
    previousApproved = gateApproved;
  }

  const nextGate = ANALYSIS_GATE_SEQUENCE.find((gate) => !approved.has(gate)) ?? null;
  const pendingStages = ANALYSIS_GATE_SEQUENCE.filter((gate) => !approved.has(gate)).map(
    (gate) => stages[gate],
  );

  return {
    requirementId: input.requirementId,
    requirementTitle: input.requirementTitle,
    pkg,
    approvedGates: [...input.approvedGates],
    stages,
    order: [...ANALYSIS_GATE_SEQUENCE],
    nextGate,
    pendingStages,
    stale,
    pendingKnowledge,
    openQuestions,
    returns,
    writebacks,
    allApproved: nextGate === null,
  };
}

export interface OverallApprovalStep {
  gate: AnalysisGateId;
  action: "approve" | "blocked";
  problems: string[];
}

export interface OverallApprovalPlan {
  steps: OverallApprovalStep[];
  approveGateIds: AnalysisGateId[];
  blockedGate: AnalysisGateId | null;
  ready: boolean;
}

/**
 * Walks G2→G5 in order from the first unapproved stage. A stage whose
 * precheck/source review is unmet blocks the plan and every later gate.
 */
export function planOverallApproval(review: AnalysisReview): OverallApprovalPlan {
  const steps: OverallApprovalStep[] = [];
  const approveGateIds: AnalysisGateId[] = [];
  let blockedGate: AnalysisGateId | null = null;
  for (const gate of ANALYSIS_GATE_SEQUENCE) {
    const stage = review.stages[gate];
    if (stage.approved) continue;
    if (stage.problems.length > 0) {
      steps.push({ gate, action: "blocked", problems: [...stage.problems] });
      blockedGate = gate;
      break;
    }
    steps.push({ gate, action: "approve", problems: [] });
    approveGateIds.push(gate);
  }
  return {
    steps,
    approveGateIds,
    blockedGate,
    ready: blockedGate === null && approveGateIds.length > 0,
  };
}

/* -------------------------------------------------------------------------- */
/* Upstream re-review drafts                                                  */
/* -------------------------------------------------------------------------- */

export interface StageDocDiffSummary {
  added: string[];
  removed: string[];
  changed: string[];
  summary: string;
}

export function diffStageDocContents(
  before: string | null | undefined,
  after: string | null | undefined,
): StageDocDiffSummary {
  const oldLines = (before ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd());
  const newLines = (after ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd());
  const oldCounts = new Map<string, number>();
  for (const line of oldLines) oldCounts.set(line, (oldCounts.get(line) ?? 0) + 1);
  const newCounts = new Map<string, number>();
  for (const line of newLines) newCounts.set(line, (newCounts.get(line) ?? 0) + 1);
  const added: string[] = [];
  const removed: string[] = [];
  for (const line of newLines) {
    if (!line.trim()) continue;
    const remaining = oldCounts.get(line) ?? 0;
    if (remaining > 0) oldCounts.set(line, remaining - 1);
    else if (!added.includes(line)) added.push(line);
  }
  for (const line of oldLines) {
    if (!line.trim()) continue;
    const remaining = newCounts.get(line) ?? 0;
    if (remaining > 0) newCounts.set(line, remaining - 1);
    else if (!removed.includes(line)) removed.push(line);
  }
  const summary =
    added.length === 0 && removed.length === 0
      ? "无内容差异"
      : `${added.length} 行新增、${removed.length} 行删除`;
  return { added, removed, changed: [], summary };
}

function replaceUpstreamRevisionHeader(content: string, value: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const pattern = /^\s*-\s*上游 revision\s*[：:]/;
  const index = lines.findIndex((line) => pattern.test(line));
  if (value.trim()) {
    const nextLine = `- 上游 revision：${value.trim()}`;
    if (index >= 0) {
      lines[index] = nextLine;
      return lines.join("\n");
    }
    const headerEnd = lines.findIndex((line) => line.trim() === "## 正文");
    if (headerEnd >= 0) lines.splice(headerEnd, 0, nextLine);
    else lines.unshift(nextLine);
    return lines.join("\n");
  }
  if (index >= 0) {
    lines.splice(index, 1);
    return lines.join("\n");
  }
  return normalized;
}

export function currentUpstreamRevisionHeader(input: {
  kind: AnalysisArtifactKind;
  requirementId: string;
  catalog: DocsCatalog | null;
  target: ReviewDocSnapshot;
  docs: Partial<Record<AnalysisArtifactKind, ReviewDocSnapshot>>;
}): string {
  if (input.kind === "ued") {
    const prd = input.docs.prd;
    return prd ? `PRD ${prd.docId}@${prd.revision ?? 0}` : "";
  }
  if (input.kind === "contract") {
    const refs: string[] = [];
    if (input.docs.prd) refs.push(`PRD ${input.docs.prd.docId}@${input.docs.prd.revision ?? 0}`);
    if (input.docs.ued) refs.push(`UED ${input.docs.ued.docId}@${input.docs.ued.revision ?? 0}`);
    return refs.join("；");
  }
  if (input.kind === "architecture") {
    const refs: string[] = [];
    if (input.docs.prd) refs.push(`PRD ${input.docs.prd.docId}@${input.docs.prd.revision ?? 0}`);
    if (input.docs.ued) refs.push(`UED ${input.docs.ued.docId}@${input.docs.ued.revision ?? 0}`);
    refs.push(`需求 ${input.requirementId}`);
    return refs.join("；");
  }
  // PRD: record the current knowledge document revisions it was based on.
  const sourceHeader = stageDocHeaderField(input.target.content, "来源知识条目");
  const ids = sourceHeader ? splitIdList(sourceHeader) : [];
  const byDoc = new Map<string, number>();
  for (const id of ids) {
    const doc = knowledgeDocForEntry(input.catalog, id);
    if (doc) byDoc.set(doc.docId, doc.revision);
  }
  return [...byDoc.entries()].map(([docId, revision]) => `知识 ${docId}@${revision}`).join("；");
}

export interface StaleRevisionDraft {
  artifactKind: AnalysisArtifactKind;
  docId: string;
  title: string;
  baseRevision: number | null;
  content: string;
  diff: StageDocDiffSummary;
  method: "regenerated" | "header-sync";
  staleCount: number;
}

/**
 * Produces a reviewable revision draft for a stale artifact from the latest
 * upstream evidence. PRD/UED regenerate their body deterministically; contract
 * and architecture keep human-authored content and refresh the recorded
 * upstream revision header so a person confirms before the doc changes.
 */
export function buildStaleRevisionDraft(input: {
  artifactKind: AnalysisArtifactKind;
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog: DocsCatalog | null;
  pkg: AnalysisPackage;
  docs: Partial<Record<AnalysisArtifactKind, ReviewDocSnapshot>>;
  /** AI-authored replacements; omitted or unavailable falls back to templates. */
  aiPrd?: PrdDraftBundle;
  aiUed?: UedDraftBundle;
}): StaleRevisionDraft | null {
  const target = input.docs[input.artifactKind];
  if (!target) return null;
  const upstreamHeader = currentUpstreamRevisionHeader({
    kind: input.artifactKind,
    requirementId: input.requirementId,
    catalog: input.catalog,
    target,
    docs: input.docs,
  });
  let content = target.content;
  let method: StaleRevisionDraft["method"] = "header-sync";
  if (input.artifactKind === "prd") {
    const bundle =
      input.aiPrd ??
      generatePrdDraftForRequirement({
        requirementId: input.requirementId,
        requirementTitle: input.requirementTitle,
        projectName: input.projectName,
        catalog: input.catalog,
        pkg: input.pkg,
      });
    content = bundle.content;
    if (upstreamHeader) {
      content = replaceUpstreamRevisionHeader(
        content,
        [stageDocHeaderField(content, "上游 revision"), upstreamHeader].filter(Boolean).join("；"),
      );
    }
    method = "regenerated";
  } else if (input.artifactKind === "ued") {
    const prd = input.docs.prd;
    if (prd) {
      const bundle =
        input.aiUed ??
        generateUedDraftForRequirement({
          requirementId: input.requirementId,
          requirementTitle: input.requirementTitle,
          projectName: input.projectName,
          catalog: input.catalog ?? null,
          prd: {
            docId: prd.docId,
            title: prd.title || "PRD",
            revision: prd.revision ?? 0,
            content: prd.content,
          },
        });
      content = bundle.content;
      method = "regenerated";
    }
  } else {
    content = replaceUpstreamRevisionHeader(target.content, upstreamHeader);
  }
  return {
    artifactKind: input.artifactKind,
    docId: target.docId,
    title: target.title,
    baseRevision: target.revision,
    content,
    diff: diffStageDocContents(target.content, content),
    method,
    staleCount: 1,
  };
}

/* -------------------------------------------------------------------------- */
/* Knowledge / OQ write-back suggestions                                      */
/* -------------------------------------------------------------------------- */

export type WritebackSuggestionKind = "new" | "update" | "oq";

export interface WritebackItemState {
  key: string;
  entryId: string;
  categoryKey: string;
  docId: string;
  docTitle: string;
  title: string;
  content: string;
  kind: WritebackSuggestionKind;
  source: string;
  suggestionSource: string;
  relatedRequirements: string[];
  existingStatus: string | null;
  conflict: boolean;
  conflictReason: string | null;
  targetConfirmed: boolean;
}

export function analysisSourceRefsWithRevision(
  requirementId: string,
  prd: ReviewDocSnapshot | null | undefined,
): string[] {
  const refs = [`需求：${requirementId.trim()}`];
  if (prd) {
    const revision = prd.revision === null ? "" : ` revision ${prd.revision}`;
    refs.push(`PRD：[${(prd.title || "PRD").trim()}](mention://doc/${prd.docId})${revision}`);
  }
  return refs;
}

function resolveSuggestionKind(suggestion: AnalysisKnowledgeSuggestion): WritebackSuggestionKind {
  const kind = suggestion.kind.trim().toLowerCase();
  if (kind === "update" || kind === "new" || kind === "oq") return kind;
  if (suggestion.id.toUpperCase().startsWith("OQ-")) return "oq";
  return "new";
}

function resolveSuggestionCategory(
  catalog: DocsCatalog | null,
  suggestion: AnalysisKnowledgeSuggestion,
): DocsKnowledgeCategory | null {
  const categories = catalog?.knowledge ?? [];
  if (suggestion.categoryKey) {
    const match = categories.find(
      (category) =>
        category.key === suggestion.categoryKey ||
        category.prefix.toUpperCase() === suggestion.categoryKey.toUpperCase(),
    );
    if (match) return match;
  }
  if (suggestion.id) {
    const byEntry = categoryForEntry(catalog, suggestion.id);
    if (byEntry) return byEntry;
  }
  return null;
}

/**
 * Turns AI knowledge/OQ proposals into reviewable write-back items: resolves
 * target category/doc, assigns a new entry ID when needed, preserves existing
 * source links, appends requirement/PRD revision evidence and flags conflicts
 * with already-confirmed knowledge.
 */
export function buildWritebackItems(input: {
  suggestions: readonly AnalysisKnowledgeSuggestion[];
  catalog: DocsCatalog | null;
  requirementId: string;
  prd?: ReviewDocSnapshot | null;
}): WritebackItemState[] {
  const items: WritebackItemState[] = [];
  const existingEntries = new Map(
    allKnowledgeEntries(input.catalog).map((entry) => [entry.id.trim().toUpperCase(), entry]),
  );
  const allocated = new Map<string, number>();
  const refs = analysisSourceRefsWithRevision(input.requirementId, input.prd);
  const counter = (category: DocsKnowledgeCategory): string => {
    const current = (allocated.get(category.key) ?? 0) + 1;
    allocated.set(category.key, current);
    if (current === 1) return nextEntryIdForCategory(input.catalog, category);
    const base = nextEntryIdForCategory(input.catalog, category);
    const match = /^([A-Z]+-)(\d+)$/.exec(base);
    if (!match) return `${base}-${current}`;
    const nextNumber = Number.parseInt(match[2] ?? "0", 10) + current - 1;
    return `${match[1]}${String(nextNumber).padStart(3, "0")}`;
  };
  input.suggestions.forEach((suggestion, index) => {
    const title = suggestion.title.trim();
    const content = suggestion.content.trim();
    if (!title && !content) return;
    const category = resolveSuggestionCategory(input.catalog, suggestion);
    if (!category) return;
    const doc = categoryDocForWriteback(category);
    if (!doc) return;
    const kind = resolveSuggestionKind(suggestion);
    const rawId = suggestion.id.trim().toUpperCase();
    const validId = /^[A-Z]{2,}-\d{3,}$/.test(rawId);
    const existing = rawId ? existingEntries.get(rawId) : undefined;
    const entryId = existing ? existing.id : validId ? rawId : counter(category);
    const sourceBase = existing?.source ?? "";
    const relatedBase = existing?.relatedRequirements ?? [];
    const mergedSource = mergeKnowledgeSource(
      sourceBase,
      [suggestion.source, ...refs].map((value) => value.trim()).filter(Boolean),
    );
    const relatedRequirements = unique([...relatedBase, ...suggestion.relatedRequirements, input.requirementId]);
    const targetConfirmed = existing?.status === "已确认";
    const differs =
      Boolean(existing) &&
      (existing!.title.trim() !== title || existing!.content.trim() !== content);
    const conflict = Boolean(suggestion.conflict) || (targetConfirmed && differs);
    const conflictReason = conflict
      ? targetConfirmed && differs
        ? `与已确认知识条目 ${entryId} 不一致，覆盖前需人工显式确认`
        : suggestion.conflict
          ? `AI 标注与已确认知识冲突：${suggestion.conflictReason || "与已确认知识矛盾"}`
          : "与已确认知识冲突，需人工显式确认"
      : null;
    items.push({
      key: `${entryId}-${index}`,
      entryId,
      categoryKey: category.key,
      docId: doc.id,
      docTitle: doc.title,
      title: title || existing?.title || entryId,
      content: content || existing?.content || "",
      kind: existing ? "update" : kind,
      source: mergedSource,
      suggestionSource: suggestion.source.trim(),
      relatedRequirements,
      existingStatus: existing?.status ?? null,
      conflict,
      conflictReason,
      targetConfirmed,
    });
  });
  return items;
}

export function knowledgeSuggestionStatusLabel(item: WritebackItemState): string {
  return item.existingStatus ?? "新增";
}

export function pendingSuggestionFromReply(
  suggestions: readonly AnalysisKnowledgeSuggestion[],
  catalog: DocsCatalog | null,
): number {
  return buildWritebackItems({
    suggestions,
    catalog,
    requirementId: "",
  }).length;
}

