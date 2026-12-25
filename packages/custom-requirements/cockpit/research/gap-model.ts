/**
 * VTX-352 gap & follow-up rule layer (pure functions: no React, no network).
 *
 * - `STANDARD_OUTLINE`: the 7-group / 21-item standard research outline.
 * - `buildOutlineCoverage`: how much of the outline the project knowledge
 *   covers (non-deprecated entries: category + flow stage / secondary type +
 *   keywords).
 * - `deriveGaps`: the three deterministic gap lists — missing (outline not
 *   covered), conflicts (explicit conflict signals) and customer confirmations
 *   (pending open questions, with conflict-deferred OQs folded into the
 *   conflict item).
 * - Follow-up list helpers: generate / round-trip the project knowledge-base
 *   `03 阶段文档` doc, export Markdown, match new materials and mark answered.
 */
import {
  FOLLOW_UP_DOC_CATEGORY,
  FOLLOW_UP_DOC_TITLE_PREFIX,
  isOpenQuestion,
  researchEntryChangeKind,
  type EntryChangeInfo,
  type KnowledgeBaseEntry,
  type KnowledgeBaseMaterial,
  type ProjectKnowledgeBase,
} from "./model";

export const OUTLINE_GROUP_IDS = [
  "role_org",
  "process_asis",
  "process_tobe",
  "system_data",
  "rules",
  "terms",
  "pain_goal",
] as const;
export type OutlineGroupId = (typeof OUTLINE_GROUP_IDS)[number];

export type OutlineCategoryKey =
  | "business_process"
  | "business_rule"
  | "business_term"
  | "role_responsibility"
  | "pain_goal";

export interface OutlineItem {
  /** Stable id `<groupId>.<shortId>`, e.g. `process_asis.core_flow`. */
  id: string;
  groupId: OutlineGroupId;
  /** Group title, e.g. `业务流程（AS-IS）`. */
  group: string;
  /** Item title, e.g. `核心业务流程`. */
  title: string;
  categoryKey: OutlineCategoryKey;
  flowStage?: "AS-IS" | "TO-BE";
  secondaryType?: string;
  /** Empty means: category / stage / secondary type alone decides coverage. */
  keywords: readonly string[];
}

export const OUTLINE_GROUP_TITLES: Readonly<Record<OutlineGroupId, string>> = {
  role_org: "角色与组织",
  process_asis: "业务流程（AS-IS）",
  process_tobe: "业务流程（TO-BE）",
  system_data: "系统与数据对象",
  rules: "业务规则与约束",
  terms: "术语表",
  pain_goal: "痛点与目标",
};

function outlineItem(
  groupId: OutlineGroupId,
  shortId: string,
  title: string,
  categoryKey: OutlineCategoryKey,
  extra: Pick<OutlineItem, "flowStage" | "secondaryType" | "keywords"> = { keywords: [] },
): OutlineItem {
  return {
    id: `${groupId}.${shortId}`,
    groupId,
    group: OUTLINE_GROUP_TITLES[groupId],
    title,
    categoryKey,
    flowStage: extra.flowStage,
    secondaryType: extra.secondaryType,
    keywords: extra.keywords,
  };
}

