/**
 * Knowledge layer (LLM wiki) pure model helpers: page state, wiki links and
 * backlinks, evidence refs, filtering, index sections and quality lint. All
 * functions are derived from the project knowledge-base catalog and stay
 * project-scoped by construction.
 */
import type {
  EntryChangeInfo,
  KnowledgeBaseChanges,
  KnowledgeBaseEntry,
  ProjectKnowledgeBase,
} from "./model";
import { parseEvidenceRef, type EvidenceRef } from "./evidence-references";

export const KNOWLEDGE_PAGE_STATES = ["待核实", "已确认", "有冲突", "已废弃"] as const;
export type KnowledgePageState = (typeof KNOWLEDGE_PAGE_STATES)[number];

export const KNOWLEDGE_SECONDARY_TYPES: Readonly<Record<string, readonly string[]>> = {
  business_process: ["系统", "数据对象"],
  pain_goal: ["风险"],
};

export const FLOW_STAGES = ["AS-IS", "TO-BE"] as const;
export type FlowStage = (typeof FLOW_STAGES)[number];

/** Pages pending verification longer than this many days are reported as stale. */
export const LINT_STALE_DAYS = 14;

/** The six knowledge categories in reading order. */
export const KNOWLEDGE_CATEGORIES = [
  { key: "business_process", title: "业务流程" },
  { key: "business_rule", title: "业务规则" },
  { key: "business_term", title: "业务术语" },
  { key: "role_responsibility", title: "角色与职责" },
  { key: "pain_goal", title: "业务痛点与目标" },
  { key: "open_question", title: "待确认问题" },
] as const;

export interface WikiLink {
  /** Link target title (trimmed inner text). */
  title: string;
  /** Offset of the `[[` in the source text. */
  index: number;
  /** Length of the full `[[...]]` match. */
  length: number;
  /** The full `[[...]]` text. */
  raw: string;
}

export interface PageRef {
  id: string;
  title: string;
  categoryKey: string;
  categoryTitle: string;
  entry: KnowledgeBaseEntry;
}

export interface Backlink {
  sourceId: string;
  sourceTitle: string;
  snippet: string;
}

export interface EvidenceSummary {
  refs: EvidenceRef[];
  invalid: string[];
  materialFallback: string[];
}

export const KNOWLEDGE_STATUS_FILTERS = ["all", "pending", "confirmed", "conflict", "deprecated"] as const;
export type KnowledgeStatusFilter = (typeof KNOWLEDGE_STATUS_FILTERS)[number];
export type KnowledgeStatus = Exclude<KnowledgeStatusFilter, "all">;
export type KnowledgeChangeFacet = "all" | "added" | "revised";
export interface KnowledgeFilterState {
  status: KnowledgeStatusFilter;
  change: KnowledgeChangeFacet;
}

const PAGE_STATE_TO_STATUS: Readonly<Record<KnowledgePageState, KnowledgeStatus>> = {
  待核实: "pending",
  已确认: "confirmed",
  有冲突: "conflict",
  已废弃: "deprecated",
};

/** Single status definition: direct mapping over pageState(). */
export function knowledgeStatus(
  entry: KnowledgeBaseEntry,
  change?: EntryChangeInfo | null,
): KnowledgeStatus {
  return PAGE_STATE_TO_STATUS[pageState(entry, change)];
}

/**
 * Two orthogonal dimensions intersected: page status (pending/confirmed/
 * conflict/deprecated) and AI change facet (added/revised, live pages only).
 */
export function matchesKnowledgeFilter(
  entry: KnowledgeBaseEntry,
  change: EntryChangeInfo | null | undefined,
  filter: KnowledgeFilterState,
): boolean {
  if (filter.status !== "all" && knowledgeStatus(entry, change) !== filter.status) return false;
  if (filter.change !== "all") {
    if ((entry.status ?? "").trim() === "已废弃") return false;
    if (change?.change !== filter.change) return false;
  }
  return true;
}

