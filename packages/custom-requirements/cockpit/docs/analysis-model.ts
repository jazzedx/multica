import { withoutMarkerComments } from "../../collab/chat";
import { parseSourceTrace, type RequirementSourceTrace } from "../../model";
import {
  materialStatusConfirmed,
  materialStatusLabel,
  parseDocumentCitations,
  parseMaterialUsage,
  type DocumentCitation,
  type MaterialUsage,
} from "./material-model";
import {
  allKnowledgeEntries,
  categoryForEntry,
  isOpenQuestion,
  knowledgeLinkedToRequirement,
  stageDocMatchesRequirement,
  type DocsCatalog,
  type DocsStageDoc,
} from "./model";
import {
  parseSplitSuggestions,
  splitDraftPayload,
  type SplitDraftChild,
  type SplitSuggestion,
} from "./split-model";

/**
 * MULT-99 pure model for the requirement analysis session: source-trace and
 * analysis-package assembly, gap detection, G2 precheck problems and the
 * structured markers written to the requirement issue timeline.
 *
 * Every piece of session state lives in requirement issue comments as
 * ordinary comments with HTML markers — no new table or store. The server
 * (`server/internal/custom/workbench` and `requirementmgmt`) reads the same
 * markers and produces the same G2 precheck problems.
 */

export const ANALYSIS_STAGE_ID = "docs.analysis";

export interface AnalysisComment {
  content?: string | null;
  created_at: string;
  author_type?: string | null;
  author_id?: string | null;
}

export interface AnalysisSessionTurn {
  role: "user" | "assistant";
  text: string;
  /** Deterministic turn id linking the user comment, assistant result and retry. */
  turn?: string;
  /** Server request id that produced the assistant reply. */
  requestId?: string;
  /** Actual workspace agent id that answered this turn. */
  agentId?: string;
}

/** Marker attributes appended to one analysis chat comment. */
export interface AnalysisChatCommentMeta {
  turn?: string;
  requestId?: string;
  agentId?: string;
}

export interface AnalysisDisposition {
  id: string;
  decision: string;
  owner: string;
  note: string;
}

export interface AnalysisDecision {
  scope: string[];
  exclusions: string[];
  scopeRecorded: boolean;
  exclusionsRecorded: boolean;
  dispositions: Record<string, AnalysisDisposition>;
}

export interface AnalysisMaterialRef {
  id: string;
  name: string;
  docId: string | null;
  docTitle: string;
  found: boolean;
}

export interface AnalysisKnowledgeRef {
  id: string;
  title: string;
  status: string;
  found: boolean;
  categoryKey: string | null;
}

export interface AnalysisStageDocRef {
  docId: string;
  title: string;
  revision: number | null;
  category: string;
  matchedBy: "trace" | "requirement";
}

export type AnalysisGapKind =
  | "missing_trace"
  | "unknown_material"
  | "unknown_knowledge"
  | "unknown_stage_doc"
  | "unconfirmed_knowledge"
  | "unresolved_oq"
  | "missing_scope"
  | "missing_exclusions";

export interface AnalysisGap {
  kind: AnalysisGapKind;
  message: string;
  targetId?: string;
  targetLabel?: string;
  docId?: string | null;
  categoryKey?: string | null;
}

export interface AnalysisPackage {
  requirementId: string;
  requirementTitle: string;
  issueId: string;
  trace: RequirementSourceTrace;
  materials: AnalysisMaterialRef[];
  knowledge: AnalysisKnowledgeRef[];
  openQuestions: AnalysisKnowledgeRef[];
  stageDocs: AnalysisStageDocRef[];
  scope: AnalysisDecision;
  gaps: AnalysisGap[];
}

export interface AnalysisKnowledgeSuggestion {
  id: string;
  categoryKey: string;
  title: string;
  content: string;
  source: string;
  relatedRequirements: string[];
  kind: string;
  conflict: boolean;
  conflictReason: string;
}

export interface AnalysisAssistantSuggestion {
  scopeDraft: string[];
  exclusionDraft: string[];
  oqSuggestions: { id: string; decision: string; owner: string }[];
  knowledgeSuggestions: AnalysisKnowledgeSuggestion[];
  splitSuggestions?: SplitSuggestion[];
  splitProblems?: string[];
}

export type AnalysisAssistantReply =
  | {
      available: true;
      reply: string;
      suggestions: AnalysisAssistantSuggestion;
      citations?: DocumentCitation[];
      materialUsage?: MaterialUsage;
      requestId?: string;
    }
  | {
      available: false;
      reason: string;
      retryable?: boolean;
      requestId?: string;
    };

export interface AnalysisMaterialOption {
  id: string;
  name: string;
  docId: string | null;
  docTitle: string;
  status: string;
  confirmed: boolean;
  relatedRequirements: readonly string[];
}

/**
 * Project materials the requirement analysis package can add beyond the
 * requirement's 来源追溯. Only materials with 处理状态=已处理 are confirmed;
 * pending materials stay selectable but are marked 待确认 and never become a
 * confirmed basis.
 */
export function buildAnalysisMaterialOptions(catalog: DocsCatalog | null): AnalysisMaterialOption[] {
  const options: AnalysisMaterialOption[] = [];
  for (const material of catalog?.materials ?? []) {
    const id = material.materialId.trim();
    if (!id) continue;
    const status = materialStatusLabel(material.status);
    options.push({
      id,
      name: material.name || material.docTitle || id,
      docId: material.docId,
      docTitle: material.docTitle,
      status,
      confirmed: materialStatusConfirmed(status),
      relatedRequirements: material.relatedRequirements ?? [],
    });
  }
  return options;
}

export interface SplitSourceOption {
  id: string;
  kind: "material" | "knowledge";
  label: string;
  status: string;
  hint?: string;
}

const DEPRECATED_STATUS = "已废弃";

