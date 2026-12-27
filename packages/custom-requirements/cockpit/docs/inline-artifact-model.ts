import { parseSpecItems } from "../../collab/analysis-brief";
import {
  ANALYSIS_GATE_SEQUENCE,
  nextAnalysisGate,
  type AnalysisGateId,
} from "../../lifecycle";
import { readRootMarkers, type RootCommentLike } from "../../dispatch/markers";
import { parseGWTEntries } from "./gwt-model";
import {
  allKnowledgeEntries,
  isOpenQuestion,
  knowledgeLinkedToRequirement,
  stageDocMatchesRequirement,
  uedSlotsFromContent,
  type DocsCatalog,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
} from "./model";
import { stageDocHeaderField } from "./prd-model";
import type { DocsIntent } from "./shell-model";

/**
 * MULT-184 pure model for the v2「对话即工作台」inline artifact cards and
 * inline gate signing. Every projection is derived from real catalog, doc
 * content, version history and issue timeline data; nothing invents content,
 * versions, sources or gate state.
 */

export type InlineArtifactKind = "prd" | "ued" | "contract" | "stage-doc" | "knowledge";
export type InlineArtifactStatus = "草稿" | "待确认" | "已定稿";

const KIND_LABELS: Readonly<Record<InlineArtifactKind, string>> = {
  prd: "PRD",
  ued: "UED",
  contract: "接口契约",
  "stage-doc": "阶段文档",
  knowledge: "业务知识",
};

export function inlineArtifactKindLabel(kind: InlineArtifactKind): string {
  return KIND_LABELS[kind];
}

export function artifactKindForCategory(category: string, title = ""): InlineArtifactKind {
  const value = `${category} ${title}`.toUpperCase();
  if (/PRD/.test(value)) return "prd";
  if (/UED/.test(value)) return "ued";
  if (/(契约|接口|API|ADR|数据模型)/.test(value)) return "contract";
  return "stage-doc";
}

export interface InlineArtifactRef {
  key: string;
  kind: InlineArtifactKind;
  kindLabel: string;
  docId: string | null;
  title: string;
  category: string;
  relatedRequirements: readonly string[];
  sourceKnowledgeIds: readonly string[];
  revision: number | null;
  versionNote: string;
  entryId?: string;
  entry?: DocsKnowledgeEntry;
  stageDoc?: DocsStageDoc;
}

function stageDocRef(doc: DocsStageDoc): InlineArtifactRef {
  const kind = artifactKindForCategory(doc.category, doc.docTitle);
  return {
    key: `doc:${doc.docId ?? doc.docTitle}`,
    kind,
    kindLabel: KIND_LABELS[kind],
    docId: doc.docId,
    title: doc.docTitle,
    category: doc.category,
    relatedRequirements: doc.relatedRequirements,
    sourceKnowledgeIds: doc.sourceKnowledgeIds,
    revision: doc.revision,
    versionNote: doc.versionNote,
    stageDoc: doc,
  };
}

function knowledgeRef(entry: DocsKnowledgeEntry, category = ""): InlineArtifactRef {
  return {
    key: `entry:${entry.id}`,
    kind: "knowledge",
    kindLabel: KIND_LABELS.knowledge,
    docId: null,
    title: `${entry.id} ${entry.title}`.trim(),
    category,
    relatedRequirements: entry.relatedRequirements,
    sourceKnowledgeIds: entry.sourceMaterialIds,
    revision: null,
    versionNote: entry.status,
    entryId: entry.id,
    entry,
  };
}

export function inlineArtifactRefForStageDoc(doc: DocsStageDoc): InlineArtifactRef {
  return stageDocRef(doc);
}

export function inlineArtifactRefForKnowledge(
  entry: DocsKnowledgeEntry,
  category = "",
): InlineArtifactRef {
  return knowledgeRef(entry, category);
}