/** The 7-group / 21-item standard research outline (VTX-346 design, v0.2). */
export const STANDARD_OUTLINE: readonly OutlineItem[] = [
  outlineItem("role_org", "responsibility", "岗位与职责", "role_responsibility"),
  outlineItem("role_org", "org_structure", "组织架构与汇报", "role_responsibility"),
  outlineItem("role_org", "stakeholders", "关键参与人与决策链", "role_responsibility"),

  outlineItem("process_asis", "core_flow", "核心业务流程", "business_process", {
    flowStage: "AS-IS",
    keywords: [],
  }),
  outlineItem("process_asis", "exceptions", "异常与例外流程", "business_process", {
    flowStage: "AS-IS",
    keywords: ["异常", "例外"],
  }),
  outlineItem("process_asis", "volume", "业务量级与频次", "business_process", {
    flowStage: "AS-IS",
    keywords: ["量级", "频次", "数量"],
  }),

  outlineItem("process_tobe", "target_flow", "目标流程设计", "business_process", {
    flowStage: "TO-BE",
    keywords: [],
  }),
  outlineItem("process_tobe", "improvements", "改进点与优先级", "business_process", {
    flowStage: "TO-BE",
    keywords: [],
  }),
  outlineItem("process_tobe", "benefits", "期望收益与指标", "business_process", {
    flowStage: "TO-BE",
    keywords: ["收益", "指标"],
  }),

  outlineItem("system_data", "systems", "现有系统清单", "business_process", {
    secondaryType: "系统",
    keywords: [],
  }),
  outlineItem("system_data", "integrations", "系统集成与接口", "business_process", {
    secondaryType: "系统",
    keywords: [],
  }),
  outlineItem("system_data", "data_objects", "核心数据对象与字段", "business_process", {
    secondaryType: "数据对象",
    keywords: [],
  }),

  outlineItem("rules", "key_rules", "关键业务规则", "business_rule"),
  outlineItem("rules", "constraints", "约束与合规", "business_rule"),
  outlineItem("rules", "permissions", "权限与审批", "business_rule", {
    keywords: ["权限", "审批"],
  }),

  outlineItem("terms", "definitions", "业务术语定义", "business_term"),
  outlineItem("terms", "synonyms", "同义词与缩写", "business_term", {
    keywords: ["同义词", "缩写", "别名"],
  }),
  outlineItem("terms", "caliber", "口径差异", "business_term", {
    keywords: ["口径", "差异"],
  }),

  outlineItem("pain_goal", "pain_points", "主要痛点", "pain_goal"),
  outlineItem("pain_goal", "goals", "目标与指标", "pain_goal", {
    keywords: ["目标", "指标"],
  }),
  outlineItem("pain_goal", "risks", "风险与依赖", "pain_goal", {
    keywords: ["风险", "依赖"],
  }),
];

export function outlineItemById(id: string): OutlineItem | null {
  return STANDARD_OUTLINE.find((item) => item.id === id) ?? null;
}

export interface OutlineItemCoverage {
  item: OutlineItem;
  covered: boolean;
  entryIds: readonly string[];
}

export interface OutlineGroupCoverage {
  groupId: OutlineGroupId;
  group: string;
  covered: number;
  total: number;
  percent: number;
  items: readonly OutlineItemCoverage[];
}

export interface OutlineCoverage {
  total: number;
  covered: number;
  percent: number;
  groups: readonly OutlineGroupCoverage[];
  missing: readonly OutlineItemCoverage[];
}

function entryText(entry: KnowledgeBaseEntry): string {
  return `${entry.title}\n${entry.content}\n${entry.keyPoints.join("\n")}`.toLowerCase();
}

function matchesOutlineItem(
  entry: KnowledgeBaseEntry,
  categoryKey: string,
  item: OutlineItem,
): boolean {
  if (categoryKey !== item.categoryKey) return false;
  if (item.flowStage && entry.flowStage !== item.flowStage) return false;
  if (item.secondaryType && entry.secondaryType !== item.secondaryType) return false;
  if (item.keywords.length > 0) {
    const text = entryText(entry);
    if (!item.keywords.some((keyword) => text.includes(keyword.toLowerCase()))) return false;
  }
  return true;
}

function percentOf(covered: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((covered / total) * 100);
}

/**
 * Coverage of the standard outline by the project's non-deprecated knowledge
 * entries. A missing catalog yields 0% covered and every item missing.
 */
