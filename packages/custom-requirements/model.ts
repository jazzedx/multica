import type {
  Issue,
  IssuePriority,
  IssueProperty,
  IssuePropertyValues,
  Label,
} from "@multica/core/types";

/**
 * The requirement model's vocabulary. The server seeds the same names into
 * every workspace (`server/internal/custom/requirementmgmt`), so a workspace
 * that was never seeded simply resolves nothing here and the wizard says so.
 */
export const REQUIREMENT_LABEL_NAME = "需求";
export const SOURCE_LABEL_PREFIX = "来源:";
export const POOL_FOLDER_TITLE = "需求池";
export const PRD_FOLDER_TITLE = "PRD";
export const RESEARCH_FOLDER_TITLE = "调研";
export const TYPE_PROPERTY_NAME = "类型";
export const SOURCE_PROPERTY_NAME = "来源";
export const TARGET_VERSION_PROPERTY_NAME = "目标版本";
export const REQUIREMENT_TYPE_PROPERTY_NAME = "需求类型";
export const START_PHASE_PROPERTY_NAME = "起始阶段";
export const REQUIREMENT_LEVEL_PROPERTY_NAME = "需求层级";
/** VTX-351: requirement-layer state and confirmer, seeded on the requirement pool. */
export const REQUIREMENT_STATE_PROPERTY_NAME = "需求状态";
export const CONFIRMER_PROPERTY_NAME = "确认人";

/** VTX-351: the requirement-layer state machine (independent of the workflow status). */
export const REQUIREMENT_STATES = ["候选", "待确认", "已确认", "已排期", "已实现", "已拒绝"] as const;
export type RequirementState = (typeof REQUIREMENT_STATES)[number];
export const CONFIRMER_ROLES = ["客户", "内部"] as const;
export type ConfirmerRole = (typeof CONFIRMER_ROLES)[number];
/** A requirement without a stored state is a candidate. */
export const DEFAULT_REQUIREMENT_STATE: RequirementState = "候选";
export const REQUIREMENT_TYPE_OPTION_NAME = "需求";
/** A requirement waits in the backlog until it is planned. */
export const POOL_STATUS = "backlog";

/** MULT-149: requirement hierarchy persisted on the seeded 需求层级 property. */
export const REQUIREMENT_LEVELS = ["L0", "L1", "L2"] as const;
export type RequirementLevel = (typeof REQUIREMENT_LEVELS)[number];
export const REQUIREMENT_LEVEL_LABELS: Readonly<Record<RequirementLevel, string>> = {
  L0: "L0 包需求",
  L1: "L1 Feature/Story",
  L2: "L2 Task",
};

/** Reads the hierarchy level out of an option name ("L0 包需求" → "L0"). */
export function requirementLevelOfName(name: string): RequirementLevel | null {
  const trimmed = name.trim();
  for (const level of REQUIREMENT_LEVELS) {
    if (trimmed === level || trimmed.startsWith(`${level} `)) return level;
  }
  return null;
}

/** MULT-92: the requirement kind, persisted on the seeded 需求类型 property. */
export const REQUIREMENT_TYPES = ["标准", "轻量"] as const;
export type RequirementType = (typeof REQUIREMENT_TYPES)[number];
export const DEFAULT_REQUIREMENT_TYPE: RequirementType = "标准";

/** MULT-92: where a requirement enters the five stages; 轻量 always starts at 研发 by default. */
export const REQUIREMENT_START_PHASES = ["调研", "分析", "研发"] as const;
export type RequirementStartPhase = (typeof REQUIREMENT_START_PHASES)[number];
export const DEFAULT_START_PHASE: Readonly<Record<RequirementType, RequirementStartPhase>> = {
  标准: "调研",
  轻量: "研发",
};

/** MULT-92: the fixed heading a requirement body keeps its provenance under. */
export const SOURCE_TRACE_HEADING = "## 来源追溯";

export const REQUIREMENT_SOURCES = ["客户", "内部", "用户反馈", "工单", "其他"] as const;
export type RequirementSource = (typeof REQUIREMENT_SOURCES)[number];

export interface RequirementDraft {
  title: string;
  priority: IssuePriority;
  source: RequirementSource;
  /** Empty when the requirement has no version yet. */
  targetVersion: string;
  /** Empty when the requirement has no research doc yet. */
  researchTitle: string;
}