function messageMentions(text: string, needle: string): boolean {
  const value = needle.trim().toLowerCase();
  return value.length > 0 && text.includes(value);
}

function scoreDocMatch(doc: DocsStageDoc, lowerMessage: string): number {
  const kind = artifactKindForCategory(doc.category, doc.docTitle);
  let score = 0;
  if (doc.docTitle.toLowerCase().split(/\s+/).some((token) => messageMentions(lowerMessage, token))) {
    score += 2;
  }
  if (doc.docId && messageMentions(lowerMessage, doc.docId)) score += 3;
  if (kind === "prd" && lowerMessage.includes("prd")) score += 2;
  if (kind === "ued" && lowerMessage.includes("ued")) score += 2;
  if (kind === "contract" && /(契约|接口)/.test(lowerMessage)) score += 2;
  if (kind === "stage-doc" && /(阶段文档|文档|说明)/.test(lowerMessage)) score += 1;
  if (doc.relatedRequirements.some((id) => messageMentions(lowerMessage, id))) score += 2;
  return score;
}

function sortKnowledge(entries: readonly DocsKnowledgeEntry[]): DocsKnowledgeEntry[] {
  const order = (entry: DocsKnowledgeEntry) => {
    if (entry.status === "已确认") return 2;
    if (entry.status === "已废弃") return 3;
    return isOpenQuestion(entry) ? 1 : 0;
  };
  return [...entries].sort(
    (left, right) => order(left) - order(right) || left.id.localeCompare(right.id),
  );
}

export interface SelectInlineArtifactsInput {
  catalog: DocsCatalog | null;
  requirementId: string | null;
  message: string;
  intent: DocsIntent;
  /** Maximum number of cards in one assistant reply. */
  limit?: number;
}

/**
 * Picks the real artifacts to embed in one assistant reply: the selected or
 * mentioned requirement's stage docs + linked knowledge, or keyword-matched
 * catalog artifacts when no requirement context exists.
 */
export function selectInlineArtifacts(input: SelectInlineArtifactsInput): InlineArtifactRef[] {
  if (!input.catalog) return [];
  const limit = input.limit ?? 6;
  const lowerMessage = input.message.toLowerCase();
  const requirementId = input.requirementId?.trim().toUpperCase() ?? "";
  const docs = input.catalog.stageDocs.filter(
    (doc): doc is DocsStageDoc & { docId: string } => Boolean(doc.docId),
  );

  let matchedDocs: DocsStageDoc[] = [];
  let matchedEntries: DocsKnowledgeEntry[] = [];

  if (requirementId) {
    matchedDocs = docs.filter((doc) => stageDocMatchesRequirement(doc, requirementId));
    matchedEntries = sortKnowledge(
      knowledgeLinkedToRequirement(input.catalog, requirementId),
    );
  } else if (input.intent === "workshop") {
    const nonAnalysis = docs.filter(
      (doc) => artifactKindForCategory(doc.category, doc.docTitle) === "stage-doc",
    );
    const scored = docs
      .map((doc) => ({ doc, score: scoreDocMatch(doc, lowerMessage) }))
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score)
      .map((entry) => entry.doc);
    matchedDocs = scored.length > 0 ? scored : nonAnalysis.slice(0, 3);
  } else {
    const scored = docs
      .map((doc) => ({ doc, score: scoreDocMatch(doc, lowerMessage) }))
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score)
      .map((entry) => entry.doc);
    matchedDocs = scored.length > 0 ? scored : docs.slice(0, 3);
    const allEntries = allKnowledgeEntries(input.catalog);
    const mentioned = allEntries.filter(
      (entry) =>
        messageMentions(lowerMessage, entry.id) ||
        messageMentions(lowerMessage, entry.title),
    );
    matchedEntries =
      mentioned.length > 0
        ? sortKnowledge(mentioned)
        : /(知识|规则|oq|问题)/i.test(lowerMessage)
          ? sortKnowledge(allEntries.filter((entry) => entry.status !== "已废弃")).slice(0, 3)
          : [];
  }

  const kindOrder: readonly InlineArtifactKind[] = [
    "prd",
    "ued",
    "contract",
    "stage-doc",
    "knowledge",
  ];
  const refs: InlineArtifactRef[] = [
    ...matchedDocs.map(stageDocRef),
    ...matchedEntries.map((entry) =>
      knowledgeRef(
        entry,
        input.catalog?.knowledge.find((category) =>
          category.entries.some((candidate) => candidate.id === entry.id),
        )?.title ?? "",
      ),
    ),
  ];

  const seen = new Set<string>();
  const unique = refs.filter((ref) => {
    if (seen.has(ref.key)) return false;
    seen.add(ref.key);
    return true;
  });
  return unique
    .map((ref, index) => ({ ref, index }))
    .sort(
      (left, right) =>
        kindOrder.indexOf(left.ref.kind) - kindOrder.indexOf(right.ref.kind) ||
        left.index - right.index,
    )
    .slice(0, limit)
    .map(({ ref }) => ref);
}

