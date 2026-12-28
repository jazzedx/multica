/**
 * VTX-341 split suggestion artifact (「需求拆分建议」scenario output): turns
 * the existing L0→L1 split drafts / AI `splitSuggestions` into a Feature →
 * Story grouped tree with a per-item source precheck and boundary decisions.
 *
 * Pure model only — it never changes split validation rules (`splitProblems`,
 * `splitDraftIssues`) or the server contract; it reuses `SplitDraftChild` from
 * `split-model.ts` and the source options from `analysis-model.ts`.
 */

import type { AnalysisComment, SplitSourceOption } from "./analysis-model";
import { stageDocForRequirement, type DocsCatalog } from "./model";
import type { SplitDraftChild, SplitSuggestion } from "./split-model";

export type SplitArtifactStoryStatus = "accepted" | "pending" | "merged";

export interface SplitArtifactStory {
  /** Stable position identifier (`S1`, `S2`, …) after ordering. */
  id: string;
  /** Feature group label this story belongs to (empty when ungrouped). */
  feature: string;
  title: string;
  scope: string;
  sources: string[];
  independentAcceptance: boolean;
  independentDelivery: boolean;
  origin: "ai" | "manual";
  /** Optional acceptance wording from AI suggestions or draft snapshots. */
  acceptance?: string;
  /** Target story id when this row was merged as a read-only placeholder. */
  mergedInto?: string;
}

export interface SplitArtifactFeature {
  /** Stable group identifier (`F1`, `F2`, …) in first-seen order. */
  id: string;
  title: string;
  stories: SplitArtifactStory[];
}

export type SplitArtifactPrecheckKind = "missing" | "invalid";

export interface SplitArtifactPrecheckItem {
  id: string;
  storyId: string;
  /** The offending source reference, null when the story has no source at all. */
  source: string | null;
  kind: SplitArtifactPrecheckKind;
}

export type SplitArtifactPrecheckState = "empty" | "passed" | "blocked";

export interface SplitArtifactPrecheck {
  passed: boolean;
  /** Three-way UI state: no stories yet, all sources valid, or gaps to fix. */
  state: SplitArtifactPrecheckState;
  /** Human-readable summary rows of the 来源预检 card. */
  checks: string[];
  items: SplitArtifactPrecheckItem[];
}

export interface SplitArtifactDecision {
  id: string;
  /** `S4「…」是否并入 S3「…」` boundary decision found from overlapping scope. */
  title: string;
  detail: string;
  /** Story that would be merged into the target when accepted. */
  storyId: string;
  targetStoryId: string;
}

export interface SplitArtifactDecisionChoice {
  decisionId: string;
  choice: "merge" | "keep";
}

/** Optional Feature label carried by an AI suggestion (`feature` field). */
export function suggestionFeature(suggestion: SplitSuggestion): string {
  return (suggestion.feature ?? "").trim();
}

/** Converts AI split suggestions into artifact stories keeping their order. */
export function splitArtifactStoriesFromSuggestions(
  suggestions: readonly SplitSuggestion[],
): SplitArtifactStory[] {
  return suggestions.map((suggestion) => ({
    id: "",
    feature: suggestionFeature(suggestion),
    title: suggestion.title.trim(),
    scope: (suggestion.scope ?? "").trim(),
    sources: [...(suggestion.sources ?? [])],
    independentAcceptance: suggestion.independentAcceptance === true,
    independentDelivery: suggestion.independentDelivery === true,
    origin: "ai" as const,
    ...(suggestion.acceptance?.trim() ? { acceptance: suggestion.acceptance.trim() } : {}),
  }));
}

/** Converts a saved draft (confirmed or draft snapshot) into artifact stories. */
export function splitArtifactStoriesFromDraft(
  children: readonly SplitDraftChild[],
): SplitArtifactStory[] {
  return children.map((child) => ({
    id: "",
    feature: (child.feature ?? "").trim(),
    title: child.title.trim(),
    scope: (child.scope ?? "").trim(),
    sources: [...(child.sources ?? [])],
    independentAcceptance: child.independentAcceptance === true,
    independentDelivery: child.independentDelivery === true,
    origin: "ai" as const,
    ...(child.acceptance?.trim() ? { acceptance: child.acceptance.trim() } : {}),
  }));
}

