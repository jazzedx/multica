import { prdRequirementReferences, stageDocHeaderField } from "./prd-model";
import { buildStageDocContent, type DocsCatalog } from "./model";
import {
  buildUedModel,
  deriveAcceptance,
  generateUedDraft,
  parsePrdSpec,
  type SpecRequirement,
} from "./studio-model";

/**
 * MULT-101 pure model for the G4 UED station: deterministic UED draft
 * generation from the approved PRD, state coverage, G4 precheck (REQ coverage,
 * field/interaction correspondence, state completeness, upstream PRD revision)
 * and feedback-driven revisions.
 *
 * State is stored in the UED stage doc metadata/body and the requirement
 * timeline's existing `pipeline:artifact` marker; no new storage is added.
 */

export const UED_GENERATION_METHOD = "AI 草稿";
export const UED_DRAFT_SOURCE_TEMPLATE = "模板拼装";
export const UED_DRAFT_SOURCE_AI = "AI 模型生成";

export type UedStateKey = "normal" | "empty" | "loading" | "error" | "boundary";

export interface UedStateDefinition {
  key: UedStateKey;
  label: string;
}

export const UED_STATE_DEFINITIONS: readonly UedStateDefinition[] = [
  { key: "normal", label: "正常" },
  { key: "empty", label: "空状态" },
  { key: "loading", label: "加载中" },
  { key: "error", label: "异常" },
  { key: "boundary", label: "边界" },
];

export type UedStateStatus = "covered" | "na" | "pending";

export interface UedStateEntry {
  key: UedStateKey;
  label: string;
  raw: string;
  status: UedStateStatus;
  reason: string;
  reasonMissing: boolean;
}

export interface UedFieldLine {
  name: string;
  raw: string;
}

export interface UedReqBlock {
  id: string;
  title: string;
  fields: UedFieldLine[];
  interactions: string[];
  acceptance: string[];
  states: Partial<Record<UedStateKey, UedStateEntry>>;
  rawLines: string[];
}

export interface ParsedUedDoc {
  blocks: UedReqBlock[];
  hasUpstreamHeader: boolean;
  upstreamDocId: string | null;
  upstreamRevision: number | null;
}

const REQ_HEADING = /^#{2,6}\s+((?:REQ|SPEC)-\d+)[\s:：\-—–.、|｜]*(.*)$/i;
const ANY_HEADING = /^#{1,6}\s+/;
const FIELD_LINE = /^\s*[-*+]\s*字段(?:\s*规格)?\s*[：:]\s*(.*)$/;
const INTERACTION_LINE = /^\s*[-*+]\s*(?:交互规则|交互)\s*[：:]\s*(.*)$/;
const ACCEPTANCE_LINE = /^\s*[-*+]\s*(?:业务验收标准|验收标准|验收)\s*[：:]\s*(.*)$/;
const STATE_LINE =
  /^\s*[-*+]\s*(正常状态|正常|空状态|空态|空|加载中|加载|异常状态|异常|边界状态|边界)\s*[：:]\s*(.*)$/;

function stripMarkdown(value: string): string {
  return value.replace(/\*\*|__/g, "").replace(/\s+/g, " ").trim();
}

function normalizeText(value: string): string {
  return stripMarkdown(value);
}

function normalizeStateKey(label: string): UedStateKey | null {
  const text = label.trim();
  if (text.startsWith("正常")) return "normal";
  if (text.startsWith("空")) return "empty";
  if (text.startsWith("加载")) return "loading";
  if (text.startsWith("异常") || text.startsWith("错误")) return "error";
  if (text.startsWith("边界")) return "boundary";
  return null;
}

function stateLabel(key: UedStateKey): string {
  return UED_STATE_DEFINITIONS.find((definition) => definition.key === key)?.label ?? key;
}