export function gateForArtifactKind(kind: InlineArtifactKind): AnalysisGateId | null {
  switch (kind) {
    case "prd":
      return "gate_3";
    case "ued":
      return "gate_4";
    case "contract":
      return "gate_5";
    default:
      return null;
  }
}

export function deriveArtifactStatus(
  ref: Pick<InlineArtifactRef, "kind" | "versionNote" | "entry">,
  approvedGates: readonly string[],
): InlineArtifactStatus {
  if (ref.kind === "knowledge") {
    const status = ref.entry?.status?.trim() ?? "";
    if (status === "已确认") return "已定稿";
    if (status === "待确认") return "待确认";
    return "草稿";
  }
  const note = ref.versionNote.trim();
  if (/已定稿|定稿|已确认|已归档/.test(note)) return "已定稿";
  if (/待确认|待评审|待签认|待定稿/.test(note)) return "待确认";
  const gate = gateForArtifactKind(ref.kind);
  if (gate && approvedGates.includes(gate)) return "已定稿";
  return "草稿";
}

export interface InlineDocumentRule {
  id: string;
  title: string;
  priority: string | null;
  rules: string[];
  acceptance: string[];
}

export interface InlineDocumentGwt {
  id: string;
  reqId: string;
  given: string;
  when: string;
  then: string;
}

export interface InlineDocumentView {
  summary: string;
  rules: InlineDocumentRule[];
  gwt: InlineDocumentGwt[];
  wireframe: { heading: string; items: string[] }[];
  contractSnippet: string[];
}

function bodyAfterHeader(content: string): string {
  const text = content.replace(/\r\n?/g, "\n");
  const marker = "\n## 正文";
  const index = text.indexOf(marker);
  const body = index >= 0 ? text.slice(index + marker.length) : text;
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("<!--"))
    .join("\n");
}

function excerpt(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

export function composeKnowledgeFullText(entry: DocsKnowledgeEntry): string {
  const lines: string[] = [];
  const push = (label: string, value: string) => {
    const clean = value.trim();
    if (clean) lines.push(`- ${label}：${clean}`);
  };
  push("编号", entry.id);
  push("标题", entry.title);
  push("内容", entry.content);
  push("条件", entry.condition);
  push("动作", entry.action);
  push("例外", entry.exception);
  push("流程", entry.flowSteps);
  push("流程例外", entry.flowException);
  push("约束类别", entry.constraintCategory);
  push("约束影响", entry.constraintImpact);
  push("来源", entry.source);
  push("关联需求", entry.relatedRequirements.join("、"));
  push("状态", entry.status);
  return lines.join("\n");
}

function contractSnippetFromBody(body: string): string[] {
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const apiLines = lines
    .filter(
      (line) =>
        /\b(?:GET|POST|PUT|PATCH|DELETE)\s+\S+/i.test(line) ||
        /`?\/api\/[^\s`]+/i.test(line),
    )
    .map((line) => line.replace(/^[-*+]\s+/, "").trim());
  if (apiLines.length > 0) return apiLines.slice(0, 3);
  const bullets = lines.filter((line) => /^[-*+]\s+/.test(line)).slice(0, 3);
  if (bullets.length > 0) return bullets;
  return lines.slice(0, 3);
}

