/**
 * Evidence layer (资料) pure model helpers: parse state, paragraph splitting,
 * anchors, speaker recognition and material aggregation. Anchors are derived
 * from the immutable original text, so they stay stable without a paragraph table.
 */
import type { KnowledgeBaseMaterial } from "./model";

export const MATERIAL_PARSE_STATUSES = ["导入中", "解析中", "已解析", "解析失败"] as const;
export type MaterialParseStatus = (typeof MATERIAL_PARSE_STATUSES)[number];

export type MaterialStatusFilter = "all" | "failed" | "parsing" | "importing" | "ready";

/** Four-state parse filter for the materials list. */
export function materialMatchesStatus(
  material: KnowledgeBaseMaterial,
  filter: MaterialStatusFilter,
): boolean {
  if (filter === "all") return true;
  const status = parseMaterialMeta(material).status;
  if (filter === "failed") return status === "解析失败";
  if (filter === "parsing") return status === "解析中";
  if (filter === "importing") return status === "导入中";
  return status === "已解析";
}

export const UNKNOWN_SPEAKER = "未识别发言人";
export const UNTAGGED_TOPIC = "未归类";
export const INTERVIEWER_SPEAKERS = ["访谈人", "主持人", "记录人", "提问者"] as const;

export type MaterialAggregateMode = "material" | "topic" | "speaker";

export interface MaterialParseMeta {
  status: MaterialParseStatus;
  progress: number;
  error: string;
  method: "" | "自动" | "补录";
  updatedAt: string;
  originalSource: "" | "导入" | "补录";
}

export interface MaterialParagraph {
  anchor: string;
  label: string;
  section?: string;
  speaker: string;
  role: string;
  text: string;
  start: number;
  end: number;
}

export interface MaterialGroup {
  key: string;
  title: string;
  count: number;
  materials: KnowledgeBaseMaterial[];
}

function normalizeStatus(value: string | undefined): MaterialParseStatus {
  const trimmed = (value ?? "").trim();
  if ((MATERIAL_PARSE_STATUSES as readonly string[]).includes(trimmed)) {
    return trimmed as MaterialParseStatus;
  }
  return "已解析";
}

/**
 * Parse state of a material. Missing / unknown values fall back to parsed so
 * legacy materials (written before the evidence layer) stay usable.
 */
export function parseMaterialMeta(
  material: Pick<KnowledgeBaseMaterial, "parseStatus" | "parseProgress" | "parseError" | "parseMethod" | "parseUpdatedAt" | "originalSource">,
): MaterialParseMeta {
  const rawStatus = (material.parseStatus ?? "").trim();
  const status = normalizeStatus(rawStatus);
  const progressRaw = material.parseProgress ?? 0;
  const progress = status === "已解析" && rawStatus === "" ? 100 : Math.max(0, Math.min(100, Math.round(progressRaw)));
  const method = (material.parseMethod ?? "").trim();
  const source = (material.originalSource ?? "").trim();
  return {
    status,
    progress,
    error: (material.parseError ?? "").trim(),
    method: method === "自动" || method === "补录" ? method : "",
    updatedAt: (material.parseUpdatedAt ?? "").trim(),
    originalSource: source === "导入" || source === "补录" ? source : "",
  };
}

/** A material can be used as an extraction source once it has finished parsing. */
export function isMaterialParseReady(
  material: Pick<KnowledgeBaseMaterial, "parseStatus">,
): boolean {
  const raw = (material.parseStatus ?? "").trim();
  if (!raw) return true;
  if (raw === "导入中" || raw === "解析中" || raw === "解析失败") return false;
  return true;
}

const HEADING_LINE = /^(?:#{1,6}\s+.*|§\d+(?:\.\d+)*\s*.*|\d+(?:\.\d+)+\s+\S.{0,39})$/;
const SECTION_MARK = /^(§\d+(?:\.\d+)*)/;
const SPEAKER_PREFIX = /^([\u4e00-\u9fa5A-Za-z·]{1,12})(?:[（(]([^）)]{1,10})[）)])?[：:]\s*/;

function codePoints(text: string): string[] {
  return Array.from(text);
}

function sectionOfHeading(line: string): string | undefined {
  const marked = SECTION_MARK.exec(line);
  if (marked?.[1]) return marked[1];
  const numbered = /^(\d+(?:\.\d+)+)\s+/.exec(line);
  if (numbered?.[1]) return `§${numbered[1]}`;
  const hashed = /^#{1,6}\s+(.+)$/.exec(line);
  if (hashed?.[1]) return hashed[1].trim();
  return undefined;
}

function speakerFromBlock(
  block: string,
  fallbackSpeaker: string,
): { speaker: string; role: string; text: string } {
  const match = SPEAKER_PREFIX.exec(block);
  if (match?.[1]) {
    const name = match[1];
    if ((INTERVIEWER_SPEAKERS as readonly string[]).includes(name)) {
      return { speaker: name, role: match[2] ?? "", text: block.slice(match[0].length).trim() };
    }
    return { speaker: name, role: match[2] ?? "", text: block.slice(match[0].length).trim() };
  }
  const fallback = fallbackSpeaker.trim();
  return { speaker: fallback || UNKNOWN_SPEAKER, role: "", text: block };
}

/**
 * Split the immutable original text into anchored paragraphs. Paragraphs are
 * separated by blank lines; heading blocks update the current section and are
 * not emitted as paragraphs. Offsets are rune based (same unit as citations).
 */