function parseStateEntry(key: UedStateKey, rawValue: string): UedStateEntry {
  const raw = rawValue.trim();
  const label = stateLabel(key);
  if (!raw || /待补充/.test(raw)) {
    return { key, label, raw, status: "pending", reason: "", reasonMissing: false };
  }
  const naMatch = /^(?:不适用|N\/A|NA)(.*)$/i.exec(raw);
  if (naMatch) {
    const reason = (naMatch[1] ?? "")
      .replace(/^[\s：:（()）\-—–]+/, "")
      .replace(/[\s）)]+$/, "")
      .trim();
    if (!reason) {
      return { key, label, raw, status: "pending", reason: "", reasonMissing: true };
    }
    return { key, label, raw, status: "na", reason, reasonMissing: false };
  }
  return { key, label, raw, status: "covered", reason: "", reasonMissing: false };
}

function parseFieldName(raw: string): string {
  const value = stripMarkdown(raw);
  if (!value) return "";
  return value.split(/[|｜（(]/)[0]?.trim() ?? "";
}

function parseUpstreamHeader(content: string): {
  hasUpstreamHeader: boolean;
  upstreamDocId: string | null;
  upstreamRevision: number | null;
} {
  const header = stageDocHeaderField(content, "上游 revision");
  if (!header) {
    return { hasUpstreamHeader: false, upstreamDocId: null, upstreamRevision: null };
  }
  const match = /^(?:PRD\s+)?(.+?)@(\d+)$/i.exec(header.trim());
  if (!match) {
    return { hasUpstreamHeader: true, upstreamDocId: null, upstreamRevision: null };
  }
  const revision = Number.parseInt(match[2] ?? "", 10);
  return {
    hasUpstreamHeader: true,
    upstreamDocId: (match[1] ?? "").trim() || null,
    upstreamRevision: Number.isFinite(revision) ? revision : null,
  };
}

/** Parses the UED stage doc body into per-REQ blocks and upstream PRD ref. */
export function parseUedDocument(content: string | null | undefined): ParsedUedDoc {
  const text = (content ?? "").replace(/\r\n?/g, "\n");
  const upstream = parseUpstreamHeader(text);
  const lines = text.split("\n");
  const blocks: UedReqBlock[] = [];
  let current: UedReqBlock | null = null;

  const flush = () => {
    if (current) {
      blocks.push(current);
      current = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (REQ_HEADING.test(line)) {
      flush();
      const match = REQ_HEADING.exec(line);
      current = {
        id: (match?.[1] ?? "REQ-001").toUpperCase(),
        title: stripMarkdown(match?.[2] ?? ""),
        fields: [],
        interactions: [],
        acceptance: [],
        states: {},
        rawLines: [],
      };
      continue;
    }
    if (ANY_HEADING.test(line) && current) {
      flush();
      continue;
    }
    if (!current) continue;
    if (line) current.rawLines.push(line);

    const fieldMatch = FIELD_LINE.exec(rawLine);
    if (fieldMatch) {
      const raw = (fieldMatch[1] ?? "").trim();
      current.fields.push({ name: parseFieldName(raw), raw });
      continue;
    }
    const interactionMatch = INTERACTION_LINE.exec(rawLine);
    if (interactionMatch) {
      const value = stripMarkdown(interactionMatch[1] ?? "");
      if (value) current.interactions.push(value);
      continue;
    }
    const acceptanceMatch = ACCEPTANCE_LINE.exec(rawLine);
    if (acceptanceMatch) {
      const value = stripMarkdown(acceptanceMatch[1] ?? "");
      if (value) current.acceptance.push(value);
      continue;
    }
    const stateMatch = STATE_LINE.exec(rawLine);
    if (stateMatch) {
      const key = normalizeStateKey(stateMatch[1] ?? "");
      if (key) {
        current.states[key] = parseStateEntry(key, stateMatch[2] ?? "");
      }
    }
  }
  flush();
  return { blocks, ...upstream };
}

/** Generates the default state coverage lines for one PRD requirement. */
function deriveStateCoverage(requirement: SpecRequirement): Record<UedStateKey, string> {
  const model = buildUedModel(requirement);
  const requiredFields = model.fields.filter((field) =>
    /必填|必选|必传/.test(field.validation),
  );
  const boundaryFields = model.fields.filter((field) =>
    /(>=|<=|>|<|≥|≤|最多|不超过|最大|选项)/.test(field.validation),
  );
  const acceptance = requirement.acceptance.length > 0
    ? requirement.acceptance
    : deriveAcceptance(requirement);
  const normal =
    acceptance[0] ?? `${requirement.title}主流程：填写表单并提交，校验通过后进入下一状态`;
  const empty =
    requiredFields.length > 0
      ? `必填项为空时阻止提交并提示必填：${requiredFields.map((field) => field.name).join("、")}`
      : "不适用：PRD 未定义必填字段或空数据场景";
  const loading = "提交处理中禁用提交按钮并展示加载态，防止重复提交";
  const error =
    requirement.interactions.length > 0
      ? `触发拦截时按交互规则提示：${requirement.interactions.join("；")}`
      : "不适用：PRD 未定义交互拦截规则，异常按字段校验提示";
  const boundary =
    boundaryFields.length > 0
      ? `按字段校验约束拦截：${boundaryFields
          .map((field) => `${field.name}（${field.validation || "待补充"}）`)
          .join("；")}`
      : "不适用：PRD 未定义数值阈值或长度限制";
  return { normal, empty, loading, error, boundary };
}

/** Renders one UED REQ block, reusing the deterministic Studio draft format. */
function renderUedBlock(requirement: SpecRequirement): string {
  const draft = generateUedDraft({ preamble: "", requirements: [requirement] }, requirement.id);
  const baseLines = draft
    ? draft.content
        .split("\n")
        .slice(1)
        .map((line) => line.trimEnd())
        .filter((line) => line.trim() !== "")
    : [];
  const lines = [`## ${requirement.id} ${requirement.title}`.trimEnd()];
  if (!baseLines.some((line) => FIELD_LINE.test(line))) {
    lines.push("- 字段：待补充");
  }
  lines.push(...baseLines);
  const acceptance = requirement.acceptance.length > 0
    ? requirement.acceptance
    : deriveAcceptance(requirement);
  for (const item of acceptance) {
    lines.push(`- 验收：${item}`);
  }
  lines.push("- 状态覆盖：");
  const states = deriveStateCoverage(requirement);
  for (const definition of UED_STATE_DEFINITIONS) {
    lines.push(`  - ${definition.label}：${states[definition.key]}`);
  }
  return lines.join("\n");
}

export interface UedDraftBundle {
  title: string;
  content: string;
  requirementId: string;
  requirementIds: readonly string[];
  sourceKnowledgeIds: readonly string[];
  upstreamDocId: string;
  upstreamRevision: number;
}

export interface UedPrdSource {
  docId: string;
  title: string;
  revision: number;
  content: string;
}

/**
 * Deterministically generates the UED interaction draft from the approved PRD:
 * one block per REQ with field/control specs, interaction rules, derived
 * acceptance criteria and explicit state coverage, plus the metadata header
 * recording the upstream PRD docId@revision and source REQ/rule IDs.
 */
export function generateUedDraftForRequirement(input: {
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog?: DocsCatalog | null;
  prd: UedPrdSource;
  /** Parent L0 identifier when this UED belongs to an L1 split item. */
  parentRequirement?: string | null;
}): UedDraftBundle {
  const spec = parsePrdSpec(input.prd.content ?? "");
  const requirements = spec.requirements;
  const requirementIds = requirements.map((requirement) => requirement.id);
  const sourceKnowledgeIds: string[] = [];
  for (const requirement of requirements) {
    for (const ref of prdRequirementReferences(requirement)) {
      if (!sourceKnowledgeIds.includes(ref)) sourceKnowledgeIds.push(ref);
    }
  }
  const body =
    requirements.length > 0
      ? requirements.map((requirement) => renderUedBlock(requirement)).join("\n\n")
      : `## ${input.requirementId} ${input.requirementTitle}\n- 字段：待补充\n- 状态覆盖：\n  - 正常：待补充\n  - 空状态：待补充\n  - 加载中：待补充\n  - 异常：待补充\n  - 边界：待补充`;
  const title = `UED - ${input.requirementId} ${input.requirementTitle}`.trim();
  const upstreamRevision = `PRD ${input.prd.docId}@${input.prd.revision}`;
  const parentRequirement = input.parentRequirement?.trim() || null;
  const content = buildStageDocContent({
    title,
    project: input.projectName,
    relatedRequirements: [input.requirementId],
    ...(parentRequirement
      ? { parentRequirement, splitItem: input.requirementId }
      : {}),
    category: "UED",
    versionNote: UED_GENERATION_METHOD,
    sourceKnowledgeIds,
    sourceRequirementIds: requirementIds,
    body,
    generationMethod: UED_GENERATION_METHOD,
    draftSource: UED_DRAFT_SOURCE_TEMPLATE,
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

export interface G4Precheck {
  prdReqCount: number;
  uedReqCount: number;
  coveredReqCount: number;
  missingReqIds: string[];
  extraReqIds: string[];
  fieldMismatches: { reqId: string; missingFields: string[] }[];
  interactionMismatches: { reqId: string; missingInteractions: string[] }[];
  stateSummary: {
    total: number;
    covered: number;
    na: number;
    pending: number;
    missing: number;
  };
  pendingStates: { reqId: string; state: string; raw: string }[];
  naStates: { reqId: string; state: string; raw: string; reason: string }[];
  upstream: {
    recordedDocId: string | null;
    recordedRevision: number | null;
    currentDocId: string | null;
    currentRevision: number | null;
    stale: boolean;
    message: string | null;
  };
  problems: string[];
  risks: string[];
}

function fieldCorresponds(prdName: string, uedName: string): boolean {
  const left = normalizeText(prdName);
  const right = normalizeText(uedName);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

export function interactionCorresponds(prdInteraction: string, uedInteraction: string): boolean {
  const left = normalizeText(prdInteraction);
  const right = normalizeText(uedInteraction);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

/**
 * G4 precheck mirrors the server gate: UED covers every PRD REQ, each REQ's
 * fields and interaction rules correspond item by item, all five states are
 * covered or explicitly marked 不适用 with a reason (待补充 blocks), and the
 * recorded upstream PRD revision matches the current PRD revision.
 */
export function g4Precheck(input: {
  uedContent: string;
  prdContent: string;
  prdDocId?: string | null;
  prdRevision?: number | null;
}): G4Precheck {
  const prdSpec = parsePrdSpec(input.prdContent ?? "");
  const parsedUed = parseUedDocument(input.uedContent ?? "");
  const prdIds = prdSpec.requirements.map((requirement) => requirement.id.toUpperCase());
  const uedById = new Map(
    parsedUed.blocks.map((block) => [block.id.toUpperCase(), block] as const),
  );
  const uedIds = parsedUed.blocks.map((block) => block.id.toUpperCase());

  const problems: string[] = [];
  const risks: string[] = [];
  const missingReqIds = prdIds.filter((id) => !uedById.has(id));
  const extraReqIds = uedIds.filter((id) => !prdIds.includes(id));
  for (const id of missingReqIds) {
    problems.push(`设计确认预检：UED 缺少 ${id} 区块`);
  }
  for (const id of extraReqIds) {
    problems.push(`设计确认预检：UED 包含 PRD 未定义的 ${id} 区块`);
  }

  const fieldMismatches: { reqId: string; missingFields: string[] }[] = [];
  const interactionMismatches: { reqId: string; missingInteractions: string[] }[] = [];
  const pendingStates: G4Precheck["pendingStates"] = [];
  const naStates: G4Precheck["naStates"] = [];
  const stateSummary = { total: prdIds.length * UED_STATE_DEFINITIONS.length, covered: 0, na: 0, pending: 0, missing: 0 };

  for (const requirement of prdSpec.requirements) {
    const id = requirement.id.toUpperCase();
    const block = uedById.get(id);
    if (!block) {
      stateSummary.missing += UED_STATE_DEFINITIONS.length;
      continue;
    }

    const prdFieldNames = requirement.fields.map((field) => field.name.trim()).filter(Boolean);
    const uedFieldNames = block.fields
      .map((field) => field.name.trim())
      .filter((name) => Boolean(name) && name !== "待补充");
    const missingFields = prdFieldNames.filter(
      (name) => !uedFieldNames.some((uedName) => fieldCorresponds(name, uedName)),
    );
    if (prdFieldNames.length > 0) {
      for (const name of missingFields) {
        problems.push(`设计确认预检：${id} 缺少字段规格「${name}」`);
      }
      if (missingFields.length > 0) fieldMismatches.push({ reqId: id, missingFields });
    } else if (uedFieldNames.length === 0) {
      problems.push(`设计确认预检：${id} 缺少字段/控件规格`);
      fieldMismatches.push({ reqId: id, missingFields: ["待补充"] });
    }

    const prdInteractions = requirement.interactions
      .map((interaction) => interaction.trim())
      .filter(Boolean);
    const missingInteractions = prdInteractions.filter(
      (interaction) =>
        !block.interactions.some((uedInteraction) =>
          interactionCorresponds(interaction, uedInteraction),
        ),
    );
    for (const interaction of missingInteractions) {
      problems.push(`设计确认预检：${id} 缺少交互规则「${interaction}」`);
    }
    if (missingInteractions.length > 0) {
      interactionMismatches.push({ reqId: id, missingInteractions });
    }

    for (const definition of UED_STATE_DEFINITIONS) {
      const entry = block.states[definition.key];
      if (!entry) {
        stateSummary.missing += 1;
        problems.push(`设计确认预检：${id} 缺少状态「${definition.label}」`);
        continue;
      }
      if (entry.status === "na") {
        stateSummary.na += 1;
        naStates.push({ reqId: id, state: definition.label, raw: entry.raw, reason: entry.reason });
        continue;
      }
      if (entry.status === "pending") {
        stateSummary.pending += 1;
        pendingStates.push({ reqId: id, state: definition.label, raw: entry.raw });
        problems.push(
          entry.reasonMissing
            ? `设计确认预检：${id} 状态「${definition.label}」标注不适用但缺少理由`
            : `设计确认预检：${id} 状态「${definition.label}」待补充`,
        );
        continue;
      }
      stateSummary.covered += 1;
    }
  }

  const recordedDocId = parsedUed.upstreamDocId;
  const recordedRevision = parsedUed.upstreamRevision;
  const currentDocId = input.prdDocId ?? null;
  const currentRevision = typeof input.prdRevision === "number" ? input.prdRevision : null;
  let stale = false;
  let upstreamMessage: string | null = null;
  if (!parsedUed.hasUpstreamHeader || recordedRevision === null) {
    upstreamMessage = "设计确认预检：UED 缺少上游 PRD revision 记录";
    problems.push(upstreamMessage);
  } else if (currentDocId && recordedDocId && recordedDocId !== currentDocId) {
    stale = true;
    upstreamMessage = "设计确认预检：上游 PRD 文档已变更，请基于当前 PRD 重新生成 UED";
    problems.push(upstreamMessage);
  } else if (currentRevision !== null && recordedRevision !== currentRevision) {
    stale = true;
    upstreamMessage = `设计确认预检：上游 PRD 已变更（UED 依据 revision ${recordedRevision}，PRD 当前 revision ${currentRevision}），请重新生成或对比差异`;
    problems.push(upstreamMessage);
  }

  return {
    prdReqCount: prdSpec.requirements.length,
    uedReqCount: parsedUed.blocks.length,
    coveredReqCount: prdIds.length - missingReqIds.length,
    missingReqIds,
    extraReqIds,
    fieldMismatches,
    interactionMismatches,
    stateSummary,
    pendingStates,
    naStates,
    upstream: {
      recordedDocId,
      recordedRevision,
      currentDocId,
      currentRevision,
      stale,
      message: upstreamMessage,
    },
    problems,
    risks,
  };
}

export interface UedDiffSummary {
  previousAvailable: boolean;
  added: string[];
  removed: string[];
  changed: string[];
  stateChanges: string[];
  summary: string;
}

function blockSignature(block: UedReqBlock): string {
  return block.rawLines.join("\n");
}

/** Diff summary between two UED documents by REQ block. */
export function diffUedDocuments(
  previous: string | null | undefined,
  current: string,
): UedDiffSummary {
  if (previous === null || previous === undefined) {
    return {
      previousAvailable: false,
      added: [],
      removed: [],
      changed: [],
      stateChanges: [],
      summary: "首个版本，无上一版差异",
    };
  }
  const previousDoc = parseUedDocument(previous);
  const currentDoc = parseUedDocument(current);
  const previousById = new Map(previousDoc.blocks.map((block) => [block.id.toUpperCase(), block]));
  const currentById = new Map(currentDoc.blocks.map((block) => [block.id.toUpperCase(), block]));
  const added = currentDoc.blocks
    .filter((block) => !previousById.has(block.id.toUpperCase()))
    .map((block) => block.id);
  const removed = previousDoc.blocks
    .filter((block) => !currentById.has(block.id.toUpperCase()))
    .map((block) => block.id);
  const changed = currentDoc.blocks
    .filter((block) => {
      const before = previousById.get(block.id.toUpperCase());
      if (!before) return false;
      return blockSignature(before) !== blockSignature(block);
    })
    .map((block) => block.id);
  const stateChanges: string[] = [];
  for (const id of changed) {
    const before = previousById.get(id.toUpperCase())!;
    const after = currentById.get(id.toUpperCase())!;
    for (const definition of UED_STATE_DEFINITIONS) {
      const beforeRaw = before.states[definition.key]?.raw ?? "";
      const afterRaw = after.states[definition.key]?.raw ?? "";
      if (beforeRaw !== afterRaw) {
        stateChanges.push(`${id} ${definition.label}`);
      }
    }
  }
  const parts: string[] = [];
  if (added.length > 0) parts.push(`新增 ${added.join("、")}`);
  if (changed.length > 0) parts.push(`修改 ${changed.join("、")}`);
  if (removed.length > 0) parts.push(`删除 ${removed.join("、")}`);
  if (
    previousDoc.upstreamDocId !== currentDoc.upstreamDocId ||
    previousDoc.upstreamRevision !== currentDoc.upstreamRevision
  ) {
    parts.push(
      `上游 PRD revision ${previousDoc.upstreamRevision ?? "?"}→${currentDoc.upstreamRevision ?? "?"}`,
    );
  }
  return {
    previousAvailable: true,
    added,
    removed,
    changed,
    stateChanges,
    summary: parts.length > 0 ? parts.join("；") : "与上一版一致",
  };
}

const FEEDBACK_STATE_PATTERN = /(空状态|空态|空|加载中|加载|正常|异常|边界)/;

function feedbackStateKey(feedback: string): UedStateKey | null {
  const match = FEEDBACK_STATE_PATTERN.exec(feedback);
  if (!match) return null;
  return normalizeStateKey(match[1] ?? "");
}

function cleanFeedbackValue(feedback: string): string {
  const trimmed = feedback.trim();
  const withoutReq = trimmed.replace(/^REQ-\d+\s*(?:的\s*)?/i, "");
  const withoutState = withoutReq.replace(
    /^(?:正常|空状态|空态|空|加载中|加载|异常|边界)(?:状态)?\s*[：:，,\-—–]?\s*/,
    "",
  );
  return withoutState.trim() || trimmed;
}

/**
 * Produces a revised UED document from conversational feedback while keeping
 * every human-authored line: the feedback updates/adds one state line on the
 * referenced REQ block (or appends a note to it). No existing content is
 * overwritten unless the same state line is explicitly revised.
 */
export function reviseUedFromFeedback(content: string, feedback: string): {
  content: string;
  changed: boolean;
  targetReqId: string | null;
  revisedState: UedStateKey | null;
} {
  const text = feedback.trim();
  if (!text) {
    return { content, changed: false, targetReqId: null, revisedState: null };
  }
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const headingIndexes: number[] = [];
  lines.forEach((line, index) => {
    if (REQ_HEADING.test(line.trim())) headingIndexes.push(index);
  });
  if (headingIndexes.length === 0) {
    return { content, changed: false, targetReqId: null, revisedState: null };
  }

  const explicitReq = /REQ-\d+/i.exec(text)?.[0]?.toUpperCase() ?? null;
  let targetStart = -1;
  let targetId: string | null = null;
  for (let cursor = 0; cursor < headingIndexes.length; cursor += 1) {
    const start = headingIndexes[cursor]!;
    const match = REQ_HEADING.exec(lines[start]!.trim());
    const id = (match?.[1] ?? "").toUpperCase();
    if (explicitReq && id !== explicitReq) continue;
    targetStart = start;
    targetId = id;
    break;
  }
  if (targetStart < 0 || !targetId) {
    return { content, changed: false, targetReqId: null, revisedState: null };
  }
  const nextHeading = headingIndexes.find((index) => index > targetStart);
  const blockEnd = nextHeading === undefined ? lines.length : nextHeading;
  const stateKey = feedbackStateKey(text);
  const value = cleanFeedbackValue(text);

  if (stateKey) {
    const label = stateLabel(stateKey);
    let stateLineIndex = -1;
    for (let index = targetStart + 1; index < blockEnd; index += 1) {
      const match = STATE_LINE.exec(lines[index] ?? "");
      if (!match) continue;
      if (normalizeStateKey(match[1] ?? "") === stateKey) {
        stateLineIndex = index;
        break;
      }
    }
    if (stateLineIndex >= 0) {
      const indent = /^(\s*)/.exec(lines[stateLineIndex] ?? "")?.[1] ?? "  ";
      lines[stateLineIndex] = `${indent}- ${label}：${value}`;
      return {
        content: lines.join("\n"),
        changed: true,
        targetReqId: targetId,
        revisedState: stateKey,
      };
    }
    let coverageLineIndex = -1;
    for (let index = targetStart + 1; index < blockEnd; index += 1) {
      if (/^\s*[-*+]\s*状态覆盖\s*[：:]/.test(lines[index] ?? "")) {
        coverageLineIndex = index;
        break;
      }
    }
    if (coverageLineIndex >= 0) {
      let insertAt = coverageLineIndex + 1;
      while (insertAt < blockEnd && /^\s*[-*+]\s/.test(lines[insertAt] ?? "")) insertAt += 1;
      lines.splice(insertAt, 0, `  - ${label}：${value}`);
      return {
        content: lines.join("\n"),
        changed: true,
        targetReqId: targetId,
        revisedState: stateKey,
      };
    }
    lines.splice(blockEnd, 0, "- 状态覆盖：", `  - ${label}：${value}`);
    return {
      content: lines.join("\n"),
      changed: true,
      targetReqId: targetId,
      revisedState: stateKey,
    };
  }

  let insertAt = blockEnd;
  while (insertAt > targetStart + 1 && lines[insertAt - 1]?.trim() === "") insertAt -= 1;
  lines.splice(insertAt, 0, `- 补充：${value}`);
  return {
    content: lines.join("\n"),
    changed: true,
    targetReqId: targetId,
    revisedState: null,
  };
}

/** Human-readable label for a coverage section of the G4 card. */
export function uedStateLabel(key: UedStateKey): string {
  return stateLabel(key);
}