export function buildInlineDocumentView(
  kind: InlineArtifactKind,
  content: string,
): InlineDocumentView {
  const body = bodyAfterHeader(content);
  if (kind === "prd") {
    const items = parseSpecItems(content);
    const rules: InlineDocumentRule[] = items.map((item) => ({
      id: item.id,
      title: item.title,
      priority: item.priority,
      rules: [...item.businessRules],
      acceptance: [...item.acceptanceCriteria],
    }));
    const gwt: InlineDocumentGwt[] = parseGWTEntries(content).map((entry) => ({
      id: entry.id,
      reqId: entry.reqId,
      given: entry.given,
      when: entry.when,
      then: entry.then,
    }));
    const summaryParts: string[] = [];
    for (const rule of rules.slice(0, 2)) {
      const ruleText = rule.rules[0] ?? rule.acceptance[0] ?? "";
      if (ruleText) summaryParts.push(`${rule.id} ${rule.title}：${ruleText}`);
      else summaryParts.push(`${rule.id} ${rule.title}`);
    }
    for (const entry of gwt.slice(0, 2)) {
      summaryParts.push(
        `${entry.id}：Given ${entry.given} When ${entry.when} Then ${entry.then}`,
      );
    }
    return {
      summary: summaryParts.length > 0 ? summaryParts.join("；") : excerpt(body),
      rules,
      gwt,
      wireframe: [],
      contractSnippet: [],
    };
  }
  if (kind === "ued") {
    const wireframe = uedSlotsFromContent(content).map((slot) => ({
      heading: slot.heading,
      items: [...slot.items],
    }));
    return {
      summary:
        wireframe.length > 0
          ? wireframe
              .slice(0, 2)
              .map(
                (slot) =>
                  `${slot.heading}${slot.items.length > 0 ? `：${slot.items.slice(0, 2).join("；")}` : ""}`,
              )
              .join("；")
          : excerpt(body),
      rules: [],
      gwt: [],
      wireframe,
      contractSnippet: [],
    };
  }
  if (kind === "contract") {
    const snippet = contractSnippetFromBody(body);
    return {
      summary: snippet.length > 0 ? snippet.join("；") : excerpt(body),
      rules: [],
      gwt: [],
      wireframe: [],
      contractSnippet: snippet,
    };
  }
  return {
    summary: excerpt(body),
    rules: [],
    gwt: [],
    wireframe: [],
    contractSnippet: [],
  };
}

export interface InlineSourceRef {
  id: string;
  kind: "knowledge" | "material" | "other";
  title: string;
  detail: string;
  status: string;
  source: string;
  resolvable: boolean;
}

const SOURCE_ID = /\b(?:[A-Z]{1,6}-\d{1,6})\b/g;