/**
 * Builds the selectable source options for manual L1 split items from the
 * real analysis package and project catalog. Deprecated and dangling
 * references are excluded so every picked source stays traceable.
 */
export function buildSplitSourceOptions(
  pkg: AnalysisPackage | null | undefined,
  catalog: DocsCatalog | null,
): SplitSourceOption[] {
  const options: SplitSourceOption[] = [];
  const seen = new Set<string>();
  const push = (option: SplitSourceOption) => {
    const id = option.id.trim();
    if (!id) return;
    const key = id.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    const label = option.label.trim();
    options.push({
      ...option,
      id,
      label: label.includes(id) ? label : `${id} ${label}`.trim(),
    });
  };
  for (const material of catalog?.materials ?? []) {
    const id = material.materialId.trim();
    if (!id) continue;
    const status = materialStatusLabel(material.status);
    if (status === DEPRECATED_STATUS) continue;
    push({
      id,
      kind: "material",
      label: material.name || material.docTitle || id,
      status,
      ...(material.docTitle ? { hint: material.docTitle } : {}),
    });
  }
  for (const ref of pkg?.materials ?? []) {
    if (!ref.found) continue;
    const catalogMaterial = catalog?.materials.find(
      (entry) => entry.materialId.trim().toUpperCase() === ref.id.trim().toUpperCase(),
    );
    const status = catalogMaterial ? materialStatusLabel(catalogMaterial.status) : "";
    if (status === DEPRECATED_STATUS) continue;
    push({
      id: ref.id,
      kind: "material",
      label: ref.name || ref.docTitle || ref.id,
      status,
      ...(ref.docTitle ? { hint: ref.docTitle } : {}),
    });
  }
  const entryById = new Map(
    allKnowledgeEntries(catalog).map((entry) => [entry.id.trim().toUpperCase(), entry]),
  );
  for (const ref of [...(pkg?.knowledge ?? []), ...(pkg?.openQuestions ?? [])]) {
    if (!ref.found) continue;
    const entry = entryById.get(ref.id.trim().toUpperCase());
    const status = entry?.status ?? ref.status;
    if (status === DEPRECATED_STATUS) continue;
    const title = entry?.title || ref.title || "";
    push({
      id: ref.id,
      kind: "knowledge",
      label: title || ref.id,
      status,
      ...(ref.categoryKey ? { hint: ref.categoryKey } : {}),
    });
  }
  return options;
}

export interface G2Draft {
  scope: string[];
  exclusions: string[];
  oqDrafts: { id: string; decision: string; owner: string; note: string }[];
  knowledgeDrafts: { id: string; decision: string; owner: string; note: string }[];
}

const SESSION_MARKER = /<!--\s*analysis:session\s+([^>]*?)\s*-->/;
const DECISION_MARKER = /<!--\s*analysis:decision\s+([^>]*?)\s*-->/;
const SPLIT_MARKER = /<!--\s*analysis:split\s+([^>]*?)\s*-->/;
const ATTRIBUTE = /([A-Za-z]+)=([^\s]+)/g;
const UNUSABLE_REASON = "助手返回的内容无法识别";

function attributesOf(raw: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const match of raw.matchAll(ATTRIBUTE)) {
    values[match[1] ?? ""] = match[2] ?? "";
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

function cleanList(values: readonly string[]): string[] {
  const result: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!value || value === "无") continue;
    if (!result.includes(value)) result.push(value);
  }
  return result;
}

function splitScopeList(value: string): string[] {
  return cleanList(value.split(/[、,，;；]+/));
}

function stripMarkers(content: string): string {
  return content
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim()
    .replace(/^\/note(?=\s|$)/i, "")
    .trim();
}

/** Marker for the analysis session bootstrap comment on the requirement issue. */
export function analysisSessionMarker(requirementId: string): string {
  return `<!-- analysis:session requirement=${requirementId.trim()} -->`;
}

export function analysisSessionComment(requirementId: string): string {
  return `/note\n${analysisSessionMarker(requirementId)}\n分析会话已创建，已自动装配需求分析包。`;
}

/** One chat turn of the analysis session, written as an issue comment. */
export function analysisChatComment(
  requirementId: string,
  role: "user" | "assistant",
  text: string,
  meta: AnalysisChatCommentMeta = {},
): string {
  const body = role === "assistant" ? withoutMarkerComments(text) : text;
  const attrs = [
    `requirement=${requirementId.trim()}`,
    `role=${role}`,
    ...(meta.turn ? [`turn=${meta.turn.trim()}`] : []),
    ...(meta.requestId ? [`requestId=${meta.requestId.trim()}`] : []),
    ...(meta.agentId ? [`agent=${meta.agentId.trim()}`] : []),
  ];
  return `/note <!-- analysis:session ${attrs.join(" ")} -->\n${body}`;
}

export function hasAnalysisSession(
  comments: readonly AnalysisComment[],
  requirementId: string,
): boolean {
  const wanted = requirementId.trim().toUpperCase();
  return comments.some((comment) => {
    const match = SESSION_MARKER.exec(comment.content ?? "");
    if (!match) return false;
    return (attributesOf(match[1] ?? "").requirement ?? "").toUpperCase() === wanted;
  });
}

/** Chat turns of one requirement's analysis session, oldest first. */
export function analysisSessionTurns(
  comments: readonly AnalysisComment[],
  requirementId: string,
): AnalysisSessionTurn[] {
  const wanted = requirementId.trim().toUpperCase();
  const turns: AnalysisSessionTurn[] = [];
  for (const comment of orderedComments(comments)) {
    const content = comment.content ?? "";
    const match = SESSION_MARKER.exec(content);
    if (!match) continue;
    const attributes = attributesOf(match[1] ?? "");
    if ((attributes.requirement ?? "").toUpperCase() !== wanted) continue;
    const role = attributes.role;
    if (role !== "user" && role !== "assistant") continue;
    const text = stripMarkers(content);
    if (!text) continue;
    const turn: AnalysisSessionTurn = { role, text };
    if (attributes.turn) turn.turn = attributes.turn;
    if (attributes.requestId) turn.requestId = attributes.requestId;
    if (attributes.agent) turn.agentId = attributes.agent;
    turns.push(turn);
  }
  return turns;
}