export function sourceLabelName(source: RequirementSource): string {
  return `${SOURCE_LABEL_PREFIX}${source}`;
}

export function prdDocTitle(draft: RequirementDraft): string {
  return `${draft.title} PRD`;
}

export function researchDocTitle(draft: RequirementDraft): string {
  return draft.researchTitle.trim() || `${draft.title} 调研`;
}

function docMention(title: string, docId: string): string {
  return `[${title}](mention://doc/${docId})`;
}

function issueMention(identifier: string): string {
  return `[${identifier}](mention://issue/${identifier})`;
}

/**
 * The research doc keeps the raw evidence and points at the PRD it supports.
 * The link slot stays empty until the PRD exists, so a requirement can start
 * from research alone.
 */
export function researchDocContent(
  draft: RequirementDraft,
  prdTitle: string,
  prdDocId: string | null,
): string {
  return `# ${researchDocTitle(draft)} 原始调研记录

- 来源：${draft.source}
- 时间：
- 样本或范围：
- 原始链接：
- 支撑的 PRD：${prdDocId ? docMention(prdTitle, prdDocId) : "待补充"}

## 原始摘录

## 关键发现

## 结论摘要

## 可信度与局限
`;
}

/**
 * The PRD is the requirement's narrative source of truth. It links back to the
 * research doc and forward to the requirement issue; status and priority stay
 * out of the body because the issue carries them.
 */
export function prdDocContent(
  draft: RequirementDraft,
  researchDocId: string | null,
  issueIdentifier: string | null,
): string {
  const issue = issueIdentifier ? issueMention(issueIdentifier) : "待创建";
  return `# ${draft.title} PRD

- 需求项：${issue}
- 依据（原始调研）：${researchDocId ? docMention(researchDocTitle(draft), researchDocId) : "暂无"}

## 背景与目标

## 用户场景

## 范围

- In scope：
- Out of scope：

## 验收标准

- [ ] 标准 1
- [ ] 标准 2

## 关联需求项

${issue}

## 决策记录

## 变更历史
`;
}

export interface RequirementSourceTraceInput {
  source?: RequirementSource;
  /** Material docs (`MAT-NNN` / mention links). */
  materials?: readonly string[];
  /** Knowledge entries (`BP/BR/TM/RL/PN/OQ-NNN`). */
  knowledge?: readonly string[];
  /** Registered stage docs (PRD/UED/4A/contract). */
  stageDocs?: readonly string[];
  /** External feedback, free text or link. */
  feedback?: string;
  /** Who entered the requirement directly in the dev workbench. */
  directInputBy?: string;
  note?: string;
}

function traceValue(values: readonly string[] | undefined): string | null {
  const cleaned = (values ?? []).map((value) => value.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned.join("、") : null;
}

/**
 * The fixed `## 来源追溯` section (MULT-92). Provenance is a Markdown
 * convention, not a metadata table: material/knowledge IDs and doc links are
 * written as stable IDs or mention links.
 */
export function sourceTraceSection(input: RequirementSourceTraceInput): string {
  const lines = [SOURCE_TRACE_HEADING, "", `- 来源：${input.source ?? "内部"}`];
  const materials = traceValue(input.materials);
  const knowledge = traceValue(input.knowledge);
  const stageDocs = traceValue(input.stageDocs);
  if (materials) lines.push(`- 素材：${materials}`);
  if (knowledge) lines.push(`- 知识条目：${knowledge}`);
  if (stageDocs) lines.push(`- 阶段文档：${stageDocs}`);
  if (input.feedback?.trim()) lines.push(`- 外部反馈：${input.feedback.trim()}`);
  if (input.directInputBy?.trim()) {
    lines.push(`- 工程师直接输入：${input.directInputBy.trim()}`);
  }
  if (input.note?.trim()) lines.push(`- 备注：${input.note.trim()}`);
  return lines.join("\n");
}

/** Splices the source-trace section into a requirement body, replacing an old one. */
export function withSourceTrace(
  description: string | null | undefined,
  input: RequirementSourceTraceInput,
): string {
  const body = (description ?? "").replace(/\r\n?/g, "\n").trim();
  const lines = body.split("\n");
  const start = lines.findIndex((line) => line.trim() === SOURCE_TRACE_HEADING);
  let withoutTrace = body;
  if (start >= 0) {
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      if (/^##\s/.test(lines[index]!.trim())) {
        end = index;
        break;
      }
    }
    withoutTrace = [...lines.slice(0, start), ...lines.slice(end)].join("\n").trim();
  }
  const section = sourceTraceSection(input);
  return withoutTrace ? `${withoutTrace}\n\n${section}` : section;
}