function collectSourceIds(parts: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    for (const match of part.matchAll(SOURCE_ID)) {
      const id = match[0].trim().toUpperCase();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function buildInlineSources(input: {
  ref: Pick<InlineArtifactRef, "kind" | "sourceKnowledgeIds" | "entry">;
  catalog: DocsCatalog | null;
  content: string;
}): InlineSourceRef[] {
  const parts: string[] = [...input.ref.sourceKnowledgeIds];
  if (input.ref.kind !== "knowledge") {
    const header = stageDocHeaderField(input.content, "来源知识条目");
    if (header) parts.push(header);
  }
  if (input.ref.entry) {
    parts.push(input.ref.entry.source, ...input.ref.entry.sourceMaterialIds);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of collectSourceIds(parts)) {
      const entry = allKnowledgeEntries(input.catalog).find(
        (candidate) => candidate.id.toUpperCase() === id,
      );
      if (!entry) continue;
      for (const extra of [entry.source, ...entry.sourceMaterialIds]) {
        if (extra && !parts.includes(extra)) {
          parts.push(extra);
          changed = true;
        }
      }
    }
  }
  const ids = collectSourceIds(parts);
  return ids.map((id) => {
    const entry = allKnowledgeEntries(input.catalog).find(
      (candidate) => candidate.id.toUpperCase() === id,
    );
    if (entry) {
      return {
        id,
        kind: "knowledge" as const,
        title: entry.title,
        detail: [entry.content, entry.condition, entry.action, entry.exception]
          .map((value) => value.trim())
          .filter(Boolean)
          .join(" · "),
        status: entry.status,
        source: entry.source,
        resolvable: true,
      };
    }
    const material = input.catalog?.materials.find(
      (candidate) => candidate.materialId.toUpperCase() === id,
    );
    if (material) {
      return {
        id,
        kind: "material" as const,
        title: material.name || material.docTitle || id,
        detail: material.docTitle || material.name || "",
        status: material.status ?? "",
        source: material.source ?? "",
        resolvable: true,
      };
    }
    return {
      id,
      kind: "other" as const,
      title: id,
      detail: "",
      status: "",
      source: "",
      resolvable: false,
    };
  });
}

export function inlineSourceSummary(
  ref: Pick<InlineArtifactRef, "entry">,
  sources: readonly InlineSourceRef[],
): string {
  if (sources.length > 0) {
    return `来源 ${sources.length} 项：${sources
      .slice(0, 3)
      .map((source) => source.id)
      .join("、")}`;
  }
  const fallback = ref.entry?.source?.trim();
  return fallback ? `来源：${fallback}` : "来源：未标注";
}

export interface InlineDiffLine {
  type: "same" | "added" | "removed";
  text: string;
}

export interface InlineDiffResult {
  lines: InlineDiffLine[];
  added: number;
  removed: number;
  summary: string;
}

function splitLines(value: string): string[] {
  return value.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trimEnd());
}

