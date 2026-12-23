import type { WorkbenchRequirement } from "../workbench-model";
import {
  artifactKindForCategory,
  deriveArtifactStatus,
  inlineArtifactRefForKnowledge,
  inlineArtifactRefForStageDoc,
  type InlineArtifactKind,
  type InlineArtifactRef,
  type InlineArtifactStatus,
} from "./inline-artifact-model";
import {
  allKnowledgeEntries,
  type DocsCatalog,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
} from "./model";
import type { PendingDecision } from "./pending-model";
import type { DocsCategoryCounts, DocsCategoryId } from "./shell-model";

/**
 * MULT-188 pure model for the artifact index and global search: the mixed
 * conversation-thread + artifact-chip list and the client-side search index
 * over artifact names, section headings and rule ids. Everything is derived
 * from the loaded catalog, requirement rows and existing doc detail content;
 * no backend search endpoint or invented entry is introduced.
 */

export interface StageDocDetailSnapshot {
  content: string;
  updatedAt: string | null;
}

export interface ArtifactIndexEntry {
  key: string;
  ref: InlineArtifactRef;
  kind: InlineArtifactKind;
  kindLabel: string;
  status: InlineArtifactStatus;
  versionLabel: string;
  category: string;
  updatedAt: string | null;
  updateState: "ready" | "missing" | "loading" | "error";
  relatedRequirements: readonly string[];
  requirementId: string | null;
  requirementTitle: string | null;
  threadKey: string;
  threadTitle: string;
  searchText: string;
}

export interface MixedListThread {
  key: string;
  title: string;
  requirementId: string | null;
  artifacts: ArtifactIndexEntry[];
}

export interface BuildArtifactIndexInput {
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  docDetails?: Readonly<Record<string, StageDocDetailSnapshot | null>>;
  docErrors?: readonly string[];
  docLoading?: boolean;
}

function normalizeId(value: string): string {
  return value.trim().toUpperCase();
}

function requirementLookup(
  requirements: readonly WorkbenchRequirement[],
): ReadonlyMap<string, WorkbenchRequirement> {
  const map = new Map<string, WorkbenchRequirement>();
  for (const row of requirements) map.set(normalizeId(row.id), row);
  return map;
}

function requirementThread(
  rawId: string | undefined,
  lookup: ReadonlyMap<string, WorkbenchRequirement>,
): { id: string; title: string; key: string } | null {
  const id = rawId ? normalizeId(rawId) : "";
  if (!id) return null;
  const row = lookup.get(id);
  return {
    id,
    title: row ? `${row.id} ${row.title}` : id,
    key: `req:${id}`,
  };
}

function threadForEntry(
  relatedRequirements: readonly string[],
  lookup: ReadonlyMap<string, WorkbenchRequirement>,
): { requirementId: string | null; requirementTitle: string | null; threadKey: string; threadTitle: string } {
  for (const raw of relatedRequirements) {
    const thread = requirementThread(raw, lookup);
    if (thread) {
      return {
        requirementId: thread.id,
        requirementTitle: lookup.get(thread.id)?.title ?? null,
        threadKey: thread.key,
        threadTitle: thread.title,
      };
    }
  }
  return {
    requirementId: null,
    requirementTitle: null,
    threadKey: "unlinked",
    threadTitle: "未关联需求的产物",
  };
}

function entryVersionLabel(ref: InlineArtifactRef): string {
  if (ref.kind === "knowledge") return ref.entry?.status || "—";
  return ref.revision !== null && ref.revision > 0 ? `v${ref.revision}` : ref.versionNote || "—";
}