export interface RequirementSourceTrace {
  present: boolean;
  source: string | null;
  materials: string[];
  knowledge: string[];
  /** Normalized material references parsed from `- 素材：`, aligned with Go `ParseTraceRefs`. */
  materialRefs?: TraceRef[];
  /** Normalized knowledge references parsed from `- 知识条目：`. */
  knowledgeRefs?: TraceRef[];
  stageDocs: string[];
  feedback: string | null;
  directInputBy: string | null;
  note: string | null;
}

export interface TraceRef {
  /** Canonical id (uppercase; `#p-NN` stripped for materials); raw text when no id is recognizable. */
  id: string;
  /** Original list item text, used for gap diagnostics. */
  label: string;
  /** Doc UUID from a mention link, empty when absent. */
  docId: string;
}

const TRACE_MENTION = /\[([^\]]*)\]\(mention:\/\/doc\/([^)\s]+)\)/;
const TRACE_MATERIAL_REF = /\bMAT-\d{3,}(?:#p-\d{2,})?\b/i;
const TRACE_KNOWLEDGE_REF = /\b(?:BP|BR|TM|RL|PN|OQ)-\d{3,}\b/i;

type TraceRefKind = "material" | "knowledge";

function canonicalTraceRefID(label: string, kind?: TraceRefKind): string {
  if (kind !== "knowledge") {
    const material = TRACE_MATERIAL_REF.exec(label);
    if (material) return material[0].replace(/#p-\d{2,}$/i, "").toUpperCase();
  }
  if (kind !== "material") {
    const knowledge = TRACE_KNOWLEDGE_REF.exec(label);
    if (knowledge) return knowledge[0].toUpperCase();
  }
  return "";
}

function parseTraceRefsFor(value: string, kind?: TraceRefKind): TraceRef[] {
  const refs: TraceRef[] = [];
  const seen = new Set<string>();
  for (const part of value.split(/[、,，]/)) {
    const label = part.trim();
    if (!label) continue;
    const mention = TRACE_MENTION.exec(label);
    const docId = mention?.[2]?.trim() ?? "";
    const id = canonicalTraceRefID(label, kind) || label;
    const key = label.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ id, label, docId });
  }
  return refs;
}

/**
 * Parses a 来源追溯 list item list into normalized references, mirroring the
 * Go `requirementmgmt.ParseTraceRefs` rules (bare id, `MAT-NNN#p-NN`, mention
 * link, parenthesized description).
 */
export function parseTraceRefs(value: string): TraceRef[] {
  return parseTraceRefsFor(value);
}

function uniqueTraceRefIDs(refs: readonly TraceRef[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = ref.id.toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    ids.push(ref.id);
  }
  return ids;
}