export function splitMaterialParagraphs(
  text: string,
  fallbackSpeaker = "",
): MaterialParagraph[] {
  const normalized = (text ?? "").replace(/\r\n?/g, "\n");
  const blocks: { raw: string; start: number }[] = [];
  const lines = normalized.split("\n");
  let offset = 0;
  let current: string[] = [];
  let currentStart = 0;
  const flush = () => {
    if (current.length === 0) return;
    const raw = current.join("\n");
    const leading = raw.length - raw.trimStart().length;
    blocks.push({ raw: raw.trim(), start: currentStart + leading });
    current = [];
  };
  for (const line of lines) {
    if (line.trim() === "") {
      flush();
    } else {
      if (current.length === 0) currentStart = offset;
      current.push(line);
    }
    offset += codePoints(line).length + 1;
  }
  flush();

  const paragraphs: MaterialParagraph[] = [];
  let section: string | undefined;
  let index = 0;
  for (const block of blocks) {
    const firstLine = block.raw.split("\n")[0] ?? "";
    if (HEADING_LINE.test(firstLine.trim()) && block.raw.split("\n").length === 1) {
      const next = sectionOfHeading(firstLine.trim());
      if (next) {
        section = next;
        continue;
      }
    }
    const { speaker, role, text: body } = speakerFromBlock(block.raw, fallbackSpeaker);
    index += 1;
    const anchor = `p-${String(index).padStart(2, "0")}`;
    const start = codePoints(normalized).length > 0 ? block.start : 0;
    paragraphs.push({
      anchor,
      label: section ?? anchor,
      ...(section ? { section } : {}),
      speaker,
      role,
      text: body,
      start,
      end: start + codePoints(block.raw).length,
    });
  }
  return paragraphs;
}

function normSearchText(value: string): string {
  return value
    .replace(/\s+/g, "")
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .toLowerCase();
}

/** Map an arbitrary quote or offset onto the paragraph anchor that contains it. */
export function anchorForQuote(
  material: Pick<KnowledgeBaseMaterial, "searchableText" | "speaker">,
  quoteOrOffset: string | { quote?: string; start?: number; end?: number },
): string | null {
  const paragraphs = splitMaterialParagraphs(material.searchableText, material.speaker);
  if (paragraphs.length === 0) return null;
  if (typeof quoteOrOffset === "object" && quoteOrOffset !== null) {
    const start = quoteOrOffset.start;
    if (typeof start === "number" && Number.isFinite(start) && start > 0) {
      const byOffset = paragraphs.find((p) => start >= p.start && start < p.end);
      if (byOffset) return byOffset.anchor;
    }
    const quote = quoteOrOffset.quote ?? "";
    return anchorForQuote(material, quote);
  }
  const needle = normSearchText(quoteOrOffset);
  if (!needle) return null;
  for (const paragraph of paragraphs) {
    if (normSearchText(paragraph.text).includes(needle)) return paragraph.anchor;
  }
  return null;
}

function speakerKeysFor(
  material: Pick<KnowledgeBaseMaterial, "searchableText" | "speaker">,
): string[] {
  const seen = new Set<string>();
  for (const paragraph of splitMaterialParagraphs(material.searchableText, material.speaker)) {
    if (paragraph.speaker && paragraph.speaker !== UNKNOWN_SPEAKER) seen.add(paragraph.speaker);
  }
  const fallback = (material.speaker ?? "").trim();
  if (fallback) seen.add(fallback);
  return seen.size > 0 ? Array.from(seen) : [UNKNOWN_SPEAKER];
}

function speakerTitle(name: string, materials: readonly KnowledgeBaseMaterial[]): string {
  for (const material of materials) {
    for (const paragraph of splitMaterialParagraphs(material.searchableText, material.speaker)) {
      if (paragraph.speaker === name && paragraph.role) return `${name}（${paragraph.role}）`;
    }
  }
  return name;
}

const byTitle = (a: MaterialGroup, b: MaterialGroup) =>
  b.count - a.count || a.title.localeCompare(b.title, "zh-Hans-CN");

/** Aggregate materials by material / topic / speaker for the materials page. */
export function groupMaterialsBy(
  materials: readonly KnowledgeBaseMaterial[],
  mode: MaterialAggregateMode,
): MaterialGroup[] {
  if (mode === "material") {
    return [
      {
        key: "__all__",
        title: "全部材料",
        count: materials.length,
        materials: [...materials],
      },
    ].filter((group) => group.count > 0);
  }
  const groups = new Map<string, KnowledgeBaseMaterial[]>();
  const push = (key: string, material: KnowledgeBaseMaterial) => {
    const list = groups.get(key);
    if (list) list.push(material);
    else groups.set(key, [material]);
  };
  if (mode === "topic") {
    for (const material of materials) {
      const topics = (material.topics ?? []).map((topic) => topic.trim()).filter(Boolean);
      if (topics.length === 0) push(UNTAGGED_TOPIC, material);
      else for (const topic of Array.from(new Set(topics))) push(topic, material);
    }
  } else {
    for (const material of materials) {
      for (const speaker of speakerKeysFor(material)) push(speaker, material);
    }
  }
  return Array.from(groups.entries())
    .map(([key, list]) => ({
      key,
      title:
        key === UNTAGGED_TOPIC || key === UNKNOWN_SPEAKER
          ? key
          : mode === "speaker"
            ? speakerTitle(key, list)
            : key,
      count: list.length,
      materials: list,
    }))
    .sort(byTitle);
}