/** Real line-level diff between two document versions. */
export function buildInlineDiff(before: string, after: string): InlineDiffResult {
  const oldLines = splitLines(before ?? "");
  const newLines = splitLines(after ?? "");
  const lines: InlineDiffLine[] = [];
  let added = 0;
  let removed = 0;
  if (oldLines.length * newLines.length > 200_000) {
    const oldSet = new Set(oldLines);
    const newSet = new Set(newLines);
    for (const line of oldLines) {
      if (newSet.has(line)) lines.push({ type: "same", text: line });
      else {
        lines.push({ type: "removed", text: line });
        removed += 1;
      }
    }
    for (const line of newLines) {
      if (!oldSet.has(line)) {
        lines.push({ type: "added", text: line });
        added += 1;
      }
    }
  } else {
    const columns = newLines.length + 1;
    const table = new Uint32Array((oldLines.length + 1) * columns);
    for (let i = oldLines.length - 1; i >= 0; i -= 1) {
      for (let j = newLines.length - 1; j >= 0; j -= 1) {
        table[i * columns + j] =
          oldLines[i] === newLines[j]
            ? table[(i + 1) * columns + j + 1]! + 1
            : Math.max(table[(i + 1) * columns + j]!, table[i * columns + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < oldLines.length && j < newLines.length) {
      if (oldLines[i] === newLines[j]) {
        lines.push({ type: "same", text: oldLines[i]! });
        i += 1;
        j += 1;
      } else if (table[(i + 1) * columns + j]! >= table[i * columns + j + 1]!) {
        lines.push({ type: "removed", text: oldLines[i]! });
        removed += 1;
        i += 1;
      } else {
        lines.push({ type: "added", text: newLines[j]! });
        added += 1;
        j += 1;
      }
    }
    while (i < oldLines.length) {
      lines.push({ type: "removed", text: oldLines[i]! });
      removed += 1;
      i += 1;
    }
    while (j < newLines.length) {
      lines.push({ type: "added", text: newLines[j]! });
      added += 1;
      j += 1;
    }
  }
  const summary =
    added === 0 && removed === 0 ? "无内容差异" : `${added} 行新增、${removed} 行删除`;
  return { lines, added, removed, summary };
}

/** Real soft risks for G3: pending knowledge / unresolved OQ / unconfirmed rules. */
export function buildG3SoftRisks(input: {
  catalog: DocsCatalog | null;
  requirementId: string | null;
}): string[] {
  if (!input.catalog || !input.requirementId) return [];
  const risks: string[] = [];
  const seen = new Set<string>();
  for (const entry of knowledgeLinkedToRequirement(input.catalog, input.requirementId)) {
    if (entry.status === "已确认" || entry.status === "已废弃") continue;
    let text: string;
    if (isOpenQuestion(entry)) {
      text = `未决问题 ${entry.id}「${entry.title}」尚未有处理结论`;
    } else if (entry.id.toUpperCase().startsWith("BR-")) {
      text = `规则 ${entry.id}「${entry.title}」状态为「${entry.status || "待确认"}」，未纳入已确认规则覆盖`;
    } else {
      text = `待确认知识 ${entry.id}「${entry.title}」尚未确认（当前状态：${entry.status || "待确认"}）`;
    }
    if (seen.has(text)) continue;
    seen.add(text);
    risks.push(text);
  }
  return risks;
}

export interface GateBoundDocument {
  kind: string;
  docId: string;
  title: string;
  revision: number;
}

export interface GateDecisionRecord {
  question: string;
  label: string;
}

export interface InlineGateRecord {
  gateId: AnalysisGateId;
  approvedAt: string;
  signer: string;
  result: string;
  risks?: string[];
  documents?: GateBoundDocument[];
  decisions?: GateDecisionRecord[];
}

const GATE_DOC_LINE = /^-\s*([^：:]+?)\s*[：:]\s*《([^》]*)》\s*（([^）]+)）\s*revision\s*=\s*(\d+)\s*$/;

/** Reads the document revisions a gate approval record explicitly cites. */
export function parseGateDocuments(content: string | undefined): GateBoundDocument[] {
  if (!content) return [];
  const seen = new Set<string>();
  const documents: GateBoundDocument[] = [];
  for (const raw of content.replace(/\r\n?/g, "\n").split("\n")) {
    const match = GATE_DOC_LINE.exec(raw.trim());
    if (!match) continue;
    const kind = (match[1] ?? "").trim();
    const title = (match[2] ?? "").trim();
    const docId = (match[3] ?? "").trim();
    const revision = Number(match[4]);
    if (!docId || !Number.isFinite(revision) || revision <= 0) continue;
    const key = `${kind}:${docId}:${revision}`;
    if (seen.has(key)) continue;
    seen.add(key);
    documents.push({ kind, docId, title, revision });
  }
  return documents;
}

export interface ParsedGateState {
  approvedGates: AnalysisGateId[];
  records: Partial<Record<AnalysisGateId, InlineGateRecord>>;
  g3Risks: string[] | null;
}

const G3_RISK_HEADER = /^PRD 确认风险签认（(\d+)\s*项）[：:]$/;

export function parseG3RiskNote(note: string | undefined): string[] | null {
  if (!note) return null;
  const lines = note.replace(/\r\n?/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const header = G3_RISK_HEADER.exec((lines[index] ?? "").trim());
    if (!header) continue;
    const count = Number(header[1]);
    const risks: string[] = [];
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = (lines[cursor] ?? "").trim();
      if (!line) break;
      const item = /^-\s+(.+)$/.exec(line);
      if (!item) break;
      risks.push((item[1] ?? "").trim());
    }
    if (Number.isFinite(count) && count > 0) return risks.slice(0, count);
  }
  return null;
}

export type GateCommentLike = RootCommentLike & { actor_name?: string };

/** Reads the 已确认项 section a gate approval record may carry. */
export function parseGateDecisions(content: string | undefined): GateDecisionRecord[] {
  if (!content) return [];
  const lines = content
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const decisions: GateDecisionRecord[] = [];
  let inSection = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^已确认项[：:]$/.test(line)) {
      inSection = true;
      continue;
    }
    if (!inSection || !line) continue;
    if (!/^-\s+/.test(line)) break;
    const body = line.replace(/^-\s+/, "");
    const match = /^(.*?)\s*(?:→|->)\s*(.+)$/.exec(body);
    if (!match) continue;
    const question = (match[1] ?? "").trim();
    const label = (match[2] ?? "").trim();
    if (question && label) decisions.push({ question, label });
  }
  return decisions;
}

