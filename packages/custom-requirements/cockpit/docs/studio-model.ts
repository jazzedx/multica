import type { DocsCatalog, DocsKnowledgeEntry, DocsStageDoc } from "./model";

/**
 * Pure model for the Spec & UED Studio inside the docs workbench.
 *
 * Everything here derives from the project knowledge-base catalog and the
 * PRD/UED stage documents already stored in `03 阶段文档`: mounted business
 * assets (MOD/FLOW/RULE/CONST), structured PRD requirements (REQ-xxx), the
 * logic-level UED wireframe model, rule coverage and draft generation. No
 * new storage, endpoint or table is introduced.
 */

export type StudioAssetDomain = "mod" | "flow" | "rule" | "const";

export interface StudioAsset {
  id: string;
  domain: StudioAssetDomain;
  domainLabel: string;
  title: string;
  summary: string;
  status: string;
  locked: boolean;
  steps: readonly string[];
}

const ASSET_DOMAIN_BY_PREFIX: Readonly<
  Record<string, { domain: StudioAssetDomain; label: string }>
> = {
  BP: { domain: "flow", label: "流程" },
  BR: { domain: "rule", label: "规则" },
  TM: { domain: "mod", label: "模块" },
  RL: { domain: "mod", label: "模块" },
  PN: { domain: "const", label: "约束" },
};

const ID_TOKEN = /[A-Za-z]{2,5}-\d+/g;

/** Extracts business asset IDs (BR-001, BP-002, …) from free text. */
export function extractAssetIds(text: string): string[] {
  const matches = text.match(ID_TOKEN) ?? [];
  const result: string[] = [];
  for (const raw of matches) {
    const id = raw.toUpperCase();
    if (id.startsWith("REQ-")) continue;
    if (!result.includes(id)) result.push(id);
  }
  return result;
}

