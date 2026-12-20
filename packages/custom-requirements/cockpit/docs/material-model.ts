/**
 * Shared pure shapes for material context and citations returned by the
 * workbench assistant (docs workshop, requirement analysis and research
 * prompts). The server validates citations and material usage; these parsers
 * keep the page defensive and never invent IDs.
 */

export const CITATION_TYPES = ["material", "knowledge", "open_question"] as const;
export type CitationType = (typeof CITATION_TYPES)[number];

export interface DocumentCitation {
  type: CitationType;
  id: string;
  title: string;
  /** Server-validated excerpt from the cited material's searchable text. */
  quote?: string;
  start?: number;
  end?: number;
}

export interface AvailableMaterialItem {
  id: string;
  title: string;
  status: string;
  confirmed: boolean;
  source?: string;
  /** Server-selected excerpt used when the model supplied no quote. */
  excerpt?: string;
}

export interface MaterialUsage {
  available: AvailableMaterialItem[];
  used: string[];
  unused: string[];
  truncated: boolean;
  truncationNotes: string[];
}

const MAX_CITATIONS = 8;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A material is confirmed only when its 处理状态 is 已处理. */
export function materialStatusConfirmed(status?: string | null): boolean {
  return (status ?? "").trim() === "已处理";
}

export function materialStatusLabel(status?: string | null): string {
  const trimmed = (status ?? "").trim();
  return trimmed || "待处理";
}

export function materialConfirmationLabel(confirmed: boolean): string {
  return confirmed ? "已处理" : "待确认";
}

function isCitationType(value: string): value is CitationType {
  return (CITATION_TYPES as readonly string[]).includes(value);
}

function inferredCitationType(id: string): CitationType {
  const upper = id.toUpperCase();
  if (upper.startsWith("MAT-")) return "material";
  if (upper.startsWith("OQ-")) return "open_question";
  return "knowledge";
}

export function parseDocumentCitations(raw: unknown): DocumentCitation[] {
  if (!Array.isArray(raw)) return [];
  const citations: DocumentCitation[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (citations.length >= MAX_CITATIONS) break;
    const item = asRecord(value);
    if (!item) continue;
    const id = asTrimmedString(item.id);
    if (!id || seen.has(id.toUpperCase())) continue;
    seen.add(id.toUpperCase());
    const rawType = asTrimmedString(item.type).toLowerCase();
    const type = isCitationType(rawType) ? rawType : inferredCitationType(id);
    const citation: DocumentCitation = {
      type,
      id,
      title: asTrimmedString(item.title) || id,
    };
    const quote = asTrimmedString(item.quote);
    if (quote) {
      citation.quote = quote;
      if (typeof item.start === "number" && Number.isFinite(item.start)) citation.start = item.start;
      if (typeof item.end === "number" && Number.isFinite(item.end)) citation.end = item.end;
    }
    citations.push(citation);
  }
  return citations;
}

function parseStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const id = asTrimmedString(value);
    const key = id.toUpperCase();
    if (!id || seen.has(key)) continue;
    seen.add(key);
    result.push(id);
  }
  return result;
}

export function parseMaterialUsage(raw: unknown): MaterialUsage | null {
  const record = asRecord(raw);
  if (!record) return null;
  const available: AvailableMaterialItem[] = [];
  if (Array.isArray(record.available)) {
    for (const value of record.available) {
      const item = asRecord(value);
      if (!item) continue;
      const id = asTrimmedString(item.id);
      if (!id) continue;
      const status = materialStatusLabel(asTrimmedString(item.status));
      const confirmed =
        typeof item.confirmed === "boolean"
          ? item.confirmed
          : materialStatusConfirmed(status);
      const parsed: AvailableMaterialItem = {
        id,
        title: asTrimmedString(item.title) || id,
        status,
        confirmed,
      };
      const source = asTrimmedString(item.source);
      if (source) parsed.source = source;
      const excerpt = asTrimmedString(item.excerpt);
      if (excerpt) parsed.excerpt = excerpt;
      available.push(parsed);
    }
  }
  const notes: string[] = [];
  if (Array.isArray(record.truncationNotes)) {
    for (const value of record.truncationNotes) {
      const note = asTrimmedString(value);
      if (note && !notes.includes(note)) notes.push(note);
    }
  }
  return {
    available,
    used: parseStringList(record.used),
    unused: parseStringList(record.unused),
    truncated: record.truncated === true || notes.length > 0,
    truncationNotes: notes,
  };
}

/** Finds the available material item for a citation/used ID. */
export function availableMaterialById(
  usage: MaterialUsage | null | undefined,
  id: string,
): AvailableMaterialItem | null {
  const wanted = id.trim().toUpperCase();
  if (!usage || !wanted) return null;
  return usage.available.find((item) => item.id.trim().toUpperCase() === wanted) ?? null;
}

/** Server-selected excerpt to expand when a material citation has no quote. */
export function citationExcerpt(
  citation: DocumentCitation,
  usage: MaterialUsage | null | undefined,
): string {
  if (citation.quote?.trim()) return citation.quote.trim();
  if (citation.type !== "material") return "";
  return availableMaterialById(usage, citation.id)?.excerpt?.trim() ?? "";
}