function splitTraceList(value: string): string[] {
  return value
    .split(/[、,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Reads the `## 来源追溯` section; an absent section reports `present: false`. */
export function parseSourceTrace(description: string | null | undefined): RequirementSourceTrace {
  const trace: RequirementSourceTrace = {
    present: false,
    source: null,
    materials: [],
    knowledge: [],
    materialRefs: [],
    knowledgeRefs: [],
    stageDocs: [],
    feedback: null,
    directInputBy: null,
    note: null,
  };
  const text = (description ?? "").replace(/\r\n?/g, "\n");
  let inSection = false;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!inSection) {
      if (line === SOURCE_TRACE_HEADING) {
        inSection = true;
        trace.present = true;
      }
      continue;
    }
    if (/^#{1,2}\s/.test(line) && line !== SOURCE_TRACE_HEADING) break;
    const match = /^[-*]\s*([^：:]+)[：:]\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = (match[1] ?? "").trim();
    const value = (match[2] ?? "").trim();
    if (!value) continue;
    switch (key) {
      case "来源":
        trace.source = value;
        break;
      case "素材": {
        const refs = parseTraceRefsFor(value, "material");
        trace.materialRefs = refs;
        trace.materials = uniqueTraceRefIDs(refs);
        break;
      }
      case "知识条目": {
        const refs = parseTraceRefsFor(value, "knowledge");
        trace.knowledgeRefs = refs;
        trace.knowledge = uniqueTraceRefIDs(refs);
        break;
      }
      case "阶段文档":
        trace.stageDocs = splitTraceList(value);
        break;
      case "外部反馈":
        trace.feedback = value;
        break;
      case "工程师直接输入":
        trace.directInputBy = value;
        break;
      case "备注":
        trace.note = value;
        break;
    }
  }
  return trace;
}

export function requirementDescription(
  draft: RequirementDraft,
  prdTitle: string,
  prdDocId: string,
  trace?: RequirementSourceTraceInput,
): string {
  const lines = [`PRD：${docMention(prdTitle, prdDocId)}`, `来源：${draft.source}`];
  if (draft.targetVersion.trim()) lines.push(`目标版本：${draft.targetVersion.trim()}`);
  if (trace) return `${lines.join("\n")}\n\n${sourceTraceSection({ source: draft.source, ...trace })}`;
  return lines.join("\n");
}

export interface RequirementLabelIds {
  requirement?: string;
  source?: string;
}

/** Ids of the labels a requirement item carries; undefined when not seeded. */
export function resolveRequirementLabels(
  labels: readonly Label[],
  source: RequirementSource,
): RequirementLabelIds {
  const wanted = sourceLabelName(source);
  return {
    requirement: labels.find((l) => l.name === REQUIREMENT_LABEL_NAME)?.id,
    source: labels.find((l) => l.name === wanted)?.id,
  };
}

export interface RequirementPropertyIds {
  typePropertyId?: string;
  typeOptionId?: string;
  sourcePropertyId?: string;
  sourceOptionId?: string;
  targetVersionPropertyId?: string;
  requirementTypePropertyId?: string;
  requirementTypeOptionIds?: Partial<Record<RequirementType, string>>;
  startPhasePropertyId?: string;
  startPhaseOptionIds?: Partial<Record<RequirementStartPhase, string>>;
  levelPropertyId?: string;
  levelOptionIds?: Partial<Record<RequirementLevel, string>>;
  requirementStatePropertyId?: string;
  requirementStateOptionIds?: Partial<Record<RequirementState, string>>;
  confirmerPropertyId?: string;
  confirmerOptionIds?: Partial<Record<ConfirmerRole, string>>;
}

function optionIdOf(definition: IssueProperty | undefined, optionName: string): string | undefined {
  return definition?.config?.options?.find((option) => option.name === optionName)?.id;
}

function optionIdsOf<T extends string>(
  definition: IssueProperty | undefined,
  names: readonly T[],
): Partial<Record<T, string>> | undefined {
  if (!definition) return undefined;
  const ids: Partial<Record<T, string>> = {};
  for (const name of names) {
    const id = optionIdOf(definition, name);
    if (id) ids[name] = id;
  }
  return Object.keys(ids).length > 0 ? ids : undefined;
}

function levelOptionIdsOf(
  definition: IssueProperty | undefined,
): Partial<Record<RequirementLevel, string>> | undefined {
  if (!definition) return undefined;
  const ids: Partial<Record<RequirementLevel, string>> = {};
  for (const option of definition.config?.options ?? []) {
    const level = requirementLevelOfName(option.name);
    if (level && !ids[level]) ids[level] = option.id;
  }
  return Object.keys(ids).length > 0 ? ids : undefined;
}

/** Ids of the seeded property definitions and the options a requirement uses. */
export function resolveRequirementProperties(
  definitions: readonly IssueProperty[],
  source: RequirementSource,
): RequirementPropertyIds {
  const type = definitions.find((d) => d.name === TYPE_PROPERTY_NAME);
  const sourceDefinition = definitions.find((d) => d.name === SOURCE_PROPERTY_NAME);
  const version = definitions.find((d) => d.name === TARGET_VERSION_PROPERTY_NAME);
  const requirementType = definitions.find((d) => d.name === REQUIREMENT_TYPE_PROPERTY_NAME);
  const startPhase = definitions.find((d) => d.name === START_PHASE_PROPERTY_NAME);
  const level = definitions.find((d) => d.name === REQUIREMENT_LEVEL_PROPERTY_NAME);
  const requirementState = definitions.find((d) => d.name === REQUIREMENT_STATE_PROPERTY_NAME);
  const confirmer = definitions.find((d) => d.name === CONFIRMER_PROPERTY_NAME);
  return {
    typePropertyId: type?.id,
    typeOptionId: optionIdOf(type, REQUIREMENT_TYPE_OPTION_NAME),
    sourcePropertyId: sourceDefinition?.id,
    sourceOptionId: optionIdOf(sourceDefinition, source),
    targetVersionPropertyId: version?.id,
    requirementTypePropertyId: requirementType?.id,
    requirementTypeOptionIds: optionIdsOf(requirementType, REQUIREMENT_TYPES),
    startPhasePropertyId: startPhase?.id,
    startPhaseOptionIds: optionIdsOf(startPhase, REQUIREMENT_START_PHASES),
    levelPropertyId: level?.id,
    levelOptionIds: levelOptionIdsOf(level),
    requirementStatePropertyId: requirementState?.id,
    requirementStateOptionIds: optionIdsOf(requirementState, REQUIREMENT_STATES),
    confirmerPropertyId: confirmer?.id,
    confirmerOptionIds: optionIdsOf(confirmer, CONFIRMER_ROLES),
  };
}

export interface RequirementPropertyValueOptions {
  requirementType?: RequirementType;
  startPhase?: RequirementStartPhase;
  level?: RequirementLevel;
  /** Requirement-layer state; defaults to 候选 when the workspace seeded it. */
  requirementState?: RequirementState;
  /** Confirmer role; omitted unless chosen. */
  confirmer?: ConfirmerRole;
}

/**
 * Property values for the issue create, omitting what the workspace lacks.
 * `需求类型` defaults to 标准; `起始阶段` defaults to the requirement type's
 * start (轻量 → 研发, 标准 → 调研).
 */
export function requirementPropertyValues(
  ids: RequirementPropertyIds,
  targetVersion: string,
  options: RequirementPropertyValueOptions = {},
): IssuePropertyValues {
  const values: IssuePropertyValues = {};
  if (ids.typePropertyId && ids.typeOptionId) values[ids.typePropertyId] = ids.typeOptionId;
  if (ids.sourcePropertyId && ids.sourceOptionId) values[ids.sourcePropertyId] = ids.sourceOptionId;
  if (ids.targetVersionPropertyId && targetVersion.trim()) {
    values[ids.targetVersionPropertyId] = targetVersion.trim();
  }
  const requirementType = options.requirementType ?? DEFAULT_REQUIREMENT_TYPE;
  const typeOption = ids.requirementTypeOptionIds?.[requirementType];
  if (ids.requirementTypePropertyId && typeOption) {
    values[ids.requirementTypePropertyId] = typeOption;
  }
  const startPhase = options.startPhase ?? DEFAULT_START_PHASE[requirementType];
  const phaseOption = ids.startPhaseOptionIds?.[startPhase];
  if (ids.startPhasePropertyId && phaseOption) {
    values[ids.startPhasePropertyId] = phaseOption;
  }
  const levelOption = options.level ? ids.levelOptionIds?.[options.level] : undefined;
  if (ids.levelPropertyId && levelOption) {
    values[ids.levelPropertyId] = levelOption;
  }
  const requirementState = options.requirementState ?? DEFAULT_REQUIREMENT_STATE;
  const stateOption = ids.requirementStateOptionIds?.[requirementState];
  if (ids.requirementStatePropertyId && stateOption) {
    values[ids.requirementStatePropertyId] = stateOption;
  }
  const confirmerOption = options.confirmer
    ? ids.confirmerOptionIds?.[options.confirmer]
    : undefined;
  if (ids.confirmerPropertyId && confirmerOption) {
    values[ids.confirmerPropertyId] = confirmerOption;
  }
  return values;
}

export interface RequirementMeta {
  requirementType: RequirementType;
  startPhase: RequirementStartPhase;
  /** 需求层级 from the issue properties; null when unset or unrecognised. */
  level: RequirementLevel | null;
  /** Whether the issue already carries a stored 需求类型 value. */
  hasRequirementTypeValue: boolean;
  /** Whether the issue already carries a stored 起始阶段 value. */
  hasStartPhaseValue: boolean;
  /** Whether the issue already carries a stored 需求层级 value. */
  hasLevelValue: boolean;
}

function selectOptionName(
  definition: IssueProperty | undefined,
  value: unknown,
  allowed: readonly string[],
): string | null {
  if (!definition || typeof value !== "string") return null;
  const option = definition.config?.options?.find(
    (candidate) => candidate.id === value || candidate.name === value,
  );
  const name = option?.name ?? value;
  return allowed.includes(name) ? name : null;
}

/**
 * Reads `需求类型` / `起始阶段` off an issue's property bag. Missing or
 * unrecognised values fall back to the MULT-92 defaults (标准, and 标准→调研 /
 * 轻量→研发) so an unbackfilled row still derives a sensible lifecycle.
 */
export function requirementMetaFromIssue(
  issue: Pick<Issue, "properties">,
  definitions: readonly IssueProperty[],
): RequirementMeta {
  const typeDefinition = definitions.find((d) => d.name === REQUIREMENT_TYPE_PROPERTY_NAME);
  const phaseDefinition = definitions.find((d) => d.name === START_PHASE_PROPERTY_NAME);
  const levelDefinition = definitions.find((d) => d.name === REQUIREMENT_LEVEL_PROPERTY_NAME);
  const rawType = typeDefinition ? issue.properties?.[typeDefinition.id] : undefined;
  const rawPhase = phaseDefinition ? issue.properties?.[phaseDefinition.id] : undefined;
  const rawLevel = levelDefinition ? issue.properties?.[levelDefinition.id] : undefined;
  const storedType = selectOptionName(typeDefinition, rawType, REQUIREMENT_TYPES);
  const storedPhase = selectOptionName(phaseDefinition, rawPhase, REQUIREMENT_START_PHASES);
  const storedLevel = requirementLevelFromValue(levelDefinition, rawLevel);
  const requirementType = (storedType as RequirementType | null) ?? DEFAULT_REQUIREMENT_TYPE;
  const startPhase =
    (storedPhase as RequirementStartPhase | null) ?? DEFAULT_START_PHASE[requirementType];
  return {
    requirementType,
    startPhase,
    level: storedLevel,
    hasRequirementTypeValue: storedType !== null,
    hasStartPhaseValue: storedPhase !== null,
    hasLevelValue: storedLevel !== null,
  };
}

function requirementLevelFromValue(
  definition: IssueProperty | undefined,
  value: unknown,
): RequirementLevel | null {
  if (!definition || typeof value !== "string") return null;
  const option = definition.config?.options?.find(
    (candidate) => candidate.id === value || candidate.name === value,
  );
  return requirementLevelOfName(option?.name ?? value);
}

/** Direct input from the dev workbench: 内部 + a source-trace section naming the inputter. */
export interface DirectInputDraft {
  title: string;
  description?: string;
  requirementType?: RequirementType;
  startPhase?: RequirementStartPhase;
  targetVersion?: string;
  operatorName?: string;
}

export interface NormalizedDirectInput {
  requirementType: RequirementType;
  startPhase: RequirementStartPhase;
  source: RequirementSource;
  description: string;
}

export function normalizeDirectInput(draft: DirectInputDraft): NormalizedDirectInput {
  const requirementType = draft.requirementType ?? "轻量";
  const startPhase = draft.startPhase ?? DEFAULT_START_PHASE[requirementType];
  const body = draft.description?.trim();
  const trace = sourceTraceSection({
    source: "内部",
    directInputBy: draft.operatorName?.trim() || "工程师直接输入",
    ...(draft.targetVersion?.trim() ? { note: `目标版本：${draft.targetVersion.trim()}` } : {}),
  });
  return {
    requirementType,
    startPhase,
    source: "内部",
    description: body ? `${body}\n\n${trace}` : trace,
  };
}

export interface SubIssueCoverage {
  total: number;
  done: number;
  ratio: number;
}

function isDone(issue: Pick<Issue, "status" | "status_category">): boolean {
  // The server's category wins: a custom status key means nothing on its own.
  if (issue.status_category) return issue.status_category === "done";
  return issue.status === "done";
}

/**
 * 完成度 = 已完成 / 全部。覆盖率校验不再用它判定覆盖，只用它表示实现任务的
 * 完成进度（MULT-47）。
 */
export function subIssueCoverage(children: readonly Issue[]): SubIssueCoverage {
  const done = children.filter(isDone).length;
  return {
    total: children.length,
    done,
    ratio: children.length === 0 ? 0 : done / children.length,
  };
}

export interface AcceptanceCriterion {
  text: string;
  checked: boolean;
  /** Issue ids or identifiers the criterion mentions. */
  refs: string[];
}

const ACCEPTANCE_HEADING = /^#{1,6}\s*验收标准\s*$/;
const HEADING = /^#{1,6}\s/;
const CHECKLIST_ITEM = /^\s*[-*]\s*\[( |x|X)\]\s*(.*)$/;
const ISSUE_MENTION = /mention:\/\/issue\/([^)\s]+)/g;

function refsIn(text: string): string[] {
  const refs: string[] = [];
  for (const match of text.matchAll(ISSUE_MENTION)) {
    if (match[1]) refs.push(match[1]);
  }
  return refs;
}

/**
 * The checklist under the PRD's 验收标准 heading, with the issues each
 * criterion mentions. A criterion without a mention is not covered, which is
 * what the coverage panel reports.
 */
export function parseAcceptanceCriteria(prdContent: string): AcceptanceCriterion[] {
  const criteria: AcceptanceCriterion[] = [];
  let inSection = false;
  for (const line of prdContent.split(/\r?\n/)) {
    if (ACCEPTANCE_HEADING.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && HEADING.test(line)) break;
    if (!inSection) continue;
    const item = CHECKLIST_ITEM.exec(line);
    if (!item) continue;
    const body = item[2] ?? "";
    criteria.push({
      text: body.replace(ISSUE_MENTION, "").replace(/\[[^\]]*\]\(\s*\)/g, "").trim(),
      checked: (item[1] ?? " ").toLowerCase() === "x",
      refs: refsIn(body),
    });
  }
  return criteria;
}