function splitStructuredLines(value: string): string[] {
  return value
    .replace(/\r\n?/g, "\n")
    .split(/\n+|→|->|=>/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function assetSummary(entry: DocsKnowledgeEntry): string {
  const parts = [
    entry.content.trim(),
    entry.condition.trim() ? `条件：${entry.condition.trim()}` : "",
    entry.action.trim() ? `动作：${entry.action.trim()}` : "",
    entry.exception.trim() ? `例外：${entry.exception.trim()}` : "",
    entry.flowSteps.trim() ? `步骤：${entry.flowSteps.trim()}` : "",
    entry.flowException.trim() ? `异常分支：${entry.flowException.trim()}` : "",
    entry.constraintCategory.trim()
      ? `约束：${entry.constraintCategory.trim()}${
          entry.constraintImpact.trim() ? `（${entry.constraintImpact.trim()}）` : ""
        }`
      : "",
  ].filter(Boolean);
  return parts.join("；");
}

/** Upstream project business assets referenced by the studio left rail. */
export function studioAssets(catalog: DocsCatalog | null): StudioAsset[] {
  if (!catalog) return [];
  const result: StudioAsset[] = [];
  for (const category of catalog.knowledge) {
    for (const entry of category.entries) {
      if (entry.status.trim() === "已废弃") continue;
      const prefix = (entry.id.split("-")[0] ?? category.prefix).toUpperCase();
      const meta = ASSET_DOMAIN_BY_PREFIX[prefix];
      if (!meta) continue;
      result.push({
        id: entry.id,
        domain: meta.domain,
        domainLabel: meta.label,
        title: entry.title,
        summary: assetSummary(entry),
        status: entry.status || "待确认",
        locked: entry.status === "已确认",
        steps: splitStructuredLines(entry.flowSteps),
      });
    }
  }
  return result;
}

/** ADR / contract stage docs shown under the archive tree. */
export function studioDecisionDocs(catalog: DocsCatalog | null): DocsStageDoc[] {
  if (!catalog) return [];
  return catalog.stageDocs.filter(
    (doc) => doc.category.trim() === "契约与决策" || doc.category.trim() === "4A 架构",
  );
}

/* -------------------------------------------------------------------------- */
/* Structured PRD spec                                                        */
/* -------------------------------------------------------------------------- */

export interface SpecField {
  name: string;
  control: string;
  validation: string;
  ruleRefs: readonly string[];
}

export interface SpecRequirement {
  id: string;
  title: string;
  priority: string;
  ruleRefs: readonly string[];
  description: string;
  fields: readonly SpecField[];
  interactions: readonly string[];
  acceptance: readonly string[];
}

export interface PrdSpec {
  preamble: string;
  requirements: readonly SpecRequirement[];
}

const REQ_HEADING = /^#{2,6}\s+((?:REQ|SPEC)-[A-Za-z0-9_-]+)\s*(.*)$/i;
const PRIORITY_LINE = /^\s*[-*+]\s*(?:\*\*)?优先级(?:\*\*)?\s*[:：]\s*(.*)$/;
const REFS_LINE = /^\s*[-*+]\s*(?:\*\*)?(?:关联规则|关联资产|规则引用)(?:\*\*)?\s*[:：]\s*(.*)$/;
const DESC_LINE = /^\s*[-*+]\s*(?:\*\*)?(?:说明|描述|需求描述)(?:\*\*)?\s*[:：]\s*(.*)$/;
const LEGACY_RULE_LINE = /^\s*[-*+]\s*(?:\*\*)?(?:业务规则|业务规则与前置条件|前置条件)(?:\*\*)?\s*[:：]\s*(.*)$/;
const FIELD_LABEL = /^\s*[-*+]?\s*(?:\*\*)?(?:字段|字段规格)(?:\*\*)?\s*[:：]\s*(.*)$/;
const INTERACTION_LABEL =
  /^\s*[-*+]?\s*(?:\*\*)?(?:交互规则|交互状态规则|交互状态流转|状态流转)(?:\*\*)?\s*[:：]\s*(.*)$/;
const ACCEPTANCE_LABEL = /^\s*[-*+]?\s*(?:\*\*)?(?:验收标准|业务验收标准)(?:\*\*)?\s*[:：]\s*(.*)$/;
const BULLET_LINE = /^\s*(?:[-*+]|\d+[.)、])\s+(.*)$/;

function stripMarkdown(value: string): string {
  return value.replace(/\*\*|__/g, "").replace(/\s+/g, " ").trim();
}

function cleanColumn(value: string): string {
  const trimmed = value.trim();
  return trimmed === "—" || trimmed === "-" ? "" : trimmed;
}

function parseFieldRow(raw: string): SpecField | null {
  const parts = raw
    .split(/[|｜]/)
    .map((part) => cleanColumn(part));
  const name = parts[0] ?? "";
  if (!name) return null;
  const control = parts[1] || "文本输入";
  const validation = parts[2] ?? "";
  const refPart = parts.slice(3).join(" ");
  const refs = extractAssetIds(refPart || validation);
  return { name, control, validation, ruleRefs: refs };
}

function parseRequirementBlock(
  id: string,
  rawTitle: string,
  blockLines: readonly string[],
): SpecRequirement {
  let title = stripMarkdown(rawTitle) || id;
  let priority = "P1";
  let ruleRefs: string[] = [];
  let description = "";
  const fields: SpecField[] = [];
  const interactions: string[] = [];
  const acceptance: string[] = [];
  let section: "fields" | "interactions" | "acceptance" | null = null;

  const pushField = (raw: string) => {
    const field = parseFieldRow(stripMarkdown(raw));
    if (field) fields.push(field);
  };
  const pushValue = (sectionKey: "fields" | "interactions" | "acceptance", raw: string) => {
    const value = stripMarkdown(raw);
    if (!value) return;
    if (sectionKey === "fields") pushField(value);
    else if (sectionKey === "interactions") interactions.push(value);
    else acceptance.push(value);
  };

  for (const rawLine of blockLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s/.test(trimmed)) {
      const nested = /^#{2,6}\s+(?:字段|字段规格)/.test(trimmed)
        ? "fields"
        : /^#{2,6}\s+(?:交互规则|交互状态规则|交互状态流转|状态流转)/.test(trimmed)
          ? "interactions"
          : /^#{2,6}\s+(?:验收标准|业务验收标准)/.test(trimmed)
            ? "acceptance"
            : null;
      if (nested) section = nested;
      continue;
    }

    const priorityMatch = PRIORITY_LINE.exec(trimmed);
    if (priorityMatch) {
      priority = stripMarkdown(priorityMatch[1] ?? "") || "P1";
      section = null;
      continue;
    }
    const refsMatch = REFS_LINE.exec(trimmed);
    if (refsMatch) {
      ruleRefs = extractAssetIds(refsMatch[1] ?? "");
      section = null;
      continue;
    }
    const descMatch = DESC_LINE.exec(trimmed);
    if (descMatch) {
      const value = stripMarkdown(descMatch[1] ?? "");
      if (value) description = description ? `${description} ${value}` : value;
      section = null;
      continue;
    }
    const legacyRuleMatch = LEGACY_RULE_LINE.exec(trimmed);
    if (legacyRuleMatch) {
      const value = stripMarkdown(legacyRuleMatch[1] ?? "");
      if (value) interactions.push(value);
      section = "interactions";
      continue;
    }
    const fieldLabelMatch = FIELD_LABEL.exec(trimmed);
    if (fieldLabelMatch) {
      section = "fields";
      const rest = stripMarkdown(fieldLabelMatch[1] ?? "");
      if (rest) pushField(rest);
      continue;
    }
    const interactionLabelMatch = INTERACTION_LABEL.exec(trimmed);
    if (interactionLabelMatch) {
      section = "interactions";
      const rest = stripMarkdown(interactionLabelMatch[1] ?? "");
      if (rest) interactions.push(rest);
      continue;
    }
    const acceptanceLabelMatch = ACCEPTANCE_LABEL.exec(trimmed);
    if (acceptanceLabelMatch) {
      section = "acceptance";
      const rest = stripMarkdown(acceptanceLabelMatch[1] ?? "");
      if (rest) acceptance.push(rest);
      continue;
    }
    if (section) {
      const bullet = BULLET_LINE.exec(rawLine);
      const value = bullet ? bullet[1] ?? "" : trimmed;
      pushValue(section, value);
    } else if (!title && trimmed) {
      title = stripMarkdown(trimmed);
    }
  }

  return { id, title, priority, ruleRefs, description, fields, interactions, acceptance };
}