function classifyDocEntry(
  doc: DocsStageDoc,
  lookup: ReadonlyMap<string, WorkbenchRequirement>,
  input: BuildArtifactIndexInput,
): ArtifactIndexEntry {
  const ref = inlineArtifactRefForStageDoc(doc);
  const docId = doc.docId;
  const detail = docId ? input.docDetails?.[docId] : null;
  const updateState: ArtifactIndexEntry["updateState"] = !docId
    ? "missing"
    : detail?.updatedAt
      ? "ready"
      : input.docErrors?.includes(docId)
        ? "error"
        : input.docLoading
          ? "loading"
          : "missing";
  const thread = threadForEntry(doc.relatedRequirements, lookup);
  const status = deriveArtifactStatus(ref, []);
  const searchText = [
    ref.title,
    ref.docId ?? "",
    doc.category,
    doc.versionNote,
    doc.relatedRequirements.join(" "),
    doc.parentRequirement ?? "",
    doc.splitItem ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return {
    key: ref.key,
    ref,
    kind: ref.kind,
    kindLabel: ref.kindLabel,
    status,
    versionLabel: entryVersionLabel(ref),
    category: doc.category,
    updatedAt: detail?.updatedAt ?? null,
    updateState,
    relatedRequirements: doc.relatedRequirements,
    requirementId: thread.requirementId,
    requirementTitle: thread.requirementTitle,
    threadKey: thread.threadKey,
    threadTitle: thread.threadTitle,
    searchText,
  };
}

function classifyKnowledgeEntry(
  entry: DocsKnowledgeEntry,
  categoryTitle: string,
  lookup: ReadonlyMap<string, WorkbenchRequirement>,
  input: BuildArtifactIndexInput,
): ArtifactIndexEntry {
  const ref = inlineArtifactRefForKnowledge(entry, categoryTitle);
  const thread = threadForEntry(entry.relatedRequirements, lookup);
  const status = deriveArtifactStatus(ref, []);
  const searchText = [
    entry.id,
    entry.title,
    categoryTitle,
    entry.source,
    entry.relatedRequirements.join(" "),
  ]
    .join(" ")
    .toLowerCase();
  return {
    key: ref.key,
    ref,
    kind: "knowledge",
    kindLabel: ref.kindLabel,
    status,
    versionLabel: entryVersionLabel(ref),
    category: categoryTitle,
    updatedAt: null,
    updateState: input.docLoading ? "loading" : "missing",
    relatedRequirements: entry.relatedRequirements,
    requirementId: thread.requirementId,
    requirementTitle: thread.requirementTitle,
    threadKey: thread.threadKey,
    threadTitle: thread.threadTitle,
    searchText,
  };
}

/**
 * Flattens the real catalog into index entries that carry the artifact info
 * shown in the mixed list and used as the search index.
 */
export function buildArtifactIndex(input: BuildArtifactIndexInput): ArtifactIndexEntry[] {
  if (!input.catalog) return [];
  const lookup = requirementLookup(input.requirements);
  const docs = input.catalog.stageDocs
    .map((doc) => classifyDocEntry(doc, lookup, input))
    .sort(
      (left, right) =>
        left.threadTitle.localeCompare(right.threadTitle) ||
        kindOrder(left.kind) - kindOrder(right.kind) ||
        left.ref.title.localeCompare(right.ref.title),
    );
  const knowledge = input.catalog.knowledge.flatMap((category) =>
    category.entries.map((entry) =>
      classifyKnowledgeEntry(entry, category.title, lookup, input),
    ),
  );
  return [...docs, ...knowledge];
}

function kindOrder(kind: InlineArtifactKind): number {
  switch (kind) {
    case "prd":
      return 0;
    case "ued":
      return 1;
    case "contract":
      return 2;
    case "stage-doc":
      return 3;
    default:
      return 4;
  }
}

export function categoryMatchesEntry(entry: ArtifactIndexEntry, category: DocsCategoryId): boolean {
  switch (category) {
    case "all":
      return true;
    case "prd":
      return entry.kind === "prd";
    case "ued":
      return entry.kind === "ued";
    case "contract":
      return entry.kind === "contract";
    case "stage-docs":
      return entry.kind !== "knowledge";
    case "knowledge":
      return entry.kind === "knowledge";
    case "pending":
      return true;
  }
}

/** Category counts derived from the same entries the mixed list renders. */
export function buildDocsIndexCounts(
  entries: readonly ArtifactIndexEntry[],
  pendingTotal: number,
): DocsCategoryCounts {
  const count = (category: DocsCategoryId) =>
    entries.filter((entry) => categoryMatchesEntry(entry, category)).length;
  return {
    all: entries.length,
    pending: pendingTotal,
    prd: count("prd"),
    ued: count("ued"),
    contract: count("contract"),
    "stage-docs": count("stage-docs"),
    knowledge: count("knowledge"),
  };
}

/** Orders entries inside a thread: stage docs first, then knowledge. */
function sortEntryForThread(left: ArtifactIndexEntry, right: ArtifactIndexEntry): number {
  return (
    kindOrder(left.kind) - kindOrder(right.kind) ||
    left.ref.title.localeCompare(right.ref.title) ||
    left.key.localeCompare(right.key)
  );
}

/** Builds conversation-thread groups with artifact chips for one category. */
export function buildMixedListThreads(
  entries: readonly ArtifactIndexEntry[],
  category: DocsCategoryId,
): MixedListThread[] {
  const ordered = entries
    .filter((entry) => categoryMatchesEntry(entry, category))
    .sort(
      (left, right) =>
        left.threadKey.localeCompare(right.threadKey) || sortEntryForThread(left, right),
    );
  const threads = new Map<string, MixedListThread>();
  for (const entry of ordered) {
    const existing = threads.get(entry.threadKey);
    if (existing) {
      existing.artifacts.push(entry);
      continue;
    }
    threads.set(entry.threadKey, {
      key: entry.threadKey,
      title: entry.threadTitle,
      requirementId: entry.requirementId,
      artifacts: [entry],
    });
  }
  return [...threads.values()];
}

function pendingThreadKey(decision: PendingDecision): {
  key: string;
  title: string;
  requirementId: string | null;
} {
  if (decision.kind === "gate") {
    return {
      key: `req:${normalizeId(decision.requirementId)}`,
      title: `${decision.requirementId} ${decision.requirementTitle}`.trim(),
      requirementId: decision.requirementId,
    };
  }
  const relatedId = decision.relatedRequirements.find((id) => id.trim().length > 0);
  if (relatedId) {
    return {
      key: `req:${normalizeId(relatedId)}`,
      title: normalizeId(relatedId),
      requirementId: normalizeId(relatedId),
    };
  }
  return {
    key: decision.kind === "oq" ? "pending:oq" : "pending:knowledge",
    title: decision.kind === "oq" ? "未决 OQ" : "待确认知识",
    requirementId: null,
  };
}

export interface PendingDecisionThread {
  key: string;
  title: string;
  requirementId: string | null;
  decisions: PendingDecision[];
  artifacts: ArtifactIndexEntry[];
}

/** Groups pending decisions by their real requirement/kind thread with chips. */
export function buildPendingDecisionThreads(
  decisions: readonly PendingDecision[],
  entries: readonly ArtifactIndexEntry[],
): PendingDecisionThread[] {
  const entriesByKey = new Map(entries.map((entry) => [entry.key, entry]));
  const byKey = new Map<string, PendingDecisionThread>();
  const lookup = requirementLookup([]);
  for (const decision of decisions) {
    const thread = pendingThreadKey(decision);
    const keyForRequirement = thread.requirementId ? `req:${normalizeId(thread.requirementId)}` : thread.key;
    let group = byKey.get(keyForRequirement);
    if (!group) {
      const entryForTitle = entries.find(
        (entry) =>
          entry.requirementId !== null &&
          normalizeId(entry.requirementId) === normalizeId(thread.requirementId ?? ""),
      );
      const title =
        thread.requirementId !== null
          ? (entryForTitle?.threadTitle ??
            requirementThread(thread.requirementId, lookup)?.title ??
            thread.title)
          : thread.title;
      group = {
        key: keyForRequirement,
        title,
        requirementId: thread.requirementId,
        decisions: [],
        artifacts: [],
      };
      byKey.set(keyForRequirement, group);
    }
    group.decisions.push(decision);
    const artifactKey =
      decision.jump?.ref.key ??
      (decision.kind === "gate"
        ? decision.relatedDoc?.docId
          ? `doc:${decision.relatedDoc.docId}`
          : null
        : `entry:${decision.entry.id}`);
    const artifact = artifactKey ? entriesByKey.get(artifactKey) : undefined;
    if (artifact && !group.artifacts.some((existing) => existing.key === artifact.key)) {
      group.artifacts.push(artifact);
    }
  }
  return [...byKey.values()];
}

export type DocsSearchResultType = "artifact" | "section" | "rule";
export type DocsSearchTypeFilter = "all" | DocsSearchResultType;

export interface DocsSearchResult {
  id: string;
  type: DocsSearchResultType;
  title: string;
  snippet: string;
  locateId: string | null;
  ref: InlineArtifactRef;
  artifactTitle: string;
  kindLabel: string;
  threadTitle: string;
  requirementId: string | null;
  searchText: string;
}

export interface DocsSearchIndex {
  entries: ArtifactIndexEntry[];
  results: DocsSearchResult[];
  partial: boolean;
}

export interface BuildDocsSearchIndexInput extends BuildArtifactIndexInput {
  docDetails?: Readonly<Record<string, StageDocDetailSnapshot | null>>;
}

const RULE_ID_PATTERN = /\b(?:R|FR|BR|M|OQ|NFR|AC|BIZ|BP)-\d{1,4}\b/g;

function excerptLine(value: string, max = 140): string {
  const clean = value
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

export interface DocOutlineHeading {
  level: number;
  text: string;
  snippet: string;
}

export interface DocOutlineRule {
  id: string;
  snippet: string;
}

/** Extracts real markdown headings and rule ids from one document body. */
export function extractDocOutline(content: string): {
  headings: DocOutlineHeading[];
  rules: DocOutlineRule[];
} {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const headings: DocOutlineHeading[] = [];
  const rulesById = new Map<string, string>();
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    const line = raw.trim();
    if (!line || line.startsWith("<!--")) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const text = (heading[2] ?? "").trim();
      if (text && text !== "正文") {
        let snippet = "";
        for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
          const next = (lines[cursor] ?? "").trim();
          if (!next || next.startsWith("<!--")) continue;
          if (/^#{1,6}\s+/.test(next)) break;
          snippet = excerptLine(next);
          break;
        }
        headings.push({ level: (heading[1] ?? "#").length, text, snippet });
      }
    }
    for (const match of line.matchAll(RULE_ID_PATTERN)) {
      const id = (match[0] ?? "").trim().toUpperCase();
      if (!id || rulesById.has(id)) continue;
      rulesById.set(id, excerptLine(line));
    }
  }
  return {
    headings,
    rules: [...rulesById.entries()].map(([id, snippet]) => ({ id, snippet })),
  };
}