function recordFromGateComment(
  gateId: AnalysisGateId,
  comment: GateCommentLike,
): InlineGateRecord {
  const raw = comment.content ?? "";
  const risks = gateId === "gate_3" ? parseG3RiskNote(raw) : null;
  const decisions = parseGateDecisions(raw);
  const lines = raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const resultLines = lines.filter(
    (line) =>
      line !== "/note" &&
      !line.startsWith("/note") &&
      !/^人工门禁已通过。?$/.test(line) &&
      !G3_RISK_HEADER.test(line) &&
      !line.startsWith("依据文档") &&
      !/^已确认项[：:]$/.test(line) &&
      !/^-\s+/.test(line),
  );
  const explicit = resultLines.join(" ");
  const result =
    risks && risks.length > 0
      ? `记录 ${risks.length} 项风险并通过`
      : explicit || "已通过";
  const documents = parseGateDocuments(raw);
  return {
    gateId,
    approvedAt: comment.created_at ?? "",
    signer: comment.actor_name?.trim() || "当前成员",
    result,
    ...(risks && risks.length > 0 ? { risks } : {}),
    ...(documents.length > 0 ? { documents } : {}),
    ...(decisions.length > 0 ? { decisions } : {}),
  };
}

/** Reads gate approvals + signed records from the real issue timeline. */
export function parseGateComments(comments: readonly GateCommentLike[]): ParsedGateState {
  const markers = readRootMarkers(comments);
  const approvedGates = ANALYSIS_GATE_SEQUENCE.filter((gate) =>
    markers.approvedGates.includes(gate),
  );
  const ordered = comments
    .map((comment, index) => ({ comment, index }))
    .sort(
      (left, right) =>
        (left.comment.created_at ?? "").localeCompare(right.comment.created_at ?? "") ||
        left.index - right.index,
    );
  const records: Partial<Record<AnalysisGateId, InlineGateRecord>> = {};
  for (const gateId of approvedGates) {
    const marker = new RegExp(`<!--\\s*pipeline:gate\\s+gate=${gateId}\\s*-->`);
    for (const { comment } of ordered) {
      if (!marker.test(comment.content ?? "")) continue;
      records[gateId] = recordFromGateComment(gateId, comment as GateCommentLike);
    }
  }
  let g3Risks: string[] | null = null;
  for (const record of Object.values(records)) {
    if (record?.gateId === "gate_3" && record.risks) g3Risks = record.risks;
  }
  return { approvedGates, records, g3Risks };
}

export type InlineGateBarState = "passed" | "pending" | "locked";

export function inlineGateBarState(input: {
  approvedGates: readonly string[];
  gateId: AnalysisGateId;
}): InlineGateBarState {
  if (input.approvedGates.includes(input.gateId)) return "passed";
  if (nextAnalysisGate(input.approvedGates) === input.gateId) return "pending";
  return "locked";
}