/** Parses the structured REQ blocks from a PRD stage doc (legacy bullets included). */
export function parsePrdSpec(content: string): PrdSpec {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const headingIndexes: number[] = [];
  lines.forEach((line, index) => {
    if (REQ_HEADING.test(line.trim())) headingIndexes.push(index);
  });
  if (headingIndexes.length === 0) {
    return { preamble: normalized.trimEnd(), requirements: [] };
  }
  const firstHeading = headingIndexes[0]!;
  const preamble = lines.slice(0, firstHeading).join("\n").trimEnd();
  const requirements = headingIndexes.map((start, index) => {
    const end = index + 1 < headingIndexes.length ? headingIndexes[index + 1]! : lines.length;
    const headingLine = lines[start]!.trim();
    const match = REQ_HEADING.exec(headingLine);
    const id = (match?.[1] ?? "REQ-001").toUpperCase();
    return parseRequirementBlock(id, match?.[2] ?? "", lines.slice(start + 1, end));
  });
  return { preamble, requirements };
}

/** Renders one requirement block in the canonical structured PRD format. */
export function renderSpecRequirement(requirement: SpecRequirement): string {
  const lines: string[] = [`### ${requirement.id} ${requirement.title}`.trimEnd()];
  lines.push(`- 优先级：${requirement.priority || "P1"}`);
  if (requirement.ruleRefs.length > 0) {
    lines.push(`- 关联规则：${requirement.ruleRefs.join("、")}`);
  }
  if (requirement.description.trim()) {
    lines.push(`- 说明：${requirement.description.trim()}`);
  }
  if (requirement.fields.length > 0) {
    lines.push("- 字段：");
    for (const field of requirement.fields) {
      lines.push(
        `  - ${field.name} | ${field.control || "文本输入"} | ${field.validation || "—"} | ${
          field.ruleRefs.length > 0 ? field.ruleRefs.join("、") : "—"
        }`,
      );
    }
  }
  if (requirement.interactions.length > 0) {
    lines.push("- 交互规则：");
    for (const interaction of requirement.interactions) {
      lines.push(`  - ${interaction}`);
    }
  }
  if (requirement.acceptance.length > 0) {
    lines.push("- 验收标准：");
    for (const item of requirement.acceptance) {
      lines.push(`  - ${item}`);
    }
  }
  return lines.join("\n");
}

/** Parses multiline field rows from the inline spec editor. */
export function parseSpecFieldLines(text: string): SpecField[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => parseFieldRow(line))
    .filter((field): field is SpecField => field !== null);
}

/** Splits a textarea into non-empty trimmed lines. */
export function splitSpecLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Replaces the `## 正文` body of a stage doc, or returns the new body. */
export function replaceStageDocBody(content: string, body: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##[ \t]+正文[ \t]*$/m.exec(normalized);
  if (!match || match.index === undefined) return body.trim() ? `${body.trim()}\n` : "";
  const head = normalized.slice(0, match.index + match[0].length);
  return `${head}\n\n${body.trim()}\n`;
}

/** Renders a full PRD document, keeping the original preamble. */
export function renderPrdSpec(spec: PrdSpec): string {
  const blocks = spec.requirements.map(renderSpecRequirement);
  const preamble = spec.preamble.trim();
  const combined = [preamble, ...blocks].filter(Boolean).join("\n\n");
  return combined ? `${combined}\n` : "";
}

/** Replaces the requirement with the same ID or appends it to the PRD doc. */
export function upsertSpecRequirement(content: string, requirement: SpecRequirement): string {
  const spec = parsePrdSpec(content);
  const index = spec.requirements.findIndex((item) => item.id === requirement.id);
  const requirements =
    index >= 0
      ? spec.requirements.map((item, itemIndex) => (itemIndex === index ? requirement : item))
      : [...spec.requirements, requirement];
  return renderPrdSpec({ ...spec, requirements });
}

/** Next free `REQ-NNN` identifier derived from the existing spec blocks. */
export function nextReqId(spec: PrdSpec): string {
  let max = 0;
  for (const requirement of spec.requirements) {
    const match = /^REQ-(\d+)$/i.exec(requirement.id);
    if (!match) continue;
    const value = Number.parseInt(match[1]!, 10);
    if (Number.isFinite(value) && value > max) max = value;
  }
  return `REQ-${String(max + 1).padStart(3, "0")}`;
}

/** Selects the requirement shown in the UED canvas. */
export function activeSpecRequirement(
  spec: PrdSpec,
  selectedId: string | null | undefined,
): SpecRequirement | null {
  if (spec.requirements.length === 0) return null;
  if (selectedId) {
    const match = spec.requirements.find((item) => item.id === selectedId);
    if (match) return match;
  }
  return spec.requirements[0] ?? null;
}

/* -------------------------------------------------------------------------- */
/* Interactive UED wireframe model                                            */
/* -------------------------------------------------------------------------- */

export type UedControlKind = "number" | "text" | "textarea" | "file" | "select";
export type CompareOperator = ">" | ">=" | "<" | "<=" | "==" | "!=";

export interface UedField {
  name: string;
  control: UedControlKind;
  controlLabel: string;
  validation: string;
  ruleRefs: readonly string[];
  options: readonly string[];
}