export interface AcceptanceCoverageItem extends AcceptanceCriterion {
  /** The second-level requirement items this criterion mentions. */
  requirements: Issue[];
  /** At least one mentioned requirement item exists under this requirement. */
  covered: boolean;
  /** Every mentioned requirement item is done. */
  done: boolean;
}

function matchesRef(issue: Issue, ref: string): boolean {
  return issue.id === ref || issue.identifier.toLowerCase() === ref.toLowerCase();
}

/**
 * 验收标准的覆盖判定只认二级产品需求 item（特性的子 Issue）：每条标准至少要被
 * 一个二级需求 mention 才算覆盖，实现任务不参与判定（MULT-47）。
 */
export function acceptanceCoverage(
  criteria: readonly AcceptanceCriterion[],
  requirements: readonly Issue[],
): AcceptanceCoverageItem[] {
  return criteria.map((criterion) => {
    const matched = criterion.refs
      .map((ref) => requirements.find((requirement) => matchesRef(requirement, ref)))
      .filter((requirement): requirement is Issue => !!requirement);
    return {
      ...criterion,
      requirements: matched,
      covered: matched.length > 0,
      done: matched.length > 0 && matched.every(isDone),
    };
  });
}

export interface RequirementCoverageItem {
  /** A second-level product requirement under the requirement being viewed. */
  issue: Issue;
  /** Acceptance criteria that mention this requirement item. */
  criteria: string[];
  /** At least one acceptance criterion mentions this requirement item. */
  covered: boolean;
}