interface ParsedDecisionComment {
  scopeRecorded: boolean;
  scope: string[];
  exclusionsRecorded: boolean;
  exclusions: string[];
  dispositions: AnalysisDisposition[];
}

function parseDispositionValue(id: string, raw: string): AnalysisDisposition {
  const parts = raw
    .split(/[｜|]/)
    .map((part) => part.trim())
    .filter(Boolean);
  const decision = parts[0] ?? "";
  let owner = "";
  let note = "";
  for (const part of parts.slice(1)) {
    if (/^责任人\s*[：:]/.test(part)) owner = part.replace(/^责任人\s*[：:]\s*/, "").trim();
    else if (/^说明\s*[：:]/.test(part)) note = part.replace(/^说明\s*[：:]\s*/, "").trim();
  }
  return { id: id.trim().toUpperCase(), decision, owner, note };
}

function parseDecisionComment(content: string): ParsedDecisionComment {
  const parsed: ParsedDecisionComment = {
    scopeRecorded: false,
    scope: [],
    exclusionsRecorded: false,
    exclusions: [],
    dispositions: [],
  };
  if (!DECISION_MARKER.test(content)) return parsed;
  for (const rawLine of content.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    const match = /^[-*+]\s*([^：:]+)[：:]\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = (match[1] ?? "").trim();
    const value = (match[2] ?? "").trim();
    if (key === "范围") {
      parsed.scopeRecorded = true;
      parsed.scope = splitScopeList(value);
    } else if (key === "排除项" || key === "排除") {
      parsed.exclusionsRecorded = true;
      parsed.exclusions = splitScopeList(value);
    } else if (/^[A-Za-z]+-\d+$/.test(key)) {
      parsed.dispositions.push(parseDispositionValue(key, value));
    }
  }
  return parsed;
}

interface ScopeSections {
  scope: string[];
  exclusions: string[];
  scopeRecorded: boolean;
  exclusionsRecorded: boolean;
}

function parseScopeFromDescription(description: string | null | undefined): ScopeSections {
  const result: ScopeSections = {
    scope: [],
    exclusions: [],
    scopeRecorded: false,
    exclusionsRecorded: false,
  };
  const text = (description ?? "").replace(/\r\n?/g, "\n");
  let section: "scope" | "exclusions" | "both" | null = null;
  const pushScope = (value: string) => {
    const cleaned = value.trim();
    if (!cleaned) return;
    result.scopeRecorded = true;
    if (cleaned !== "无" && !result.scope.includes(cleaned)) result.scope.push(cleaned);
  };
  const pushExclusion = (value: string) => {
    const cleaned = value.trim();
    if (!cleaned) return;
    result.exclusionsRecorded = true;
    if (cleaned !== "无" && !result.exclusions.includes(cleaned)) result.exclusions.push(cleaned);
  };
  const applyKeyValue = (key: string, value: string): boolean => {
    if (key === "范围") {
      for (const item of splitScopeList(value)) pushScope(item);
      result.scopeRecorded = true;
      return true;
    }
    if (key === "排除项" || key === "排除") {
      result.exclusionsRecorded = true;
      for (const item of splitScopeList(value)) pushExclusion(item);
      return true;
    }
    return false;
  };

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    const heading = /^#{1,2}\s+(.+)$/.exec(line);
    if (heading) {
      const title = (heading[1] ?? "").trim();
      const hasScope = title.includes("范围");
      const hasExclusion = title.includes("排除") || title.includes("不包含") || title.includes("不在范围");
      if (hasScope && hasExclusion) section = "both";
      else if (hasExclusion) section = "exclusions";
      else if (hasScope) section = "scope";
      else section = null;
      continue;
    }
    if (!line) continue;
    const bullet = /^(?:[-*+]|\d+[.)、])\s+(.+)$/.exec(line);
    const body = bullet ? (bullet[1] ?? "").trim() : line;
    const keyValue = /^([^：:]+)[：:]\s*(.*)$/.exec(body);
    if (!section) {
      if (bullet && keyValue) applyKeyValue((keyValue[1] ?? "").trim(), (keyValue[2] ?? "").trim());
      continue;
    }
    if (section === "both") {
      if (keyValue && applyKeyValue((keyValue[1] ?? "").trim(), (keyValue[2] ?? "").trim())) continue;
      pushScope(body);
      continue;
    }
    if (!bullet) continue;
    if (section === "scope") pushScope(body);
    else pushExclusion(body);
  }
  return result;
}

export function parseAnalysisDecision(
  comments: readonly AnalysisComment[],
  description: string | null | undefined,
): AnalysisDecision {
  const base = parseScopeFromDescription(description);
  let scope = base.scope;
  let exclusions = base.exclusions;
  let scopeRecorded = base.scopeRecorded;
  let exclusionsRecorded = base.exclusionsRecorded;
  const dispositions: Record<string, AnalysisDisposition> = {};
  for (const comment of orderedComments(comments)) {
    const parsed = parseDecisionComment(comment.content ?? "");
    if (parsed.scopeRecorded) {
      scope = parsed.scope;
      scopeRecorded = true;
    }
    if (parsed.exclusionsRecorded) {
      exclusions = parsed.exclusions;
      exclusionsRecorded = true;
    }
    for (const disposition of parsed.dispositions) {
      dispositions[disposition.id] = disposition;
    }
  }
  return { scope, exclusions, scopeRecorded, exclusionsRecorded, dispositions };
}