export function buildOutlineCoverage(catalog: ProjectKnowledgeBase | null): OutlineCoverage {
  const entries: { categoryKey: string; entry: KnowledgeBaseEntry }[] = [];
  for (const category of catalog?.knowledge ?? []) {
    for (const entry of category.entries) {
      if (entry.status === "已废弃") continue;
      entries.push({ categoryKey: category.key, entry });
    }
  }

  const groupItems = new Map<OutlineGroupId, OutlineItemCoverage[]>();
  const missing: OutlineItemCoverage[] = [];
  let coveredTotal = 0;

  for (const item of STANDARD_OUTLINE) {
    const entryIds = Array.from(
      new Set(
        entries
          .filter(({ categoryKey, entry }) => matchesOutlineItem(entry, categoryKey, item))
          .map(({ entry }) => entry.id),
      ),
    ).sort();
    const coverage: OutlineItemCoverage = {
      item,
      covered: entryIds.length > 0,
      entryIds,
    };
    if (!coverage.covered) missing.push(coverage);
    else coveredTotal += 1;
    const list = groupItems.get(item.groupId) ?? [];
    list.push(coverage);
    groupItems.set(item.groupId, list);
  }

  const groups: OutlineGroupCoverage[] = OUTLINE_GROUP_IDS.map((groupId) => {
    const items = groupItems.get(groupId) ?? [];
    const covered = items.filter((item) => item.covered).length;
    return {
      groupId,
      group: OUTLINE_GROUP_TITLES[groupId],
      covered,
      total: items.length,
      percent: percentOf(covered, items.length),
      items,
    };
  });

  return {
    total: STANDARD_OUTLINE.length,
    covered: coveredTotal,
    percent: percentOf(coveredTotal, STANDARD_OUTLINE.length),
    groups,
    missing,
  };
}

export type GapKind = "missing" | "conflict" | "customer";

export interface GapItem {
  id: string;
  kind: GapKind;
  title: string;
  reason: string;
  basis: string;
  refs: readonly string[];
  entryId?: string;
  outlineItemId?: string;
  /** Conflict already deferred to the customer (kept as one conflict item). */
  deferred?: boolean;
  /** Default follow-up question (may be edited by the reviewer). */
  question: string;
}