/** Builds the client-side search index from real loaded content. */
export function buildDocsSearchIndex(input: BuildDocsSearchIndexInput): DocsSearchIndex {
  const entries = buildArtifactIndex(input);
  const results: DocsSearchResult[] = [];
  let partial = false;
  const seen = new Set<string>();
  const push = (result: DocsSearchResult) => {
    if (seen.has(result.id)) return;
    seen.add(result.id);
    results.push(result);
  };

  for (const entry of entries) {
    const base = {
      ref: entry.ref,
      artifactTitle: entry.ref.title,
      kindLabel: entry.kindLabel,
      threadTitle: entry.threadTitle,
      requirementId: entry.requirementId,
    };
    const artifactSnippet = [
      entry.kindLabel,
      `状态：${entry.status}`,
      `版本：${entry.versionLabel}`,
      entry.relatedRequirements.length > 0
        ? `关联需求：${entry.relatedRequirements.join("、")}`
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
    push({
      id: `artifact:${entry.key}`,
      type: "artifact",
      title: entry.ref.title,
      snippet: artifactSnippet,
      locateId: null,
      ...base,
      searchText: entry.searchText,
    });

    if (entry.kind === "knowledge" && entry.ref.entry) {
      const knowledge = entry.ref.entry;
      const ruleLike = new RegExp(`^${RULE_ID_PATTERN.source}$`, "i").test(knowledge.id);
      if (ruleLike) {
        const snippet = excerptLine(
          [knowledge.title, knowledge.content, knowledge.condition, knowledge.action]
            .map((value) => value.trim())
            .filter(Boolean)
            .join(" · "),
        );
        push({
          id: `rule:${entry.key}:${knowledge.id}`,
          type: "rule",
          title: `${knowledge.id} ${knowledge.title}`.trim(),
          snippet,
          locateId: knowledge.id,
          ...base,
          searchText: `${knowledge.id} ${knowledge.title} ${knowledge.content} ${knowledge.condition} ${knowledge.action} ${knowledge.exception}`.toLowerCase(),
        });
      }
      continue;
    }

    const docId = entry.ref.docId;
    const detail = docId ? input.docDetails?.[docId] : null;
    const content = detail?.content ?? "";
    if (!content) {
      if (docId) partial = true;
      continue;
    }
    const outline = extractDocOutline(content);
    for (const heading of outline.headings) {
      push({
        id: `section:${entry.key}:${heading.text}`,
        type: "section",
        title: heading.text,
        snippet: heading.snippet,
        locateId: heading.text,
        ...base,
        searchText: `${heading.text} ${heading.snippet}`.toLowerCase(),
      });
    }
    for (const rule of outline.rules) {
      push({
        id: `rule:${entry.key}:${rule.id}`,
        type: "rule",
        title: rule.id,
        snippet: rule.snippet,
        locateId: rule.id,
        ...base,
        searchText: `${rule.id} ${rule.snippet}`.toLowerCase(),
      });
    }
  }
  return { entries, results, partial };
}

const SEARCH_TYPE_ORDER: Readonly<Record<DocsSearchResultType, number>> = {
  artifact: 0,
  section: 1,
  rule: 2,
};

export function searchDocsIndex(
  index: DocsSearchIndex,
  rawQuery: string,
  filter: DocsSearchTypeFilter = "all",
): DocsSearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const tokens = query.split(/\s+/).filter(Boolean);
  const scored: { result: DocsSearchResult; score: number }[] = [];
  for (const result of index.results) {
    if (filter !== "all" && result.type !== filter) continue;
    const haystack = result.searchText;
    if (!tokens.every((token) => haystack.includes(token))) continue;
    const title = result.title.toLowerCase();
    const locate = (result.locateId ?? "").toLowerCase();
    let score = 10;
    if (locate === query || title === query) score = 100;
    else if (locate.startsWith(query) || title.startsWith(query)) score = 60;
    if (result.type === "rule" && tokens.some((token) => locate.startsWith(token))) score += 15;
    scored.push({ result, score });
  }
  return scored
    .sort(
      (left, right) =>
        right.score - left.score ||
        SEARCH_TYPE_ORDER[left.result.type] - SEARCH_TYPE_ORDER[right.result.type] ||
        left.result.title.localeCompare(right.result.title) ||
        left.result.id.localeCompare(right.result.id),
    )
    .map(({ result }) => result);
}

export interface GroupedSearchResults {
  type: DocsSearchResultType;
  results: DocsSearchResult[];
}

export function groupSearchResults(
  results: readonly DocsSearchResult[],
): GroupedSearchResults[] {
  const groups: GroupedSearchResults[] = [];
  for (const type of ["artifact", "section", "rule"] as const) {
    const items = results.filter((result) => result.type === type);
    if (items.length > 0) groups.push({ type, results: items });
  }
  return groups;
}

/** Resolves the real ref for a catalog knowledge entry (used by tests + UI). */
export function knowledgeEntryRefs(catalog: DocsCatalog | null): InlineArtifactRef[] {
  if (!catalog) return [];
  return catalog.knowledge.flatMap((category) =>
    category.entries.map((entry) => inlineArtifactRefForKnowledge(entry, category.title)),
  );
}

/** Re-exported for callers that classify a doc category like Stage 2 cards. */
export function artifactKindOf(doc: DocsStageDoc): InlineArtifactKind {
  return artifactKindForCategory(doc.category, doc.docTitle);
}

/** All knowledge entries are exposed only for lookup parity with the catalog. */
export function knowledgeEntries(catalog: DocsCatalog | null): DocsKnowledgeEntry[] {
  return allKnowledgeEntries(catalog);
}