/** Renders the structured scope/OQ disposition comment that the server reads. */
  /** Marker for the G2-confirmed L0→L1 split list on the requirement issue. */
export function analysisSplitMarker(requirementId: string): string {
  return `<!-- analysis:split requirement=${requirementId.trim()} confirmed=true -->`;
}

/** Renders the human-confirmed split package comment the server G2 precheck reads. */
export function analysisSplitComment(
  requirementId: string,
  input: {
    scope: readonly string[];
    exclusions: readonly string[];
    children: readonly SplitDraftChild[];
  },
): string {
  const payload = splitDraftPayload(input.children);
  const attributes: string[] = [];
  for (const child of payload) {
    for (const attribute of child.affectedQualityAttributes) {
      if (!attributes.includes(attribute)) attributes.push(attribute);
    }
  }
  const lines = [
    "/note",
    analysisSplitMarker(requirementId),
    "",
    "L0→L1 拆分清单已由人工确认：",
    "",
    `- 范围：${input.scope.length > 0 ? input.scope.join("、") : "待补充"}`,
    `- 排除项：${input.exclusions.length > 0 ? input.exclusions.join("、") : "无"}`,
    "- NFR 六项：功能性、性能效率、兼容性、易用性、可靠性、信息安全性",
    "- INVEST 检查结果：通过（每条 L1 可独立验收、可独立交付）",
    `- 受影响质量属性：${attributes.length > 0 ? attributes.join("、") : "功能性"}`,
    "- L1 子项：",
  ];
  for (let index = 0; index < payload.length; index += 1) {
    const child = payload[index]!;
    const feature = (input.children[index]?.feature ?? "").trim();
    const details: string[] = [];
    if (feature) details.push(`分组：${feature}`);
    if (child.scope) details.push(`范围：${child.scope}`);
    if (child.affectedQualityAttributes.length > 0) {
      details.push(`受影响质量属性：${child.affectedQualityAttributes.join("、")}`);
    }
    if (child.sources.length > 0) details.push(`来源：${child.sources.join("、")}`);
    lines.push(
      `  - ${child.title || "待补充"}${details.length > 0 ? `（${details.join("；")}）` : ""}`,
    );
  }
  return lines.join("\n");
}

/** Whether the requirement timeline carries a confirmed split list marker. */
export function hasAnalysisSplitConfirmation(
  comments: readonly AnalysisComment[],
  requirementId: string,
): boolean {
  const wanted = requirementId.trim().toUpperCase();
  return comments.some((comment) => {
    const content = comment.content ?? "";
    const match = SPLIT_MARKER.exec(content);
    if (!match) return false;
    const attributes = attributesOf(match[1] ?? "");
    return (
      (attributes.requirement ?? "").toUpperCase() === wanted &&
      (attributes.confirmed ?? "").toLowerCase() === "true"
    );
  });
}

export interface AnalysisSplitDraftSnapshot {
  state: "draft" | "confirmed";
  scope: string[];
  exclusions: string[];
  children: SplitDraftChild[];
}

const SPLIT_DRAFT_MARKER = /<!--\s*analysis:split-draft\s+([^>]*?)\s*-->/;

/** Renders a G2 split draft/confirmed snapshot comment for the timeline. */
export function analysisSplitDraftComment(
  requirementId: string,
  snapshot: AnalysisSplitDraftSnapshot,
): string {
  const payload = {
    scope: snapshot.scope,
    exclusions: snapshot.exclusions,
    children: snapshot.children,
  };
  return [
    "/note",
    `<!-- analysis:split-draft requirement=${requirementId.trim()} state=${snapshot.state} -->`,
    JSON.stringify(payload),
  ].join("\n");
}

function parseDraftChild(raw: unknown): SplitDraftChild | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (!title) return null;
  const feature = typeof item.feature === "string" ? item.feature.trim() : "";
  const scope = typeof item.scope === "string" ? item.scope : "";
  const exclusions = stringList(item.exclusions);
  const affectedQualityAttributes = stringList(item.affectedQualityAttributes);
  const sources = stringList(item.sources);
  const investNote = typeof item.investNote === "string" ? item.investNote : "";
  const technicalLayer = typeof item.technicalLayer === "string" ? item.technicalLayer : "";
  const acceptance = typeof item.acceptance === "string" ? item.acceptance.trim() : "";
  return {
    title,
    scope,
    exclusions,
    affectedQualityAttributes,
    sources,
    independentAcceptance: item.independentAcceptance === true,
    independentDelivery: item.independentDelivery === true,
    ...(feature ? { feature } : {}),
    ...(investNote ? { investNote } : {}),
    ...(technicalLayer ? { technicalLayer } : {}),
    ...(acceptance ? { acceptance } : {}),
  };
}

const CONFIRMED_DETAIL_KEYS = ["分组", "范围", "受影响质量属性", "来源", "技术分层", "Invest"] as const;
const CONFIRMED_DETAIL_KEY = new RegExp(
  `^(?:${CONFIRMED_DETAIL_KEYS.join("|")})：`,
);
const CONFIRMED_DETAIL_SPLIT = new RegExp(
  `；(?=(?:${CONFIRMED_DETAIL_KEYS.join("|")})：)`,
);

/**
 * Splits one rendered `- title（key：value；…）` line into its title and detail
 * segments. The detail block starts at the first full-width parenthesis that is
 * followed by a known key prefix, and segments only break on `；` that precedes
 * another known key — so nested full-width parentheses and full-width
 * semicolons inside a value (e.g. a scope like `导出列表（含筛选）；仅当前项目`)
 * stay intact.
 */