export interface DerivedGaps {
  coverage: OutlineCoverage;
  missing: readonly GapItem[];
  conflicts: readonly GapItem[];
  customers: readonly GapItem[];
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function firstLine(value: string): string {
  return (
    value
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

function allEntries(catalog: ProjectKnowledgeBase | null): KnowledgeBaseEntry[] {
  if (!catalog) return [];
  return catalog.knowledge.flatMap((category) => category.entries);
}

export function missingGapQuestion(item: OutlineItem): string {
  return `关于「${item.group} · ${item.title}」：目前${item.title}是怎么做的？有哪些异常情况或特殊场景？`;
}

export function conflictGapQuestion(title: string): string {
  return `关于「${title}」：两种说法不一致，实际以哪个为准？在哪些场景适用？`;
}

export function customerGapQuestion(title: string, reason: string): string {
  return `关于「${title}」：${reason || "请客户确认口径与边界。"}`;
}

/**
 * Derives the three gap lists from the current project knowledge base.
 * - missing: outline items not covered;
 * - conflicts: entries with an explicit conflict signal (locked/deprecated
 *   entries never conflict);
 * - customers: pending open questions, excluding the `待客户确认：` OQ written
 *   when a conflict is deferred (that conflict item carries `deferred: true`).
 */
export function deriveGaps(
  catalog: ProjectKnowledgeBase | null,
  changes?: Readonly<Record<string, EntryChangeInfo>> | null,
): DerivedGaps {
  const coverage = buildOutlineCoverage(catalog);
  const groupPercent = new Map<OutlineGroupId, number>();
  for (const group of coverage.groups) groupPercent.set(group.groupId, group.percent);

  const missing: GapItem[] = coverage.missing.map(({ item }) => ({
    id: `GAP-M-${item.id}`,
    kind: "missing",
    title: item.title,
    reason: `提纲「${item.group} · ${item.title}」未覆盖`,
    basis: `组覆盖度 ${groupPercent.get(item.groupId) ?? 0}%`,
    refs: [`提纲:${item.id}`],
    outlineItemId: item.id,
    question: missingGapQuestion(item),
  }));

  const entries = allEntries(catalog);

  const conflicts: GapItem[] = entries
    .filter(
      (entry) => researchEntryChangeKind(entry, changes?.[entry.id] ?? null) === "conflict",
    )
    .map((entry) => {
      const change = changes?.[entry.id] ?? null;
      const reason =
        entry.conflict?.trim() || change?.conflictReason?.trim() || "知识页存在冲突待裁决";
      return {
        id: `GAP-C-${entry.id}`,
        kind: "conflict" as const,
        title: entry.title,
        reason,
        basis: `知识页「${entry.id}」有显式冲突信号`,
        refs: uniqueStrings([
          entry.id,
          ...entry.evidenceRefs.slice(0, 3),
          ...entry.sourceMaterialIds.slice(0, 3),
        ]),
        entryId: entry.id,
        deferred: entry.arbitration === "待客户确认",
        question: conflictGapQuestion(entry.title),
      };
    })
    .sort((left, right) => (left.entryId ?? "").localeCompare(right.entryId ?? ""));

  const customers: GapItem[] = entries
    .filter(
      (entry) =>
        isOpenQuestion(entry) &&
        entry.status === "待确认" &&
        !entry.title.trim().startsWith("待客户确认："),
    )
    .map((entry) => {
      const reason = firstLine(entry.content) || "开放问题待客户确认";
      return {
        id: `GAP-Q-${entry.id}`,
        kind: "customer" as const,
        title: entry.title,
        reason,
        basis: `待确认问题 ${entry.id}`,
        refs: uniqueStrings([entry.id, ...entry.evidenceRefs.slice(0, 3)]),
        entryId: entry.id,
        question: customerGapQuestion(entry.title, reason),
      };
    })
    .sort((left, right) => (left.entryId ?? "").localeCompare(right.entryId ?? ""));

  return { coverage, missing, conflicts, customers };
}

export const GAP_KIND_LABELS: Readonly<Record<GapKind, string>> = {
  missing: "缺失项",
  conflict: "冲突项",
  customer: "待客户确认项",
};

const KIND_BY_LABEL: Readonly<Record<string, GapKind>> = {
  缺失项: "missing",
  冲突项: "conflict",
  待客户确认项: "customer",
};

export type FollowUpKind = GapKind;
export type FollowUpStatus = "open" | "answered";

export interface FollowUpItem {
  /** `P-01`, `P-02`, … (three digits from 100 on). */
  id: string;
  gapId: string;
  kind: FollowUpKind;
  question: string;
  sourceRefs: readonly string[];
  status: FollowUpStatus;
  answerMaterialId?: string;
  answeredAt?: string;
  note?: string;
}

export interface FollowUpClosureRecord {
  date: string;
  itemId: string;
  materialId?: string;
  note: string;
  actor?: string;
}

export interface FollowUpDocMeta {
  projectName: string;
  generatedAt: string;
  materialSnapshot: readonly string[];
  items: readonly FollowUpItem[];
  closure: readonly FollowUpClosureRecord[];
  /** Confirmed requirement identifiers carried in the doc header (optional). */
  relatedRequirements?: readonly string[];
  /** Knowledge ids carried in the doc header (optional; derived from items). */
  sourceKnowledgeIds?: readonly string[];
}

function followUpSequence(id: string): number {
  const match = /^P-(\d+)$/.exec(id);
  return match ? Number(match[1]) : 0;
}

function formatFollowUpId(sequence: number): string {
  return `P-${String(sequence).padStart(2, "0")}`;
}

/**
 * Builds the next follow-up list from the selected gaps. Items whose gapId
 * already exists keep their id and answer state (only the question and source
 * refs refresh); new gaps continue the `P-NN` sequence. Existing items not in
 * the selection are preserved after the selected ones.
 */
export function buildFollowUpItems(input: {
  gaps: readonly GapItem[];
  existing?: readonly FollowUpItem[];
}): FollowUpItem[] {
  const existing = input.existing ?? [];
  const byGapId = new Map(existing.map((item) => [item.gapId, item]));
  let nextSequence = Math.max(0, ...existing.map((item) => followUpSequence(item.id))) + 1;

  const selected: FollowUpItem[] = input.gaps.map((gap) => {
    const current = byGapId.get(gap.id);
    if (current) {
      return {
        ...current,
        kind: gap.kind,
        question: gap.question,
        sourceRefs: gap.refs,
      };
    }
    const item: FollowUpItem = {
      id: formatFollowUpId(nextSequence++),
      gapId: gap.id,
      kind: gap.kind,
      question: gap.question,
      sourceRefs: gap.refs,
      status: "open",
    };
    return item;
  });

  const selectedGapIds = new Set(input.gaps.map((gap) => gap.id));
  const kept = existing.filter((item) => !selectedGapIds.has(item.gapId));
  return [...selected, ...kept];
}

export function followUpDocTitle(projectName: string): string {
  const name = projectName.trim() || "未命名项目";
  return `${FOLLOW_UP_DOC_TITLE_PREFIX}${name}`;
}

export function followUpDocCategory(): string {
  return FOLLOW_UP_DOC_CATEGORY;
}

const KNOWLEDGE_ID_RE = /^(?:BP|BR|TM|RL|PN|OQ)-\d{3,}$/i;

function joinList(values: readonly string[], empty = "无"): string {
  const cleaned = uniqueStrings(values);
  return cleaned.length > 0 ? cleaned.join("、") : empty;
}

function splitList(value: string | undefined): string[] {
  const raw = value?.trim() ?? "";
  if (!raw || raw === "无") return [];
  return uniqueStrings(raw.split(/[、,，]/));
}

function followUpKnowledgeRefs(items: readonly FollowUpItem[]): string[] {
  return uniqueStrings(
    items.flatMap((item) =>
      item.sourceRefs.filter((ref) => KNOWLEDGE_ID_RE.test(ref.trim())),
    ),
  );
}

function followUpSourceLabel(item: FollowUpItem): string {
  return joinList(item.sourceRefs, "无");
}

export function followUpItemLine(item: FollowUpItem): string {
  const checked = item.status === "answered" ? "x" : " ";
  const answered =
    item.status === "answered"
      ? `（已回答：${item.answerMaterialId ?? "—"} · ${item.answeredAt ?? "—"}）`
      : "";
  return `- [${checked}] ${item.id} · ${GAP_KIND_LABELS[item.kind]} · ${item.question}（来源：${followUpSourceLabel(item)}）${answered}`;
}

export function followUpClosureLine(record: FollowUpClosureRecord): string {
  const actor = record.actor?.trim() ? ` · ${record.actor.trim()}` : "";
  return `- ${record.date} · ${record.itemId} · ${record.note}${actor}`;
}

/** Builds the `03 阶段文档` follow-up list document body. */
export function buildFollowUpDocContent(meta: FollowUpDocMeta): string {
  const open = meta.items.filter((item) => item.status === "open").length;
  const answered = meta.items.filter((item) => item.status === "answered").length;
  const knowledgeIds = uniqueStrings([
    ...(meta.sourceKnowledgeIds ?? []),
    ...followUpKnowledgeRefs(meta.items),
  ]);
  const lines: string[] = [
    `- 项目：${meta.projectName.trim() || "未命名项目"}`,
    `- 关联需求：${joinList(meta.relatedRequirements ?? [])}`,
    `- 文档类型：${FOLLOW_UP_DOC_CATEGORY}`,
    `- 状态/版本说明：v1 · 未回答 ${open} / 已回答 ${answered}`,
    `- 来源知识条目：${joinList(knowledgeIds)}`,
    `- 生成日期：${meta.generatedAt}`,
    `- 生成时素材：${joinList(meta.materialSnapshot)}`,
    "",
    "## 正文",
    "",
    "## 追问清单",
    "",
    ...(meta.items.length > 0
      ? meta.items.map(followUpItemLine)
      : ["- 暂无追问项"]),
    "",
    "## 闭环记录",
    "",
    ...(meta.closure.length > 0
      ? meta.closure.map(followUpClosureLine)
      : ["- 暂无闭环记录"]),
    "",
  ];
  return lines.join("\n");
}

function parseHeaderFields(header: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const raw of header.replace(/\r\n?/g, "\n").split("\n")) {
    const match = /^\s*-\s*([^：:]+?)\s*[：:]\s*(.*)$/.exec(raw);
    if (!match) continue;
    const key = match[1]?.trim() ?? "";
    if (!key) continue;
    fields[key] = match[2]?.trim() ?? "";
  }
  return fields;
}

function firstField(fields: Record<string, string>, ...names: string[]): string {
  for (const name of names) {
    if (name in fields) return fields[name] ?? "";
  }
  return "";
}

/** Recovers a deterministic gap id from an item's kind and source refs. */
export function gapIdForFollowUp(kind: FollowUpKind, sourceRefs: readonly string[]): string {
  if (kind === "missing") {
    const outlineRef = sourceRefs.find((ref) => ref.startsWith("提纲:"));
    const outlineId = outlineRef?.slice("提纲:".length) ?? "";
    return outlineId ? `GAP-M-${outlineId}` : "";
  }
  const entryId = sourceRefs.find((ref) => KNOWLEDGE_ID_RE.test(ref.trim())) ?? "";
  if (!entryId) return "";
  return kind === "conflict" ? `GAP-C-${entryId}` : `GAP-Q-${entryId}`;
}

/** Parses a follow-up list document back into its metadata and items. */
export function parseFollowUpDoc(content: string): FollowUpDocMeta {
  const normalized = content.replace(/\r\n?/g, "\n");
  const bodyMatch = /^##\s+正文\s*$/m.exec(normalized);
  const header = bodyMatch && bodyMatch.index !== undefined
    ? normalized.slice(0, bodyMatch.index)
    : normalized;
  const fields = parseHeaderFields(header);
  const rest = bodyMatch && bodyMatch.index !== undefined
    ? normalized.slice(bodyMatch.index + bodyMatch[0].length)
    : "";

  const closureIndex = /^##\s+闭环记录\s*$/m.exec(rest);
  const listSection = closureIndex && closureIndex.index !== undefined
    ? rest.slice(0, closureIndex.index)
    : rest;
  const closureSection = closureIndex && closureIndex.index !== undefined
    ? rest.slice(closureIndex.index + closureIndex[0].length)
    : "";

  const items: FollowUpItem[] = [];
  for (const raw of listSection.split("\n")) {
    const line = raw.trim();
    const match = /^-\s*\[([ xX])\]\s*(P-\d+)\s*·\s*([^·]+?)\s*·\s*(.+)$/.exec(line);
    if (!match) continue;
    const status: FollowUpStatus = match[1]?.toLowerCase() === "x" ? "answered" : "open";
    const id = match[2] ?? "";
    const label = (match[3] ?? "").trim();
    const kind = KIND_BY_LABEL[label];
    if (!kind) continue;
    let remainder = (match[4] ?? "").trim();
    let answerMaterialId: string | undefined;
    let answeredAt: string | undefined;
    const answeredMatch = /（已回答：([^）]*)）\s*$/.exec(remainder);
    if (answeredMatch) {
      remainder = remainder.slice(0, answeredMatch.index).trim();
      const [materialPart, datePart] = (answeredMatch[1] ?? "")
        .split("·")
        .map((part) => part.trim());
      if (materialPart && materialPart !== "—") answerMaterialId = materialPart;
      if (datePart && datePart !== "—") answeredAt = datePart;
    }
    let sourceRefs: string[] = [];
    const sourceMatch = /（来源：([^）]*)）\s*$/.exec(remainder);
    if (sourceMatch) {
      remainder = remainder.slice(0, sourceMatch.index).trim();
      sourceRefs = splitList(sourceMatch[1]);
    }
    items.push({
      id,
      gapId: gapIdForFollowUp(kind, sourceRefs),
      kind,
      question: remainder,
      sourceRefs,
      status,
      ...(answerMaterialId ? { answerMaterialId } : {}),
      ...(answeredAt ? { answeredAt } : {}),
    });
  }

  const closure: FollowUpClosureRecord[] = [];
  for (const raw of closureSection.split("\n")) {
    const line = raw.trim();
    const match = /^-\s*(\d{4}-\d{2}-\d{2})\s*·\s*(P-\d+)\s*·\s*(.+)$/.exec(line);
    if (!match) continue;
    const rest = match[3] ?? "";
    const parts = rest.split("·").map((part) => part.trim());
    const note = parts[0] ?? "";
    const materialMatch = /MAT-\d{3,}/i.exec(rest);
    const materialPart = materialMatch?.[0]?.toUpperCase();
    const restParts = parts.slice(1).filter((part) => part && !/MAT-\d{3,}/i.test(part));
    const actor = restParts.length > 0 ? restParts.join(" · ") : undefined;
    closure.push({
      date: match[1] ?? "",
      itemId: match[2] ?? "",
      ...(materialPart ? { materialId: materialPart } : {}),
      note,
      ...(actor ? { actor } : {}),
    });
  }

  return {
    projectName: firstField(fields, "项目"),
    generatedAt: firstField(fields, "生成日期"),
    materialSnapshot: splitList(firstField(fields, "生成时素材")),
    items,
    closure,
    relatedRequirements: splitList(firstField(fields, "关联需求")),
    sourceKnowledgeIds: splitList(firstField(fields, "来源知识条目")),
  };
}

/** Browser-downloadable Markdown export of the follow-up list. */
export function buildFollowUpExport(input: {
  projectName: string;
  meta: FollowUpDocMeta;
}): string {
  const name = input.projectName.trim() || input.meta.projectName.trim() || "未命名项目";
  const open = input.meta.items.filter((item) => item.status === "open").length;
  const answered = input.meta.items.filter((item) => item.status === "answered").length;
  const knowledgeIds = uniqueStrings([
    ...(input.meta.sourceKnowledgeIds ?? []),
    ...followUpKnowledgeRefs(input.meta.items),
  ]);
  const lines: string[] = [
    `# 追问清单 - ${name}`,
    "",
    `- 项目：${name}`,
    `- 生成日期：${input.meta.generatedAt}`,
    `- 关联需求：${joinList(input.meta.relatedRequirements ?? [])}`,
    `- 来源知识条目：${joinList(knowledgeIds)}`,
    `- 追问项：${input.meta.items.length}（未回答 ${open} / 已回答 ${answered}）`,
    "",
    "## 追问清单",
    "",
    ...(input.meta.items.length > 0
      ? input.meta.items.map(followUpItemLine)
      : ["- 暂无追问项"]),
    "",
    "## 闭环记录",
    "",
    ...(input.meta.closure.length > 0
      ? input.meta.closure.map(followUpClosureLine)
      : ["- 暂无闭环记录"]),
    "",
  ];
  return lines.join("\n");
}

export interface FollowUpMatch {
  itemId: string;
  materialId: string;
  quote: string;
}

const QUESTION_STOPWORDS = [
  "关于",
  "目前",
  "哪些",
  "怎么",
  "情况",
  "怎么做的",
  "有没有",
  "什么",
  "是否",
  "哪些情况",
  "特殊场景",
];

const HAN_SEGMENT_RE = /[一-鿿]{2,}/g;

function questionKeywords(question: string): string[] {
  const segments = question.match(HAN_SEGMENT_RE) ?? [];
  const keywords: string[] = [];
  for (const segment of segments) {
    let cleaned = segment;
    for (const stopword of QUESTION_STOPWORDS) {
      cleaned = cleaned.split(stopword).join(" ");
    }
    for (const part of cleaned.split(/\s+/)) {
      const trimmed = part.trim();
      if (trimmed.length >= 2) keywords.push(trimmed);
    }
  }
  return keywords;
}

function keywordsForItem(
  item: FollowUpItem,
  gaps: readonly GapItem[],
  byId: ReadonlyMap<string, KnowledgeBaseEntry>,
): string[] {
  const keywords: string[] = [];
  const gap = gaps.find((candidate) => candidate.id === item.gapId);
  if (gap) {
    if (gap.title) keywords.push(gap.title);
    if (gap.entryId) {
      const entry = byId.get(gap.entryId);
      if (entry) keywords.push(entry.title);
    }
    if (gap.outlineItemId) {
      const outline = outlineItemById(gap.outlineItemId);
      if (outline) {
        keywords.push(outline.title);
        keywords.push(...outline.keywords);
      }
    }
  }
  keywords.push(...questionKeywords(item.question));
  return uniqueStrings(
    keywords
      .map((keyword) => keyword.trim())
      .filter((keyword) => keyword.length >= 2),
  );
}

function quoteAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 30);
  const end = Math.min(text.length, index + length + 30);
  return text
    .slice(start, end)
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Matches open follow-up items against materials imported after the list's
 * material snapshot. Returns one match per item (first matching material and
 * the first keyword hit); only a hint — a human marks the item answered.
 */
export function matchFollowUpMaterials(input: {
  items: readonly FollowUpItem[];
  materialSnapshot: readonly string[];
  materials: readonly KnowledgeBaseMaterial[];
  gaps: readonly GapItem[];
}): FollowUpMatch[] {
  const snapshot = new Set(input.materialSnapshot);
  const newMaterials = input.materials.filter(
    (material) => snapshot.size === 0 || !snapshot.has(material.materialId),
  );
  if (newMaterials.length === 0) return [];

  const byId = new Map<string, KnowledgeBaseEntry>();
  for (const gap of input.gaps) {
    // Gaps carry titles only; entry titles already feed the keyword list.
    if (gap.entryId && !byId.has(gap.entryId)) {
      byId.set(gap.entryId, {
        id: gap.entryId,
        title: gap.title,
      } as KnowledgeBaseEntry);
    }
  }

  const matches: FollowUpMatch[] = [];
  for (const item of input.items) {
    if (item.status !== "open") continue;
    const keywords = keywordsForItem(item, input.gaps, byId);
    if (keywords.length === 0) continue;
    for (const material of newMaterials) {
      const text = material.searchableText ?? "";
      if (!text.trim()) continue;
      const lower = text.toLowerCase();
      let hit: { index: number; length: number } | null = null;
      for (const keyword of keywords) {
        const index = lower.indexOf(keyword.toLowerCase());
        if (index >= 0 && (hit === null || index < hit.index)) {
          hit = { index, length: keyword.length };
        }
      }
      if (!hit) continue;
      matches.push({
        itemId: item.id,
        materialId: material.materialId,
        quote: quoteAround(text, hit.index, hit.length),
      });
      break;
    }
  }
  return matches;
}

/**
 * Marks one follow-up item answered and appends a closure record. Pure: the
 * caller re-renders the document and saves it through the existing doc API.
 */
export function markFollowUpAnswered(input: {
  meta: FollowUpDocMeta;
  itemId: string;
  materialId?: string;
  actor?: string;
  at?: Date;
}): FollowUpDocMeta {
  const date = input.at ? localISODate(input.at) : localISODate(new Date());
  const item = input.meta.items.find((candidate) => candidate.id === input.itemId);
  if (!item) return input.meta;
  const items = input.meta.items.map((candidate) =>
    candidate.id === input.itemId
      ? {
          ...candidate,
          status: "answered" as const,
          ...(input.materialId ? { answerMaterialId: input.materialId } : {}),
          answeredAt: date,
        }
      : candidate,
  );
  const note = input.materialId
    ? `已在 ${input.materialId} 找到回答`
    : "已标为已回答";
  const closure: FollowUpClosureRecord[] = [
    ...input.meta.closure,
    {
      date,
      itemId: input.itemId,
      ...(input.materialId ? { materialId: input.materialId } : {}),
      note,
      ...(input.actor?.trim() ? { actor: input.actor.trim() } : {}),
    },
  ];
  return { ...input.meta, items, closure };
}

function localISODate(now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