export function knowledgeStatusCounts(
  pages: readonly PageRef[],
  changes?: Readonly<Record<string, EntryChangeInfo>>,
): Record<KnowledgeStatusFilter, number> {
  const counts: Record<KnowledgeStatusFilter, number> = {
    all: pages.length,
    pending: 0,
    confirmed: 0,
    conflict: 0,
    deprecated: 0,
  };
  for (const page of pages) {
    counts[knowledgeStatus(page.entry, changes?.[page.id] ?? null)] += 1;
  }
  return counts;
}

export function knowledgeChangeCounts(
  pages: readonly PageRef[],
  changes?: Readonly<Record<string, EntryChangeInfo>>,
): Record<KnowledgeChangeFacet, number> {
  const counts: Record<KnowledgeChangeFacet, number> = { all: 0, added: 0, revised: 0 };
  for (const page of pages) {
    if ((page.entry.status ?? "").trim() === "已废弃") continue;
    counts.all += 1;
    const kind = changes?.[page.id]?.change;
    if (kind === "added" || kind === "revised") counts[kind] += 1;
  }
  return counts;
}

export interface KnowledgePageFilter {
  search?: string;
  categoryKey?: string;
  secondaryType?: string;
  flowStage?: string;
  status?: KnowledgeStatusFilter;
  change?: KnowledgeChangeFacet;
}

export interface KnowledgeIndexSection {
  categoryKey: string;
  categoryTitle: string;
  pages: PageRef[];
  empty: boolean;
}

export interface LintItem {
  entryId: string;
  title: string;
  categoryKey: string;
  categoryTitle: string;
  /** Days since the page was last updated / confirmed (stale only). */
  days?: number;
}

export interface KnowledgeLintResult {
  noEvidence: LintItem[];
  conflict: LintItem[];
  orphan: LintItem[];
  stale: LintItem[];
}

function normalizeTitle(value: string): string {
  return value
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, " ")
    .trim()
    .toLowerCase();
}

/** Whether `value` is an accepted 二级类型 for the given category. Empty is valid. */
export function validSecondaryType(categoryKey: string, value: string): boolean {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return true;
  const allowed = KNOWLEDGE_SECONDARY_TYPES[categoryKey.trim()] ?? [];
  return allowed.includes(trimmed);
}

/** Whether `value` is an accepted 流程阶段 for the given category. Empty is valid. */
export function validFlowStage(categoryKey: string, value: string): boolean {
  const trimmed = (value ?? "").trim().toUpperCase();
  if (!trimmed) return true;
  if (categoryKey.trim() !== "business_process") return false;
  return (FLOW_STAGES as readonly string[]).includes(trimmed);
}

/** Display state of a knowledge page: 已废弃 > 有冲突 > 已确认 > 待核实. */
export function pageState(
  entry: Pick<KnowledgeBaseEntry, "status" | "arbitration">,
  change?: Pick<EntryChangeInfo, "change" | "conflict"> | null,
): KnowledgePageState {
  if ((entry.status ?? "").trim() === "已废弃") return "已废弃";
  const conflict = change?.conflict === true || change?.change === "conflict";
  const arbitration = (entry.arbitration ?? "").trim();
  const deferred = arbitration === "待客户确认";
  if (conflict && (!arbitration || deferred)) return "有冲突";
  if ((entry.status ?? "").trim() === "已确认") return "已确认";
  return "待核实";
}

const WIKI_LINK_RE = /\[\[([^[\]\n]{1,80})\]\]/g;

/** Extract `[[页面标题]]` links from text, in source order. */
export function parseWikiLinks(text: string): WikiLink[] {
  const source = text ?? "";
  const links: WikiLink[] = [];
  WIKI_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WIKI_LINK_RE.exec(source)) !== null) {
    const title = match[1]!.trim();
    if (!title) continue;
    links.push({ title, index: match.index, length: match[0].length, raw: match[0] });
  }
  return links;
}