function splitConfirmedSplitItem(item: string): { title: string; details: string[] } {
  let detailStart = -1;
  for (let index = 0; index < item.length; index += 1) {
    if (item[index] !== "（") continue;
    if (CONFIRMED_DETAIL_KEY.test(item.slice(index + 1))) {
      detailStart = index;
      break;
    }
  }
  if (detailStart < 0) return { title: item, details: [] };
  const title = item.slice(0, detailStart).trim();
  let body = item.slice(detailStart + 1);
  if (body.endsWith("）")) body = body.slice(0, -1);
  const details = body.split(CONFIRMED_DETAIL_SPLIT);
  return { title, details };
}

function splitListValues(value: string): string[] {
  return value
    .split(/[、,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Recovers the L1 children from a confirmed `analysis:split` record rendered by
 * `analysisSplitComment`, used when a timeline only carries the confirmation
 * record and no `analysis:split-draft` snapshot.
 */
function parseConfirmedSplitComment(content: string): {
  scope: string[];
  exclusions: string[];
  children: SplitDraftChild[];
} | null {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const children: SplitDraftChild[] = [];
  let scope: string[] = [];
  let exclusions: string[] = [];
  let inChildren = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, "");
    if (inChildren) {
      const match = /^\s{2,}-\s+(.+)$/.exec(line);
      if (!match) {
        if (line.trim() && !/^\s/.test(line)) inChildren = false;
        else continue;
      } else {
        const item = (match[1] ?? "").trim();
        if (!item) continue;
        const { title, details } = splitConfirmedSplitItem(item);
        if (!title) continue;
        const child: SplitDraftChild = {
          title,
          scope: "",
          exclusions: [],
          affectedQualityAttributes: [],
          sources: [],
          independentAcceptance: false,
          independentDelivery: false,
        };
        for (const part of details) {
          const piece = part.trim();
          if (piece.startsWith("分组：")) {
            const feature = piece.slice("分组：".length).trim();
            if (feature) child.feature = feature;
          } else if (piece.startsWith("范围：")) {
            child.scope = piece.slice("范围：".length).trim();
          } else if (piece.startsWith("受影响质量属性：")) {
            child.affectedQualityAttributes = splitListValues(
              piece.slice("受影响质量属性：".length),
            );
          } else if (piece.startsWith("来源：")) {
            child.sources = splitListValues(piece.slice("来源：".length));
          }
        }
        children.push(child);
        continue;
      }
    }
    const trimmed = line.trim();
    if (trimmed === "- L1 子项：") {
      inChildren = true;
      continue;
    }
    if (trimmed.startsWith("- 范围：")) {
      const value = trimmed.slice("- 范围：".length).trim();
      scope = value && value !== "待补充" ? splitListValues(value) : [];
    } else if (trimmed.startsWith("- 排除项：")) {
      const value = trimmed.slice("- 排除项：".length).trim();
      exclusions = value && value !== "无" ? splitListValues(value) : [];
    }
  }
  if (children.length === 0) return null;
  return { scope, exclusions, children };
}

/** Parses the latest valid split draft/confirmed snapshot for one requirement. */
export function parseLatestAnalysisSplitDraft(
  comments: readonly AnalysisComment[],
  requirementId: string,
): AnalysisSplitDraftSnapshot | null {
  const wanted = requirementId.trim().toUpperCase();
  let latest: AnalysisSplitDraftSnapshot | null = null;
  for (const comment of orderedComments(comments)) {
    const content = (comment.content ?? "").replace(/\r\n?/g, "\n");
    const confirmedMarker = SPLIT_MARKER.exec(content);
    if (!confirmedMarker) {
      const match = SPLIT_DRAFT_MARKER.exec(content);
      if (!match) continue;
      const attributes = attributesOf(match[1] ?? "");
      if ((attributes.requirement ?? "").toUpperCase() !== wanted) continue;
      const state = (attributes.state ?? "").toLowerCase();
      if (state !== "draft" && state !== "confirmed") continue;
      const lines = content.split("\n");
      const markerIndex = lines.findIndex((line) => SPLIT_DRAFT_MARKER.test(line));
      if (markerIndex < 0) continue;
      let jsonLine = lines[markerIndex]!.replace(SPLIT_DRAFT_MARKER, "").trim();
      if (!jsonLine) {
        for (const next of lines.slice(markerIndex + 1)) {
          const trimmed = next.trim();
          if (trimmed) {
            jsonLine = trimmed;
            break;
          }
        }
      }
      if (!jsonLine) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonLine);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      if (!Array.isArray(record.children)) continue;
      const children = record.children
        .map(parseDraftChild)
        .filter((child): child is SplitDraftChild => child !== null);
      if (children.length !== record.children.length) continue;
      latest = {
        state,
        scope: stringList(record.scope),
        exclusions: stringList(record.exclusions),
        children,
      };
      continue;
    }
    const attributes = attributesOf(confirmedMarker[1] ?? "");
    if ((attributes.requirement ?? "").toUpperCase() !== wanted) continue;
    if ((attributes.confirmed ?? "").toLowerCase() !== "true") continue;
    const recovered = parseConfirmedSplitComment(content);
    if (!recovered) continue;
    latest = { state: "confirmed", ...recovered };
  }
  return latest;
}

export interface SplitSuggestionsSnapshot {
  splitSuggestions: SplitSuggestion[];
  splitProblems: string[];
}

const SPLIT_SUGGESTIONS_MARKER = /<!--\s*analysis:split-suggestions\s+([^>]*?)\s*-->/;

/** Renders the /note marker persisting the latest AI split suggestions and problems. */
export function splitSuggestionsComment(
  requirementId: string,
  sourceTaskId: string,
  snapshot: SplitSuggestionsSnapshot,
): string {
  return [
    "/note",
    `<!-- analysis:split-suggestions requirement=${requirementId.trim()} version=1 sourceTask=${sourceTaskId.trim()} -->`,
    JSON.stringify({
      splitSuggestions: snapshot.splitSuggestions,
      splitProblems: snapshot.splitProblems,
    }),
  ].join("\n");
}