/** Stories that are not merged placeholders, used for checks and creation. */
export function splitArtifactActiveStories(
  stories: readonly SplitArtifactStory[],
): SplitArtifactStory[] {
  return stories.filter((story) => !story.mergedInto?.trim());
}

/** Stories back to the existing draft shape for saving / creating L1 children. */
export function splitArtifactDraftChildren(
  stories: readonly SplitArtifactStory[],
): SplitDraftChild[] {
  return splitArtifactActiveStories(stories).map((story) => ({
    title: story.title,
    ...(story.feature.trim() ? { feature: story.feature.trim() } : {}),
    scope: story.scope,
    exclusions: [],
    affectedQualityAttributes: [],
    sources: [...story.sources],
    independentAcceptance: story.independentAcceptance,
    independentDelivery: story.independentDelivery,
  }));
}

/**
 * Logical split record version derived from real timeline records:
 * confirmed `analysis:split-draft` snapshots count one each, a trailing draft
 * after the last confirmed record adds one pending version. Legacy
 * `analysis:split` confirmation comments only count when no confirmed draft
 * snapshot exists. Returns null when there is no real record at all.
 */
export function splitArtifactVersion(
  comments: readonly AnalysisComment[],
  requirementId: string,
): number | null {
  const wanted = requirementId.trim().toUpperCase();
  if (!wanted) return null;
  const ordered = comments
    .map((comment, index) => ({ comment, index }))
    .sort(
      (left, right) =>
        (left.comment.created_at ?? "").localeCompare(right.comment.created_at ?? "") ||
        left.index - right.index,
    )
    .map((entry) => entry.comment);
  const events: ("draft" | "confirmedDraft" | "legacy")[] = [];
  for (const comment of ordered) {
    const content = (comment.content ?? "").replace(/\r\n?/g, "\n");
    const draftMatch = SPLIT_DRAFT_MARKER.exec(content);
    if (draftMatch) {
      const attributes = markerAttributes(draftMatch[1] ?? "");
      if ((attributes.requirement ?? "").toUpperCase() !== wanted) continue;
      const state = (attributes.state ?? "").toLowerCase();
      if (state === "draft") events.push("draft");
      else if (state === "confirmed") events.push("confirmedDraft");
      continue;
    }
    const confirmMatch = SPLIT_CONFIRM_MARKER.exec(content);
    if (!confirmMatch) continue;
    const attributes = markerAttributes(confirmMatch[1] ?? "");
    if ((attributes.requirement ?? "").toUpperCase() !== wanted) continue;
    if ((attributes.confirmed ?? "").toLowerCase() === "true") events.push("legacy");
  }
  const hasConfirmedDraft = events.includes("confirmedDraft");
  const confirmedCount = events.filter((event) =>
    hasConfirmedDraft ? event === "confirmedDraft" : event === "legacy",
  ).length;
  let lastConfirmed = -1;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    if (hasConfirmedDraft ? event === "confirmedDraft" : event === "legacy") lastConfirmed = index;
  }
  const pendingDraft = events.some(
    (event, index) => event === "draft" && index > lastConfirmed,
  );
  const total = confirmedCount + (pendingDraft ? 1 : 0);
  return total > 0 ? total : null;
}

const SPLIT_DRAFT_MARKER = /<!--\s*analysis:split-draft\s+([^>]*?)\s*-->/;
const SPLIT_CONFIRM_MARKER = /<!--\s*analysis:split\s+([^>]*?)\s*-->/;
const MARKER_ATTRIBUTE = /([a-zA-Z_][\w-]*)=([^\s>]+)/g;

function markerAttributes(raw: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const match of raw.matchAll(MARKER_ATTRIBUTE)) {
    values[match[1] ?? ""] = match[2] ?? "";
  }
  return values;
}

/** Source PRD of the requirement: newest PRD stage doc with a real revision. */
export function splitArtifactPrdSource(
  catalog: DocsCatalog | null,
  requirementId: string,
): { docId: string | null; revision: number } | null {
  if (!catalog) return null;
  const doc = stageDocForRequirement(catalog.stageDocs, requirementId, "PRD");
  if (!doc) return null;
  const revision = doc.revision;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision <= 0) return null;
  return { docId: doc.docId, revision };
}

/** Acceptance summary: explicit text first, booleans as a deterministic fallback. */
export function splitArtifactStoryAcceptance(story: SplitArtifactStory): string | null {
  const explicit = story.acceptance?.trim();
  if (explicit) return explicit;
  const parts: string[] = [];
  if (story.independentAcceptance) parts.push("可独立验收");
  if (story.independentDelivery) parts.push("可独立交付");
  return parts.length > 0 ? parts.join("、") : null;
}