/**
 * 从需求 item 一侧看覆盖：每个二级需求是否被某条验收标准 mention。未被任何
 * 标准覆盖的 item 会在面板里单独列出，并链接回该 item，便于定位补齐（MULT-47）。
 */
export function requirementCoverage(
  criteria: readonly AcceptanceCriterion[],
  requirements: readonly Issue[],
): RequirementCoverageItem[] {
  return requirements.map((issue) => {
    const matched = criteria
      .filter((criterion) => criterion.refs.some((ref) => matchesRef(issue, ref)))
      .map((criterion) => criterion.text);
    return { issue, criteria: matched, covered: matched.length > 0 };
  });
}

export interface CoverageReport {
  /** Coverage of each acceptance criterion by requirement items. */
  criteria: AcceptanceCoverageItem[];
  /** Coverage of each requirement item by acceptance criteria. */
  requirements: RequirementCoverageItem[];
  /** Task completion; tasks never decide coverage (MULT-47). */
  tasks: SubIssueCoverage;
}

export function coverageReport(
  criteria: readonly AcceptanceCriterion[],
  requirements: readonly Issue[],
  tasks: readonly Issue[],
): CoverageReport {
  return {
    criteria: acceptanceCoverage(criteria, requirements),
    requirements: requirementCoverage(criteria, requirements),
    tasks: subIssueCoverage(tasks),
  };
}