/**
 * Parses the latest valid `analysis:split-suggestions` marker comment for one
 * requirement, skipping malformed records and older snapshots.
 */
export function parseLatestSplitSuggestions(
  comments: readonly AnalysisComment[],
  requirementId: string,
): SplitSuggestionsSnapshot | null {
  const wanted = requirementId.trim().toUpperCase();
  let latest: SplitSuggestionsSnapshot | null = null;
  for (const comment of orderedComments(comments)) {
    const content = (comment.content ?? "").replace(/\r\n?/g, "\n");
    const marker = SPLIT_SUGGESTIONS_MARKER.exec(content);
    if (!marker) continue;
    const attributes = attributesOf(marker[1] ?? "");
    if ((attributes.requirement ?? "").toUpperCase() !== wanted) continue;
    const lines = content.split("\n");
    const markerIndex = lines.findIndex((line) => SPLIT_SUGGESTIONS_MARKER.test(line));
    if (markerIndex < 0) continue;
    let jsonLine = lines[markerIndex]!.replace(SPLIT_SUGGESTIONS_MARKER, "").trim();
    if (!jsonLine) {
      for (const next of lines.slice(markerIndex + 1)) {
        const trimmed = next.trim();
        if (trimmed) {
          jsonLine = trimmed;
          break;
        }
      }
    }
    if (!jsonLine) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonLine);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    if (record.splitSuggestions !== undefined && !Array.isArray(record.splitSuggestions)) continue;
    if (record.splitProblems !== undefined && !Array.isArray(record.splitProblems)) continue;
    latest = {
      splitSuggestions: parseSplitSuggestions(record.splitSuggestions),
      splitProblems: stringList(record.splitProblems),
    };
  }
  return latest;
}

export function analysisDecisionComment(input: {
  requirementId: string;
  scope: readonly string[];
  exclusions: readonly string[];
  exclusionsExplicit?: boolean;
  dispositions: readonly AnalysisDisposition[];
}): string {
  const lines = [
    "/note",
    `<!-- analysis:decision requirement=${input.requirementId.trim()} -->`,
    "",
    "范围确认与 OQ 处理记录：",
    "",
    `- 范围：${input.scope.join("、")}`,
  ];
  if (input.exclusions.length > 0) {
    lines.push(`- 排除项：${input.exclusions.join("、")}`);
  } else if (input.exclusionsExplicit) {
    lines.push("- 排除项：无");
  }
  for (const disposition of input.dispositions) {
    const decision = disposition.decision.trim();
    if (!decision) continue;
    const owner = disposition.owner.trim() || "未指定";
    const note = disposition.note.trim();
    lines.push(
      `- ${disposition.id.trim()}：${decision}｜责任人：${owner}${note ? `｜说明：${note}` : ""}`,
    );
  }
  return lines.join("\n");
}

function resolveMaterial(
  ref: { id: string; label?: string; docId?: string },
  catalog: DocsCatalog | null,
): AnalysisMaterialRef {
  const rawId = ref.id.trim();
  const wanted = rawId.toUpperCase();
  const docId = (ref.docId ?? "").trim();
  const canonical = /^MAT-\d{3,}$/i.test(rawId);
  const materials = catalog?.materials ?? [];
  const material =
    (wanted
      ? materials.find((entry) => entry.materialId.trim().toUpperCase() === wanted)
      : undefined) ??
    (docId ? materials.find((entry) => (entry.docId ?? "").trim() === docId) : undefined) ??
    (!canonical && wanted
      ? materials.find(
          (entry) =>
            entry.name.trim().toUpperCase() === wanted ||
            entry.docTitle.trim().toUpperCase().includes(wanted),
        )
      : undefined);
  if (material) {
    return {
      id: material.materialId.trim() || rawId,
      name: material.name || material.docTitle || material.materialId,
      docId: material.docId,
      docTitle: material.docTitle,
      found: true,
    };
  }
  return { id: rawId, name: "", docId: docId || null, docTitle: "", found: false };
}

function resolveStageDoc(
  value: string,
  catalog: DocsCatalog | null,
): { doc: DocsStageDoc | null; docId: string | null; title: string } {
  const mention = /\[([^\]]*)\]\(mention:\/\/doc\/([^)\s]+)\)/.exec(value);
  const wantedDocId = mention?.[2]?.trim() ?? null;
  const wantedTitle = mention?.[1]?.trim() ?? value.trim();
  const docs = catalog?.stageDocs ?? [];
  const found = docs.find((doc) => {
    if (wantedDocId && doc.docId === wantedDocId) return true;
    if (!wantedDocId && doc.docId && doc.docId.toLowerCase() === value.trim().toLowerCase()) return true;
    const needle = value.trim().toLowerCase();
    if (!needle) return false;
    return doc.docTitle.trim().toLowerCase().includes(needle);
  });
  return {
    doc: found ?? null,
    docId: wantedDocId ?? found?.docId ?? null,
    title: wantedTitle || found?.docTitle || value.trim(),
  };
}

function dispositionRecorded(decision: AnalysisDecision, id: string): boolean {
  const disposition = decision.dispositions[id.trim().toUpperCase()];
  return Boolean(disposition && disposition.decision.trim());
}