/** Per-story status shared by the tree row and the detail section. */
export function splitArtifactStoryStatus(
  story: SplitArtifactStory,
  decisions: readonly SplitArtifactDecision[],
): SplitArtifactStoryStatus {
  if (story.mergedInto?.trim()) return "merged";
  const pending = decisions.some(
    (decision) => decision.storyId === story.id || decision.targetStoryId === story.id,
  );
  return pending ? "pending" : "accepted";
}

/**
 * Orders stories by smallest deliverable slice: items that are independently
 * acceptable and deliverable first, everything else keeps its original order.
 */
function sortByDeliverable(stories: readonly SplitArtifactStory[]): SplitArtifactStory[] {
  const ranked = stories.map((story, index) => ({ story, index }));
  ranked.sort((left, right) => {
    const leftScore = (left.story.independentAcceptance ? 1 : 0) + (left.story.independentDelivery ? 2 : 0);
    const rightScore =
      (right.story.independentAcceptance ? 1 : 0) + (right.story.independentDelivery ? 2 : 0);
    return rightScore - leftScore || left.index - right.index;
  });
  return ranked.map((entry) => entry.story);
}

export function orderSplitArtifactStories(
  stories: readonly SplitArtifactStory[],
): SplitArtifactStory[] {
  return sortByDeliverable(stories).map((story, index) => ({
    ...story,
    id: `S${index + 1}`,
  }));
}

/** Groups ordered stories into Feature → Story groups preserving first-seen order. */
export function buildSplitArtifactFeatures(
  stories: readonly SplitArtifactStory[],
): SplitArtifactFeature[] {
  const ordered = orderSplitArtifactStories(stories);
  const features: SplitArtifactFeature[] = [];
  const byTitle = new Map<string, SplitArtifactFeature>();
  for (const story of ordered) {
    const title = story.feature.trim();
    let feature = byTitle.get(title);
    if (!feature) {
      feature = { id: `F${features.length + 1}`, title, stories: [] };
      byTitle.set(title, feature);
      features.push(feature);
    }
    feature.stories.push(story);
  }
  // Story identifiers follow the rendered tree order so `S1..Sn` read top-down.
  let position = 0;
  return features.map((feature) => ({
    ...feature,
    stories: feature.stories.map((story) => {
      position += 1;
      return { ...story, id: `S${position}` };
    }),
  }));
}

/** Flattens the Feature → Story tree back to the ordered story list. */
export function flattenSplitArtifactFeatures(
  features: readonly SplitArtifactFeature[],
): SplitArtifactStory[] {
  return features.flatMap((feature) => feature.stories);
}

/**
 * 来源预检: every story needs at least one confirmed source from the project
 * materials / knowledge entries. A reference that no longer resolves is
 * reported as `invalid`; a story with no source as `missing`.
 */
export function splitArtifactPrecheck(
  stories: readonly SplitArtifactStory[],
  options: readonly SplitSourceOption[],
): SplitArtifactPrecheck {
  const activeStories = splitArtifactActiveStories(stories);
  if (activeStories.length === 0) {
    return {
      passed: false,
      state: "empty",
      checks: ["暂无拆分项，无法执行来源预检"],
      items: [],
    };
  }
  const known = new Set(options.map((option) => option.id.trim().toUpperCase()));
  const items: SplitArtifactPrecheckItem[] = [];
  let validRefs = 0;
  let totalRefs = 0;
  let checkedStories = 0;
  for (const story of activeStories) {
    checkedStories += 1;
    const sources = story.sources.map((source) => source.trim()).filter(Boolean);
    if (sources.length === 0) {
      items.push({ id: `${story.id}:missing`, storyId: story.id, source: null, kind: "missing" });
      continue;
    }
    for (const source of sources) {
      totalRefs += 1;
      if (known.has(source.toUpperCase())) {
        validRefs += 1;
        continue;
      }
      items.push({
        id: `${story.id}:invalid:${source}`,
        storyId: story.id,
        source,
        kind: "invalid",
      });
    }
  }
  const checks: string[] = [];
  checks.push(`已校验来源 ${validRefs}/${totalRefs} 条，覆盖 ${checkedStories - items.filter((item) => item.kind === "missing").length}/${checkedStories} 个拆分项`);
  if (items.length > 0) {
    checks.push("逐条补齐或移除无效来源后，才能接受拆分建议");
  }
  const passed = items.length === 0;
  return { passed, state: passed ? "passed" : "blocked", checks, items };
}