const DOC_MENTION = /mention:\/\/doc\/([^)\s]+)/;

/** The PRD doc an issue description links to, or null when it links none. */
export function prdDocIdOf(text: string | null | undefined): string | null {
  if (!text) return null;
  return DOC_MENTION.exec(text)?.[1] ?? null;
}

const DOC_MENTION_LINK = /\[([^\]]*)\]\(mention:\/\/doc\/([^)\s]+)\)/;

export interface DocRef {
  id: string;
  title: string;
}

/** The first doc a text links to, or null when it links none. */
export function firstDocMention(text: string | null | undefined): DocRef | null {
  if (!text) return null;
  const match = DOC_MENTION_LINK.exec(text);
  return match ? { id: match[2]!, title: match[1]! } : null;
}

/** A first-level product feature, as the requirement tree reads it. */
export interface FeatureListItem {
  id: string;
  identifier: string;
  title: string;
  parent_issue_id: string | null;
}

/**
 * What keeps a feature list from being usable: it must exist and be exactly
 * one level under the requirement. Second-level requirements and tasks belong
 * to the later split, not under a feature here.
 */
export function featureListProblems(
  children: readonly FeatureListItem[],
  rootIssueId: string,
): string[] {
  if (children.length === 0) return ["特性清单为空：请先创建一级特性子 Issue"];
  const problems: string[] = [];
  const ids = new Set(children.map((child) => child.id));
  for (const child of children) {
    const parent = child.parent_issue_id;
    if (parent && ids.has(parent)) {
      problems.push(`${child.identifier} 挂在另一特性下：特性清单只能有一级`);
    } else if (parent && parent !== rootIssueId) {
      problems.push(`${child.identifier} 未挂在根需求项下`);
    }
  }
  return problems;
}