/** Assembles the bounded requirement analysis package from the catalog and timeline. */
export function buildAnalysisPackage(input: {
  requirementId: string;
  requirementTitle: string;
  issueId: string;
  description: string | null | undefined;
  catalog: DocsCatalog | null;
  comments: readonly AnalysisComment[];
}): AnalysisPackage {
  const trace = parseSourceTrace(input.description);
  const decision = parseAnalysisDecision(input.comments, input.description);
  const allEntries = allKnowledgeEntries(input.catalog);
  const entryById = new Map(allEntries.map((entry) => [entry.id.trim().toUpperCase(), entry]));
  const gaps: AnalysisGap[] = [];
  if (!trace.present) {
    gaps.push({
      kind: "missing_trace",
      message: "需求正文缺少「## 来源追溯」小节，无法确认素材与知识依据。",
      targetId: input.requirementId,
      targetLabel: input.requirementTitle,
    });
  }

  const materialRefs =
    trace.materialRefs ?? trace.materials.map((id) => ({ id, label: id, docId: "" }));
  const materials: AnalysisMaterialRef[] = materialRefs.map((ref) => {
    const resolved = resolveMaterial(ref, input.catalog);
    if (!resolved.found) {
      const display = (ref.label || ref.id).trim() || ref.id;
      gaps.push({
        kind: "unknown_material",
        message: `来源追溯引用了不存在的素材 ${display}`,
        targetId: resolved.id,
        targetLabel: display,
      });
    }
    return resolved;
  });

  const knowledge: AnalysisKnowledgeRef[] = [];
  const knowledgeSeen = new Set<string>();
  const pushKnowledge = (id: string) => {
    const key = id.trim().toUpperCase();
    if (!key || knowledgeSeen.has(key)) return;
    knowledgeSeen.add(key);
    const entry = entryById.get(key);
    if (entry) {
      knowledge.push({
        id: entry.id,
        title: entry.title,
        status: entry.status,
        found: true,
        categoryKey: categoryForEntry(input.catalog, entry.id)?.key ?? null,
      });
      return;
    }
    knowledge.push({
      id: id.trim(),
      title: "",
      status: "",
      found: false,
      categoryKey: categoryForEntry(input.catalog, id.trim())?.key ?? null,
    });
  };

  for (const id of trace.knowledge) {
    const key = id.trim().toUpperCase();
    if (!entryById.has(key)) {
      gaps.push({
        kind: "unknown_knowledge",
        message: `来源追溯引用了不存在的知识条目 ${id.trim()}`,
        targetId: id.trim(),
        targetLabel: id.trim(),
      });
    }
    pushKnowledge(id);
  }
  for (const entry of knowledgeLinkedToRequirement(input.catalog, input.requirementId)) {
    pushKnowledge(entry.id);
  }

  const openQuestions: AnalysisKnowledgeRef[] = [];
  for (const ref of knowledge) {
    if (!isOpenQuestion({ id: ref.id })) continue;
    if (!ref.found) continue;
    if (ref.status === "已废弃" || ref.status === "已确认") continue;
    openQuestions.push(ref);
  }

  for (const ref of knowledge) {
    if (!ref.found) continue;
    if (isOpenQuestion({ id: ref.id })) continue;
    if (ref.status === "已确认" || ref.status === "已废弃") continue;
    if (dispositionRecorded(decision, ref.id)) continue;
    gaps.push({
      kind: "unconfirmed_knowledge",
      message: `关键知识 ${ref.id} 为「${ref.status || "待确认"}」，尚未有结论或显式豁免`,
      targetId: ref.id,
      targetLabel: ref.title,
      categoryKey: ref.categoryKey,
    });
  }
  for (const ref of openQuestions) {
    if (dispositionRecorded(decision, ref.id)) continue;
    gaps.push({
      kind: "unresolved_oq",
      message: `未决问题 ${ref.id}「${ref.title}」尚未有处理结论或显式豁免`,
      targetId: ref.id,
      targetLabel: ref.title,
      categoryKey: ref.categoryKey,
    });
  }

  const stageDocs: AnalysisStageDocRef[] = [];
  const stageDocSeen = new Set<string>();
  const pushStageDoc = (doc: DocsStageDoc, matchedBy: AnalysisStageDocRef["matchedBy"]) => {
    const key = doc.docId ?? `title:${doc.docTitle}`;
    if (stageDocSeen.has(key)) return;
    stageDocSeen.add(key);
    if (!doc.docId) return;
    stageDocs.push({
      docId: doc.docId,
      title: doc.docTitle,
      revision: doc.revision,
      category: doc.category,
      matchedBy,
    });
  };
  for (const value of trace.stageDocs) {
    const resolved = resolveStageDoc(value, input.catalog);
    if (resolved.doc && resolved.doc.docId) {
      pushStageDoc(resolved.doc, "trace");
      continue;
    }
    gaps.push({
      kind: "unknown_stage_doc",
      message: `来源追溯引用了无法解析的阶段文档 ${resolved.title || value}`,
      targetId: resolved.docId ?? value,
      targetLabel: resolved.title || value,
      docId: resolved.docId,
    });
  }
  for (const doc of input.catalog?.stageDocs ?? []) {
    if (stageDocMatchesRequirement(doc, input.requirementId)) pushStageDoc(doc, "requirement");
  }

  if (decision.scope.length === 0) {
    gaps.push({
      kind: "missing_scope",
      message: "范围与排除项缺少范围说明，请在确认卡中补充或让 AI 起草。",
      targetId: input.requirementId,
    });
  }
  if (!decision.exclusionsRecorded) {
    gaps.push({
      kind: "missing_exclusions",
      message: "缺少排除项说明；如确无排除项，请显式填写「无」。",
      targetId: input.requirementId,
    });
  }

  return {
    requirementId: input.requirementId,
    requirementTitle: input.requirementTitle,
    issueId: input.issueId,
    trace,
    materials,
    knowledge: knowledge.filter((ref) => !isOpenQuestion({ id: ref.id })),
    openQuestions,
    stageDocs,
    scope: decision,
    gaps,
  };
}