const TOKEN_ASCII = /[a-z0-9]+/gi;
const CJK = /[\u4e00-\u9fff]/;

/** Character bigrams of Chinese text plus lower-cased ASCII words. */
export function splitArtifactTokens(text: string): string[] {
  const tokens = new Set<string>();
  for (const word of text.toLowerCase().match(TOKEN_ASCII) ?? []) tokens.add(word);
  const cjk = Array.from(text).filter((char) => CJK.test(char));
  for (let index = 0; index < cjk.length - 1; index += 1) {
    tokens.add(`${cjk[index]}${cjk[index + 1]}`);
  }
  return Array.from(tokens);
}

function similarity(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  let shared = 0;
  for (const token of leftSet) if (rightSet.has(token)) shared += 1;
  const union = leftSet.size + rightSet.size - shared;
  return union === 0 ? 0 : shared / union;
}

const OVERLAP_THRESHOLD = 0.45;

/**
 * 待确认项与边界决策: two stories whose title/scope overlap enough that one may
 * belong inside the other are surfaced as a boundary decision, e.g.
 * 「S4「日志按需展开」是否并入 S3「阶段进度入口」」. The persona never decides
 * on its own — a human picks 并入 or 保持独立.
 */
export function splitArtifactDecisions(
  stories: readonly SplitArtifactStory[],
): SplitArtifactDecision[] {
  const ordered = sortByDeliverable(splitArtifactActiveStories(stories));
  const decisions: SplitArtifactDecision[] = [];
  for (let later = 1; later < ordered.length; later += 1) {
    const candidate = ordered[later]!;
    const candidateText = `${candidate.title} ${candidate.scope}`;
    const candidateTokens = splitArtifactTokens(candidateText);
    for (let earlier = 0; earlier < later; earlier += 1) {
      const target = ordered[earlier]!;
      const targetTokens = splitArtifactTokens(`${target.title} ${target.scope}`);
      if (similarity(candidateTokens, targetTokens) < OVERLAP_THRESHOLD) continue;
      decisions.push({
        id: `${candidate.id}:${target.id}`,
        title: `${candidate.id}「${candidate.title}」是否并入 ${target.id}「${target.title}」`,
        detail: `${candidate.id} 与 ${target.id} 的说明高度重叠，拆开后两者的验收会相互牵连。`,
        storyId: candidate.id,
        targetStoryId: target.id,
      });
      break;
    }
  }
  return decisions;
}

/**
 * Merges `storyId` into `targetStoryId`. The source row stays in place as a
 * read-only placeholder carrying `mergedInto = targetStoryId`; the target
 * absorbs the source's references, scope and independence flags.
 */
export function mergeSplitArtifactStory(
  stories: readonly SplitArtifactStory[],
  storyId: string,
  targetStoryId: string,
): SplitArtifactStory[] {
  const source = stories.find((story) => story.id === storyId);
  const target = stories.find((story) => story.id === targetStoryId);
  if (!source || !target || source.id === target.id) return [...stories];
  if (source.mergedInto || target.mergedInto) return [...stories];
  const mergedSources = [...target.sources];
  for (const ref of source.sources) {
    if (!mergedSources.some((item) => item.toUpperCase() === ref.toUpperCase())) mergedSources.push(ref);
  }
  const mergedScope = [target.scope, source.scope]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("；");
  return stories.map((story) => {
    if (story.id === source.id) return { ...story, mergedInto: targetStoryId };
    if (story.id === target.id) {
      return {
        ...story,
        sources: mergedSources,
        scope: mergedScope,
        independentAcceptance: story.independentAcceptance && source.independentAcceptance,
        independentDelivery: story.independentDelivery && source.independentDelivery,
      };
    }
    return story;
  });
}

/** Whether the split list can be accepted (sources checked, decisions settled). */
export function splitArtifactCanAccept(
  stories: readonly SplitArtifactStory[],
  precheck: SplitArtifactPrecheck,
  decisions: readonly SplitArtifactDecision[],
): boolean {
  return (
    splitArtifactActiveStories(stories).length > 0 && precheck.passed && decisions.length === 0
  );
}