/** Resolve a `[[...]]` link to a live (non-deprecated) page of the same project. */
export function resolveWikiLink(link: WikiLink, pages: readonly PageRef[]): PageRef | null {
  const wanted = normalizeTitle(link.title);
  if (!wanted) return null;
  let found: PageRef | null = null;
  for (const page of pages) {
    if ((page.entry.status ?? "").trim() === "已废弃") continue;
    if (normalizeTitle(page.title) !== wanted) continue;
    if (!found || page.id < found.id) found = page;
  }
  return found;
}

/** All pages of the project catalog, in category order. */
export function buildPageCatalog(catalog: ProjectKnowledgeBase | null | undefined): PageRef[] {
  if (!catalog) return [];
  const pages: PageRef[] = [];
  for (const category of catalog.knowledge) {
    for (const entry of category.entries) {
      pages.push({
        id: entry.id,
        title: entry.title || entry.id,
        categoryKey: category.key,
        categoryTitle: category.title,
        entry,
      });
    }
  }
  return pages;
}

/** Texts that may carry wiki links: 摘要 (content), 要点 and 详细说明. */
export function pageLinkTexts(entry: KnowledgeBaseEntry): string[] {
  return [entry.content, ...(entry.keyPoints ?? []), entry.details].filter(
    (text): text is string => typeof text === "string" && text.trim().length > 0,
  );
}

function snippetAround(text: string, index: number, length: number): string {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  let lineEnd = text.indexOf("\n", index + length);
  if (lineEnd < 0) lineEnd = text.length;
  const line = text.slice(lineStart, lineEnd);
  const localIndex = index - lineStart;
  const start = Math.max(0, localIndex - 24);
  const end = Math.min(line.length, localIndex + length + 24);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < line.length ? "…" : "";
  return `${prefix}${line.slice(start, end).trim()}${suffix}`;
}