/** G2 precheck problems, matching the server-side 409 `problems` list. */
export function g2PrecheckProblems(pkg: AnalysisPackage): string[] {
  const problems: string[] = [];
  if (!pkg.trace.present) problems.push("范围确认预检：需求正文缺少「## 来源追溯」");
  if (pkg.scope.scope.length === 0) problems.push("范围确认预检：缺少范围说明");
  if (!pkg.scope.exclusionsRecorded) problems.push("范围确认预检：缺少排除项说明");
  for (const ref of pkg.knowledge) {
    if (!ref.found) continue;
    if (ref.status === "已确认" || ref.status === "已废弃") continue;
    if (dispositionRecorded(pkg.scope, ref.id)) continue;
    problems.push(`范围确认预检：待确认知识 ${ref.id} 尚未有结论或显式豁免`);
  }
  for (const ref of pkg.openQuestions) {
    if (dispositionRecorded(pkg.scope, ref.id)) continue;
    problems.push(`范围确认预检：${ref.id} 尚未有处理结论或显式豁免`);
  }
  return problems;
}

export function buildG2Draft(
  pkg: AnalysisPackage,
  suggestions?: AnalysisAssistantSuggestion | null,
): G2Draft {
  const scope =
    pkg.scope.scope.length > 0 ? [...pkg.scope.scope] : [...(suggestions?.scopeDraft ?? [])];
  const exclusions = pkg.scope.exclusionsRecorded
    ? [...pkg.scope.exclusions]
    : [...(suggestions?.exclusionDraft ?? [])];
  const oqDrafts = pkg.openQuestions.map((ref) => {
    const existing = pkg.scope.dispositions[ref.id.toUpperCase()];
    const suggested = suggestions?.oqSuggestions.find(
      (entry) => entry.id.trim().toUpperCase() === ref.id.toUpperCase(),
    );
    return {
      id: ref.id,
      decision: existing?.decision || suggested?.decision || "",
      owner: existing?.owner || suggested?.owner || "",
      note: existing?.note || "",
    };
  });
  const knowledgeDrafts = pkg.knowledge
    .filter((ref) => ref.found && ref.status !== "已确认" && ref.status !== "已废弃")
    .map((ref) => {
      const existing = pkg.scope.dispositions[ref.id.toUpperCase()];
      return {
        id: ref.id,
        decision: existing?.decision || "",
        owner: existing?.owner || "",
        note: existing?.note || "",
      };
    });
  return { scope, exclusions, oqDrafts, knowledgeDrafts };
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Validates the assistant response, including the optional G2 draft fields. */
export function parseAnalysisAssistantReply(raw: unknown): AnalysisAssistantReply {
  if (typeof raw !== "object" || raw === null) {
    return { available: false, reason: UNUSABLE_REASON };
  }
  const record = raw as Record<string, unknown>;
  if (record.available !== true) {
    const reason = typeof record.reason === "string" ? record.reason.trim() : "";
    const requestId = typeof record.requestId === "string" ? record.requestId.trim() : "";
    return {
      available: false,
      reason: reason || UNUSABLE_REASON,
      ...(record.retryable === true ? { retryable: true } : {}),
      ...(requestId ? { requestId } : {}),
    };
  }
  const reply = typeof record.reply === "string" ? record.reply.trim() : "";
  if (!reply) return { available: false, reason: UNUSABLE_REASON };
  const oqSuggestions = Array.isArray(record.oqSuggestions)
    ? record.oqSuggestions.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return [];
        const item = entry as Record<string, unknown>;
        const id = typeof item.id === "string" ? item.id.trim() : "";
        const decision = typeof item.decision === "string" ? item.decision.trim() : "";
        if (!id || !decision) return [];
        const owner = typeof item.owner === "string" ? item.owner.trim() : "";
        return [{ id, decision, owner }];
      })
    : [];
  const knowledgeSuggestions = Array.isArray(record.knowledgeSuggestions)
    ? record.knowledgeSuggestions.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return [];
        const item = entry as Record<string, unknown>;
        const id = typeof item.id === "string" ? item.id.trim() : "";
        const title = typeof item.title === "string" ? item.title.trim() : "";
        const content = typeof item.content === "string" ? item.content.trim() : "";
        if (!id && !title) return [];
        const categoryKey =
          typeof item.categoryKey === "string"
            ? item.categoryKey.trim()
            : typeof item.category_key === "string"
              ? item.category_key.trim()
              : "";
        const source = typeof item.source === "string" ? item.source.trim() : "";
        const relatedRequirements = stringList(
          item.relatedRequirements ?? item.related_requirements,
        );
        const kind = typeof item.kind === "string" ? item.kind.trim() : "";
        const conflict = item.conflict === true;
        const conflictReason =
          typeof item.conflictReason === "string"
            ? item.conflictReason.trim()
            : typeof item.conflict_reason === "string"
              ? item.conflict_reason.trim()
              : "";
        return [
          {
            id,
            categoryKey,
            title,
            content,
            source,
            relatedRequirements,
            kind,
            conflict,
            conflictReason,
          },
        ];
      })
    : [];
  const splitSuggestions = parseSplitSuggestions(record.splitSuggestions);
  const splitProblems = stringList(record.splitProblems);
  const parsed: Extract<AnalysisAssistantReply, { available: true }> = {
    available: true,
    reply,
    suggestions: {
      scopeDraft: stringList(record.scopeDraft),
      exclusionDraft: stringList(record.exclusionDraft),
      oqSuggestions,
      knowledgeSuggestions,
      ...(splitSuggestions.length > 0 ? { splitSuggestions } : {}),
      ...(splitProblems.length > 0 ? { splitProblems } : {}),
    },
  };
  const citations = parseDocumentCitations(record.citations);
  if (citations.length > 0) parsed.citations = citations;
  const materialUsage = parseMaterialUsage(record.materialUsage);
  if (materialUsage) parsed.materialUsage = materialUsage;
  const requestId = typeof record.requestId === "string" ? record.requestId.trim() : "";
  if (requestId) parsed.requestId = requestId;
  return parsed;
}