/** A second-level product requirement, as the split reads it. */
export interface RequirementListItem {
  id: string;
  identifier: string;
  title: string;
  parent_issue_id: string | null;
}

/**
 * What keeps the requirement split from being usable: every second-level
 * product requirement must hang under a first-level feature, and every feature
 * must have at least one. A requirement parented to the root or to another
 * requirement is at the wrong level and would break the coverage check that
 * reads this level.
 */
export function requirementListProblems(
  features: readonly FeatureListItem[],
  requirements: readonly RequirementListItem[],
): string[] {
  if (features.length === 0) return ["特性清单为空：请先确认一级特性"];
  if (requirements.length === 0) return ["需求清单为空：请先把特性拆成二级需求"];
  const featureIds = new Set(features.map((feature) => feature.id));
  const requirementIds = new Set(requirements.map((requirement) => requirement.id));
  const problems: string[] = [];
  const featuresWithRequirements = new Set<string>();
  for (const requirement of requirements) {
    const parent = requirement.parent_issue_id;
    if (!parent) {
      problems.push(`${requirement.identifier} 没有父特性：二级需求必须挂在一级特性下`);
    } else if (requirementIds.has(parent)) {
      problems.push(`${requirement.identifier} 挂在另一需求下：二级需求只能挂在一级特性下`);
    } else if (!featureIds.has(parent)) {
      problems.push(`${requirement.identifier} 未挂在一级特性下`);
    } else {
      featuresWithRequirements.add(parent);
    }
  }
  for (const feature of features) {
    if (!featuresWithRequirements.has(feature.id)) {
      problems.push(`${feature.identifier} 还没有二级需求`);
    }
  }
  return problems;
}

/** A requirement item is an issue carrying the seeded 需求 label. */
export function isRequirementIssue(labels: readonly Label[] | undefined): boolean {
  return !!labels?.some((label) => label.name === REQUIREMENT_LABEL_NAME);
}