export interface UedCondition {
  operand: string;
  operator: CompareOperator;
  value: number;
}

export interface UedInteractionRule {
  raw: string;
  conditions: readonly UedCondition[];
  disable: boolean;
  message: string;
}

export interface UedModel {
  requirement: SpecRequirement;
  title: string;
  fields: readonly UedField[];
  rules: readonly UedInteractionRule[];
}

export interface UedEvaluation {
  fieldErrors: Readonly<Record<string, string>>;
  disabled: boolean;
  notices: readonly string[];
  matchedRules: readonly UedInteractionRule[];
  valid: boolean;
}

function normalizeOperator(operator: string): CompareOperator {
  if (operator === "≥") return ">=";
  if (operator === "≤") return "<=";
  return operator as CompareOperator;
}

export function controlKindForLabel(label: string): UedControlKind {
  const text = label.trim();
  if (/数值|数字|金额|天数|数量|次数|额度|比例|时限|时长/.test(text)) return "number";
  if (/多行|文本域|长文本|说明|备注/.test(text)) return "textarea";
  if (/附件|文件|上传/.test(text)) return "file";
  if (/下拉|选择|枚举|单选/.test(text)) return "select";
  return "text";
}

function extractOptions(validation: string): string[] {
  const match = /选项\s*[:：]\s*([^；;|｜]+)/.exec(validation);
  if (!match) return [];
  return match[1]!
    .split(/[、,，/]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function effectMessage(effect: string, disable: boolean): string {
  const explicit = /提示\s*[:：]?\s*[「“"'‘]?([^」”"'’；;，。]+)/.exec(effect);
  if (explicit?.[1]?.trim()) return explicit[1].trim();
  if (!disable) {
    const trimmed = effect.trim();
    if (trimmed) return trimmed;
  }
  const rest = effect
    .replace(/禁用提交按钮|禁用按钮|按钮置灰|按钮禁用|置灰|禁用|拦截|禁止提交|禁止|不可提交|不可点击/g, "")
    .replace(/^[；;，,。:：\s-]+|[；;，,。\s]+$/g, "")
    .trim();
  return rest || "不满足提交条件";
}

/** Parses one structured interaction line (`IF a > 1 -> 禁用提交按钮；提示：…`). */
export function parseInteractionRule(raw: string): UedInteractionRule | null {
  const trimmed = raw.trim();
  const arrow = /->|→|=>/.exec(trimmed);
  if (!arrow) return null;
  const arrowIndex = arrow.index;
  const lhs = trimmed.slice(0, arrowIndex).replace(/^\s*IF\s+/i, "").trim();
  const rhs = trimmed.slice(arrowIndex + arrow[0].length).trim();
  if (!lhs || !rhs) return null;
  const clauses = lhs
    .split(/\s*(?:且|并且|&&|\band\b|,|，)\s*/i)
    .map((clause) => clause.trim())
    .filter(Boolean);
  const conditions: UedCondition[] = [];
  for (const clause of clauses) {
    const match = /^(.*?)\s*(>=|<=|==|!=|>|<|≥|≤)\s*(-?\d+(?:\.\d+)?)/.exec(clause);
    if (!match) continue;
    const operand = stripMarkdown(match[1] ?? "").replace(/^(?:if|当)\s*/i, "").trim();
    if (!operand) continue;
    const value = Number(match[3]);
    if (!Number.isFinite(value)) continue;
    conditions.push({ operand, operator: normalizeOperator(match[2] ?? ">"), value });
  }
  if (conditions.length === 0) return null;
  const disable = /禁用|置灰|拦截|禁止|不可提交|不可点击/.test(rhs);
  return { raw: trimmed, conditions, disable, message: effectMessage(rhs, disable) };
}

/** Builds the logic-level wireframe model from one structured requirement. */
export function buildUedModel(requirement: SpecRequirement): UedModel {
  const fields: UedField[] = requirement.fields.map((field) => {
    const options = extractOptions(field.validation);
    let control = controlKindForLabel(field.control);
    if (control === "select" && options.length === 0) control = "text";
    return {
      name: field.name,
      control,
      controlLabel: field.control || "文本输入",
      validation: field.validation,
      ruleRefs: field.ruleRefs,
      options,
    };
  });
  const rules: UedInteractionRule[] = [];
  for (const interaction of requirement.interactions) {
    const parsed = parseInteractionRule(interaction);
    if (parsed) rules.push(parsed);
  }
  return { requirement, title: requirement.title, fields, rules };
}

function resolveField(model: UedModel, operand: string): UedField | null {
  const normalized = stripMarkdown(operand);
  return (
    model.fields.find((field) => field.name === normalized) ??
    model.fields.find(
      (field) => normalized.includes(field.name) || field.name.includes(normalized),
    ) ??
    null
  );
}

function compareNumber(value: number, operator: CompareOperator, target: number): boolean {
  switch (operator) {
    case ">":
      return value > target;
    case ">=":
      return value >= target;
    case "<":
      return value < target;
    case "<=":
      return value <= target;
    case "==":
      return value === target;
    case "!=":
      return value !== target;
  }
}

function validateField(field: UedField, rawValue: string): string | null {
  const value = rawValue.trim();
  const required = /必填|必选|必传/.test(field.validation);
  if (!value) return required ? `${field.name}为必填项` : null;

  if (field.control === "number") {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return `${field.name}请输入数值`;
    const constraint = /(>=|<=|>|<|≥|≤)\s*(-?\d+(?:\.\d+)?)/g;
    let match: RegExpExecArray | null;
    while ((match = constraint.exec(field.validation)) !== null) {
      const operator = normalizeOperator(match[1] ?? ">");
      const threshold = Number(match[2]);
      if (Number.isFinite(threshold) && !compareNumber(numeric, operator, threshold)) {
        return `${field.name}需满足 ${match[1]}${match[2]}`;
      }
    }
  }

  if (field.control === "text" || field.control === "textarea") {
    const maxLength = /(?:最多|不超过|最大)\s*(\d+)\s*(?:个?字|字符)?/.exec(field.validation);
    if (maxLength) {
      const limit = Number(maxLength[1]);
      if (Number.isFinite(limit) && value.length > limit) {
        return `${field.name}最多输入 ${limit} 字`;
      }
    }
  }

  if (field.control === "file") {
    const allowed = field.validation.match(/\b(PDF|JPG|JPEG|PNG|DOC|DOCX|XLS|XLSX)\b/gi);
    if (allowed && allowed.length > 0) {
      const extension = value.includes(".") ? value.split(".").pop()?.toUpperCase() ?? "" : "";
      const normalizedAllowed = allowed.map((item) => item.toUpperCase());
      if (extension && !normalizedAllowed.includes(extension)) {
        return `${field.name}仅支持 ${normalizedAllowed.join("/")} 格式`;
      }
    }
  }

  return null;
}

/** Evaluates live field validation and interaction rules for the wireframe. */
export function evaluateUed(
  model: UedModel,
  values: Readonly<Record<string, string>>,
): UedEvaluation {
  const fieldErrors: Record<string, string> = {};
  for (const field of model.fields) {
    const error = validateField(field, values[field.name] ?? "");
    if (error) fieldErrors[field.name] = error;
  }

  let disabled = false;
  const notices: string[] = [];
  const matchedRules: UedInteractionRule[] = [];
  for (const rule of model.rules) {
    const matched = rule.conditions.every((condition) => {
      const field = resolveField(model, condition.operand);
      if (!field) return false;
      const raw = (values[field.name] ?? "").trim();
      if (!raw) return false;
      const numeric = Number(raw);
      if (!Number.isFinite(numeric)) return false;
      return compareNumber(numeric, condition.operator, condition.value);
    });
    if (!matched) continue;
    matchedRules.push(rule);
    if (rule.disable) disabled = true;
    if (rule.message && !notices.includes(rule.message)) notices.push(rule.message);
  }

  return {
    fieldErrors,
    disabled,
    notices,
    matchedRules,
    valid: Object.keys(fieldErrors).length === 0 && !disabled,
  };
}

/** Acceptance lines derived from one requirement's fields and interaction rules. */
export function deriveAcceptance(requirement: SpecRequirement): string[] {
  const lines: string[] = [];
  for (const field of requirement.fields) {
    if (/必填|必选|必传/.test(field.validation)) {
      lines.push(`字段「${field.name}」为空时阻止提交并提示必填`);
    }
  }
  for (const interaction of requirement.interactions) {
    const rule = parseInteractionRule(interaction);
    if (!rule) continue;
    lines.push(
      `当触发「${rule.raw}」时${rule.disable ? "提交按钮禁用" : "展示状态流转"}并提示「${rule.message}」`,
    );
  }
  if (lines.length === 0) {
    lines.push(`${requirement.title} 完成主流程提交后进入下一状态`);
  }
  return lines;
}

/* -------------------------------------------------------------------------- */
/* Rule coverage gate                                                         */
/* -------------------------------------------------------------------------- */

export interface CoverageItem {
  rule: StudioAsset;
  coveredBy: readonly string[];
}

export interface CoverageReport {
  total: number;
  covered: number;
  percent: number;
  items: readonly CoverageItem[];
  uncovered: readonly CoverageItem[];
  unknownRefs: readonly { reqId: string; ref: string }[];
  unlockedRules: readonly StudioAsset[];
}

function requirementReferences(requirement: SpecRequirement, knownIds: readonly string[]): string[] {
  const refs = new Set<string>();
  for (const ref of requirement.ruleRefs) refs.add(ref.toUpperCase());
  for (const field of requirement.fields) {
    for (const ref of field.ruleRefs) refs.add(ref.toUpperCase());
  }
  const text = [
    requirement.title,
    requirement.description,
    ...requirement.interactions,
    ...requirement.acceptance,
  ].join(" ");
  for (const id of extractAssetIds(text)) {
    if (knownIds.includes(id)) refs.add(id);
  }
  return [...refs];
}

/** Coverage of upstream rules by REQ blocks, plus unknown references. */
export function buildCoverageReport(
  catalog: DocsCatalog | null,
  spec: PrdSpec,
): CoverageReport {
  const assets = studioAssets(catalog);
  const rules = assets.filter((asset) => asset.domain === "rule");
  const knownIds = assets.map((asset) => asset.id);
  const referencedBy = new Map<string, string[]>();
  const unknownRefs: { reqId: string; ref: string }[] = [];
  const seenUnknown = new Set<string>();

  for (const requirement of spec.requirements) {
    const refs = requirementReferences(requirement, knownIds);
    for (const ref of refs) {
      if (knownIds.includes(ref)) {
        const current = referencedBy.get(ref) ?? [];
        if (!current.includes(requirement.id)) current.push(requirement.id);
        referencedBy.set(ref, current);
      } else if (!seenUnknown.has(`${requirement.id}:${ref}`)) {
        seenUnknown.add(`${requirement.id}:${ref}`);
        unknownRefs.push({ reqId: requirement.id, ref });
      }
    }
  }

  const items: CoverageItem[] = rules.map((rule) => ({
    rule,
    coveredBy: referencedBy.get(rule.id) ?? [],
  }));
  const uncovered = items.filter((item) => item.coveredBy.length === 0);
  const covered = items.length - uncovered.length;
  return {
    total: items.length,
    covered,
    percent: items.length > 0 ? Math.round((covered / items.length) * 100) : 100,
    items,
    uncovered,
    unknownRefs,
    unlockedRules: rules.filter((rule) => rule.status !== "已确认"),
  };
}

/* -------------------------------------------------------------------------- */
/* Draft generation (Copilot quick actions)                                   */
/* -------------------------------------------------------------------------- */

export interface StudioDraft {
  kind: "prd" | "ued" | "state";
  title: string;
  summary: string;
  content: string;
  requirement?: SpecRequirement;
}

function invertOperator(operator: CompareOperator): CompareOperator {
  switch (operator) {
    case "<=":
      return ">";
    case "<":
      return ">=";
    case ">=":
      return "<";
    case ">":
      return "<=";
    default:
      return operator;
  }
}

function normalizeThresholdOperator(raw: string): CompareOperator {
  if (raw === "不超过" || raw === "≤" || raw === "<=") return "<=";
  if (raw === "不低于" || raw === "≥" || raw === ">=") return ">=";
  if (raw === "超过" || raw === "大于" || raw === ">") return ">";
  if (raw === "小于" || raw === "<") return "<";
  return raw as CompareOperator;
}

function deriveFromAssets(assets: readonly StudioAsset[]): {
  fields: SpecField[];
  interactions: string[];
} {
  const fields: SpecField[] = [];
  const interactions: string[] = [];
  const seenFields = new Set<string>();
  const thresholdPattern =
    /(金额|天数|数量|次数|额度|比例|时限|时长)\s*(<=|>=|≤|≥|<|>|不超过|不低于|超过|大于|小于)\s*(\d+(?:\.\d+)?)/g;
  for (const asset of assets) {
    const text = `${asset.title} ${asset.summary}`;
    thresholdPattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = thresholdPattern.exec(text)) !== null) {
      const name = match[1]!;
      const threshold = match[3]!;
      const allowed = normalizeThresholdOperator(match[2]!);
      const violation = invertOperator(allowed);
      if (!seenFields.has(name)) {
        seenFields.add(name);
        fields.push({
          name,
          control: "数值输入",
          validation: "必填，>0",
          ruleRefs: [asset.id],
        });
      }
      const interaction = `IF ${name} ${violation} ${threshold} -> 禁用提交按钮；提示：${name}不满足 ${asset.id} 阈值`;
      if (!interactions.includes(interaction)) interactions.push(interaction);
    }
  }
  return { fields, interactions };
}

/** Generates one structured PRD requirement from the mounted assets. */
export function generatePrdDraft(
  spec: PrdSpec,
  assets: readonly StudioAsset[],
): StudioDraft | null {
  if (assets.length === 0) return null;
  const id = nextReqId(spec);
  const lead = assets.find((asset) => asset.domain === "rule") ?? assets[0]!;
  const ruleRefs = assets.map((asset) => asset.id);
  const derived = deriveFromAssets(assets);
  const fields =
    derived.fields.length > 0
      ? derived.fields
      : [
          {
            name: "业务事项",
            control: "多行文本",
            validation: "必填",
            ruleRefs,
          } satisfies SpecField,
        ];
  const requirement: SpecRequirement = {
    id,
    title: lead.title || "新规格需求",
    priority: "P1",
    ruleRefs,
    description: `依据 ${ruleRefs.join("、")} 生成`,
    fields,
    interactions: derived.interactions,
    acceptance: deriveAcceptance({
      id,
      title: lead.title || "新规格需求",
      priority: "P1",
      ruleRefs,
      description: "",
      fields,
      interactions: derived.interactions,
      acceptance: [],
    }),
  };
  return {
    kind: "prd",
    title: `${id} ${requirement.title}`,
    summary: `已生成 ${id} 字段表与交互规则，引用 ${ruleRefs.length} 条上游资产`,
    content: renderSpecRequirement(requirement),
    requirement,
  };
}

/** Generates the UED slot document body from the current PRD spec. */
export function generateUedDraft(
  spec: PrdSpec,
  requirementId?: string | null,
): StudioDraft | null {
  const requirements = requirementId
    ? spec.requirements.filter((requirement) => requirement.id === requirementId)
    : spec.requirements;
  const selected = requirements.length > 0 ? requirements : [...spec.requirements];
  if (selected.length === 0) return null;
  const blocks = selected.map((requirement) => {
    const lines = [`## ${requirement.id} ${requirement.title}`];
    for (const field of requirement.fields) {
      lines.push(
        `- 字段：${field.name}（${field.control || "文本输入"}，${
          field.validation || "无额外校验"
        }）${field.ruleRefs.length > 0 ? ` 关联 ${field.ruleRefs.join("、")}` : ""}`,
      );
    }
    for (const interaction of requirement.interactions) {
      lines.push(`- 交互：${interaction}`);
    }
    if (requirement.fields.length === 0 && requirement.interactions.length === 0) {
      lines.push("- 字段：待补充");
    }
    return lines.join("\n");
  });
  return {
    kind: "ued",
    title: `UED 交互原型 · ${selected.map((requirement) => requirement.id).join("、")}`,
    summary: `已生成 ${selected.length} 个页面的字段控件与异常校验槽位`,
    content: blocks.join("\n\n"),
  };
}

/** Generates a state-machine draft from mounted FLOW assets. */
export function generateStateDraft(
  catalog: DocsCatalog | null,
  assets: readonly StudioAsset[],
): StudioDraft | null {
  const mountedFlows = assets.filter((asset) => asset.domain === "flow");
  const flows =
    mountedFlows.length > 0
      ? mountedFlows
      : studioAssets(catalog).filter((asset) => asset.domain === "flow");
  if (flows.length === 0) return null;
  const blocks = flows.map((flow) => {
    const steps = flow.steps.length > 0 ? flow.steps : [flow.title];
    const lines = [
      `### ${flow.id} ${flow.title}`,
      `- 状态流转：${steps.join(" → ")}`,
    ];
    if (flow.summary) lines.push(`- 规则依据：${flow.summary}`);
    return lines.join("\n");
  });
  return {
    kind: "state",
    title: `${flows[0]!.id} 状态机与流转`,
    summary: `基于 ${flows.map((flow) => flow.id).join("、")} 生成状态跃迁图`,
    content: ["## 状态机", ...blocks].join("\n\n"),
  };
}

/**
 * Re-applies changed upstream rules to every REQ that references them.
 * Generated fields/interactions are appended once, and the UED canvas reacts
 * when the rendered PRD is re-parsed.
 */
export function syncChangedRules(
  spec: PrdSpec,
  assets: readonly StudioAsset[],
  changedRuleIds: readonly string[],
): { spec: PrdSpec; updatedReqIds: string[]; addedCount: number } {
  const changed = new Set(changedRuleIds.map((id) => id.toUpperCase()));
  const byId = new Map(assets.map((asset) => [asset.id.toUpperCase(), asset]));
  const updatedReqIds: string[] = [];
  let addedCount = 0;

  const requirements = spec.requirements.map((requirement) => {
    const refs = new Set<string>(requirement.ruleRefs.map((ref) => ref.toUpperCase()));
    for (const field of requirement.fields) {
      for (const ref of field.ruleRefs) refs.add(ref.toUpperCase());
    }
    const touched = [...changed].filter((id) => refs.has(id));
    if (touched.length === 0) return requirement;
    const derived = deriveFromAssets(
      touched
        .map((id) => byId.get(id))
        .filter((asset): asset is StudioAsset => Boolean(asset)),
    );
    const fields = [...requirement.fields];
    for (const field of derived.fields) {
      if (!fields.some((existing) => existing.name === field.name)) {
        fields.push(field);
        addedCount += 1;
      }
    }
    const interactions = [...requirement.interactions];
    for (const interaction of derived.interactions) {
      if (!interactions.includes(interaction)) {
        interactions.push(interaction);
        addedCount += 1;
      }
    }
    if (fields.length !== requirement.fields.length || interactions.length !== requirement.interactions.length) {
      updatedReqIds.push(requirement.id);
      return { ...requirement, fields, interactions };
    }
    return requirement;
  });

  return { spec: { ...spec, requirements }, updatedReqIds, addedCount };
}

/* -------------------------------------------------------------------------- */
/* HTML export                                                                */
/* -------------------------------------------------------------------------- */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

/**
 * Builds a standalone HTML demo package for one requirement's logic-level
 * wireframe. The embedded script repeats the field and interaction checks so
 * the exported file stays interactive offline.
 */
export function renderUedExportHtml(model: UedModel, spec?: PrdSpec): string {
  const serializable = {
    title: model.title,
    fields: model.fields,
    rules: model.rules,
  };
  const controls = model.fields
    .map((field) => {
      const id = `field-${field.name.replace(/[^\w-]/g, "-")}`;
      const label = `${escapeHtml(field.name)}${
        /必填|必选|必传/.test(field.validation) ? " *" : ""
      }`;
      if (field.control === "textarea") {
        return `<label for="${id}">${label}</label><textarea id="${id}" data-field="${escapeHtml(field.name)}" rows="3"></textarea>`;
      }
      if (field.control === "select") {
        const options = field.options
          .map((option) => `<option value="${escapeHtml(option)}">${escapeHtml(option)}</option>`)
          .join("");
        return `<label for="${id}">${label}</label><select id="${id}" data-field="${escapeHtml(field.name)}"><option value="">请选择</option>${options}</select>`;
      }
      const type = field.control === "number" ? "number" : field.control === "file" ? "file" : "text";
      return `<label for="${id}">${label}</label><input id="${id}" type="${type}" data-field="${escapeHtml(field.name)}">`;
    })
    .join("\n");
  const prdHtml = spec
    ? `<section class="prd"><h2>PRD 规格</h2>${spec.requirements
        .map((requirement) => {
          const fields = requirement.fields
            .map(
              (field) =>
                `<tr><td>${escapeHtml(field.name)}</td><td>${escapeHtml(field.control)}</td><td>${escapeHtml(field.validation)}</td><td>${escapeHtml(field.ruleRefs.join("、"))}</td></tr>`,
            )
            .join("");
          const rules = requirement.interactions
            .map((item) => `<li>${escapeHtml(item)}</li>`)
            .join("");
          return `<h3>${escapeHtml(requirement.id)} ${escapeHtml(requirement.title)}</h3>
<table><thead><tr><th>字段</th><th>控件</th><th>校验</th><th>规则</th></tr></thead><tbody>${fields}</tbody></table>
<ul>${rules}</ul>`;
        })
        .join("\n")}</section>`
    : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(model.title)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:24px;color:#1f2937;background:#f8fafc}
.card{max-width:720px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:20px;margin-bottom:16px}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}
input,textarea,select{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:8px;padding:8px;font-size:14px}
button{margin-top:16px;padding:8px 16px;border-radius:8px;border:0;background:#2563eb;color:#fff;font-weight:600}
button:disabled{background:#94a3b8;cursor:not-allowed}
.error{color:#b91c1c;font-size:13px;margin:4px 0 0}
.notice{color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:8px 10px;font-size:13px}
.ok{color:#166534;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:8px 10px;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}th,td{border:1px solid #e2e8f0;padding:6px;text-align:left}
</style>
</head>
<body>
${prdHtml}
<div class="card" id="ued-app">
<h2>${escapeHtml(model.title)}</h2>
${controls}
<div id="messages"></div>
<button id="submit" type="button">提交</button>
</div>
<script>
var MODEL = ${safeJson(serializable)};
(function(){
  var app = document.getElementById('ued-app');
  var button = document.getElementById('submit');
  var messages = document.getElementById('messages');
  function evaluate(values){
    var errors = {};
    MODEL.fields.forEach(function(field){
      var value = (values[field.name] || '').trim();
      if(/必填|必选|必传/.test(field.validation) && !value){ errors[field.name] = field.name + '为必填项'; return; }
      if(!value) return;
      if(field.control === 'number'){
        var numeric = Number(value);
        if(!isFinite(numeric)){ errors[field.name] = field.name + '请输入数值'; return; }
        var constraint = /(>=|<=|>|<)\\s*(-?\\d+(?:\\.\\d+)?)/g;
        var match;
        while((match = constraint.exec(field.validation)) !== null){
          var limit = Number(match[2]);
          var ok = match[1] === '>=' ? numeric >= limit : match[1] === '<=' ? numeric <= limit : match[1] === '>' ? numeric > limit : numeric < limit;
          if(!ok && !errors[field.name]) errors[field.name] = field.name + '需满足 ' + match[1] + match[2];
        }
      }
    });
    var disabled = false;
    var notices = [];
    MODEL.rules.forEach(function(rule){
      var hit = rule.conditions.length > 0 && rule.conditions.every(function(condition){
        var field = null;
        for(var i = 0; i < MODEL.fields.length; i += 1){
          var candidate = MODEL.fields[i];
          if(candidate.name === condition.operand || condition.operand.indexOf(candidate.name) >= 0 || candidate.name.indexOf(condition.operand) >= 0){ field = candidate; break; }
        }
        if(!field) return false;
        var value = Number((values[field.name] || '').trim());
        if(!isFinite(value)) return false;
        return condition.operator === '>=' ? value >= condition.value : condition.operator === '<=' ? value <= condition.value : condition.operator === '>' ? value > condition.value : condition.operator === '<' ? value < condition.value : condition.operator === '==' ? value === condition.value : value !== condition.value;
      });
      if(hit){ if(rule.disable) disabled = true; if(notices.indexOf(rule.message) < 0) notices.push(rule.message); }
    });
    return { errors: errors, disabled: disabled, notices: notices };
  }
  function addMessage(kind, text){
    var p = document.createElement('p');
    p.className = kind;
    p.textContent = text;
    messages.appendChild(p);
  }
  function render(){
    var values = {};
    app.querySelectorAll('[data-field]').forEach(function(element){ values[element.getAttribute('data-field')] = element.value; });
    var result = evaluate(values);
    button.disabled = result.disabled;
    messages.innerHTML = '';
    Object.keys(result.errors).forEach(function(key){ addMessage('error', result.errors[key]); });
    result.notices.forEach(function(notice){ addMessage('notice', notice); });
    return result;
  }
  app.addEventListener('input', render);
  app.addEventListener('change', render);
  button.addEventListener('click', function(){
    var result = render();
    if(!result.disabled && Object.keys(result.errors).length === 0){
      addMessage('ok', '已提交，校验通过。');
    }
  });
  render();
})();
</script>
</body>
</html>
`;
}