/** Group every incoming link by target page id. */
export function buildBacklinkIndex(pages: readonly PageRef[]): Map<string, Backlink[]> {
  const index = new Map<string, Backlink[]>();
  const seen = new Set<string>();
  for (const source of pages) {
    for (const text of pageLinkTexts(source.entry)) {
      for (const link of parseWikiLinks(text)) {
        const target = resolveWikiLink(link, pages);
        if (!target || target.id === source.id) continue;
        const key = `${target.id}\u0000${source.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const list = index.get(target.id) ?? [];
        list.push({
          sourceId: source.id,
          sourceTitle: source.title,
          snippet: snippetAround(text, link.index, link.length),
        });
        index.set(target.id, list);
      }
    }
  }
  for (const list of index.values()) {
    list.sort((left, right) => left.sourceTitle.localeCompare(right.sourceTitle, "zh-Hans-CN"));
  }
  return index;
}

const MATERIAL_ID_RE = /MAT-\d{3,}/gi;

/** Split a page's evidence refs into valid refs, invalid raw values and material fallbacks. */
export function parseEntryEvidence(
  entry: Pick<KnowledgeBaseEntry, "evidenceRefs" | "source">,
): EvidenceSummary {
  const refs: EvidenceRef[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const raw of entry.evidenceRefs ?? []) {
    const text = (raw ?? "").trim();
    if (!text) continue;
    const parsed = parseEvidenceRef(text);
    if (!parsed) {
      if (!invalid.includes(text)) invalid.push(text);
      continue;
    }
    const key = `${parsed.materialId}#${parsed.anchor}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(parsed);
  }
  const materialFallback: string[] = [];
  for (const match of (entry.source ?? "").match(MATERIAL_ID_RE) ?? []) {
    const id = match.toUpperCase();
    if (!materialFallback.includes(id)) materialFallback.push(id);
  }
  return { refs, invalid, materialFallback };
}

/** Filter pages by search text, category, secondary type, flow stage and state. */
export function filterKnowledgePages(
  pages: readonly PageRef[],
  filter: KnowledgePageFilter,
  changes?: Readonly<Record<string, EntryChangeInfo>> | null,
): PageRef[] {
  const search = (filter.search ?? "").trim().toLowerCase();
  const categoryKey = (filter.categoryKey ?? "").trim();
  const secondaryType = (filter.secondaryType ?? "").trim();
  const flowStage = (filter.flowStage ?? "").trim().toUpperCase();
  const status = filter.status ?? "all";
  const change = filter.change ?? "all";
  const statusActive = status !== "all";
  const changeActive = change !== "all";
  return pages.filter((page) => {
    if (categoryKey && page.categoryKey !== categoryKey) return false;
    if (secondaryType && (page.entry.secondaryType ?? "") !== secondaryType) return false;
    if (flowStage && (page.entry.flowStage ?? "").toUpperCase() !== flowStage) return false;
    if (
      (statusActive || changeActive) &&
      !matchesKnowledgeFilter(page.entry, changes?.[page.id] ?? null, { status, change })
    ) {
      return false;
    }
    if (search) {
      const haystack = [
        page.entry.id,
        page.entry.title,
        page.entry.content,
        page.entry.details,
        ...(page.entry.keyPoints ?? []),
        page.entry.owner,
      ]
        .join("\n")
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
}

/** Fixed six-category index sections, including empty categories. */
export function buildKnowledgeIndex(catalog: ProjectKnowledgeBase | null | undefined): KnowledgeIndexSection[] {
  const pages = buildPageCatalog(catalog);
  const titlesByKey = new Map<string, string>();
  for (const category of catalog?.knowledge ?? []) {
    if (category.key) titlesByKey.set(category.key, category.title || category.key);
  }
  const sections: KnowledgeIndexSection[] = [];
  for (const category of KNOWLEDGE_CATEGORIES) {
    const sectionPages = pages.filter((page) => page.categoryKey === category.key);
    sections.push({
      categoryKey: category.key,
      categoryTitle: titlesByKey.get(category.key) ?? category.title,
      pages: sectionPages,
      empty: sectionPages.length === 0,
    });
  }
  return sections;
}

function parseDate(value: string): number | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  const time = Date.parse(trimmed);
  return Number.isFinite(time) ? time : null;
}

/** Days since the page was updated (falls back to confirmedAt); null when unknown. */
export function lintDaysSince(
  entry: Pick<KnowledgeBaseEntry, "updatedAt" | "confirmedAt">,
  now: Date = new Date(),
): number | null {
  const time = parseDate(entry.updatedAt) ?? parseDate(entry.confirmedAt);
  if (time === null) return null;
  return Math.floor((now.getTime() - time) / 86400000);
}

/** Compute the four quality lint groups over the project catalog. */
export function computeKnowledgeLint(
  catalog: ProjectKnowledgeBase | null | undefined,
  changes: KnowledgeBaseChanges | null | undefined,
  now: Date,
): KnowledgeLintResult {
  const result: KnowledgeLintResult = { noEvidence: [], conflict: [], orphan: [], stale: [] };
  if (!catalog) return result;
  const allPages = buildPageCatalog(catalog);
  const backlinks = buildBacklinkIndex(allPages);
  const livePages = allPages.filter((page) => (page.entry.status ?? "").trim() !== "已废弃");
  for (const page of livePages) {
    const state = pageState(page.entry, changes?.entries[page.id]);
    const item: LintItem = {
      entryId: page.id,
      title: page.title,
      categoryKey: page.categoryKey,
      categoryTitle: page.categoryTitle,
    };
    const evidence = parseEntryEvidence(page.entry);
    if (evidence.refs.length === 0 && evidence.materialFallback.length === 0) {
      result.noEvidence.push(item);
    }
    if (state === "有冲突") {
      result.conflict.push(item);
    }
    const outgoing = pageLinkTexts(page.entry).some((text) =>
      parseWikiLinks(text).some((link) => resolveWikiLink(link, allPages) !== null),
    );
    const incoming = backlinks.get(page.id)?.length ?? 0;
    if (!outgoing && incoming === 0) {
      result.orphan.push(item);
    }
    if (state === "待核实") {
      const days = lintDaysSince(page.entry, now);
      if (days !== null && days > LINT_STALE_DAYS) {
        result.stale.push({ ...item, days });
      }
    }
  }
  return result;
}
