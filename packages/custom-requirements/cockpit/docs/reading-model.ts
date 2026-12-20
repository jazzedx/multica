/**
 * Stage 8 reading model for long docs and long conversations: real markdown
 * section extraction for the sticky chapter directory, reading progress, and
 * single-line timeline summaries. Everything is derived from loaded artifact
 * content; no sections or summaries are invented.
 */

export interface ArtifactReadingSection {
  id: string;
  title: string;
  level: number;
  lineIndex: number;
  snippet: string;
}

const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*$/;
const FENCE_PATTERN = /^(`{3,}|~{3,})/;

function excerptLine(value: string, max = 120): string {
  const clean = value
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

/** Extracts real markdown chapter headings from one artifact body. */
export function buildArtifactReadingSections(content: string): ArtifactReadingSection[] {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const sections: ArtifactReadingSection[] = [];
  let fence: { char: string; length: number } | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trim();
    if (!line) continue;
    if (fence) {
      const close = new RegExp(`^\\${fence.char}{${fence.length},}\\s*$`);
      if (close.test(line)) fence = null;
      continue;
    }
    const open = FENCE_PATTERN.exec(line);
    if (open) {
      fence = { char: open[1]![0]!, length: open[1]!.length };
      continue;
    }
    if (line.startsWith("<!--")) continue;
    const heading = HEADING_PATTERN.exec(line);
    if (!heading) continue;
    const title = (heading[2] ?? "").trim();
    if (!title || title === "正文") continue;
    let snippet = "";
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const next = (lines[cursor] ?? "").trim();
      if (!next || next.startsWith("<!--")) continue;
      if (FENCE_PATTERN.test(next)) break;
      if (HEADING_PATTERN.test(next)) break;
      snippet = excerptLine(next);
      break;
    }
    sections.push({
      id: `section-${sections.length + 1}`,
      title,
      level: (heading[1] ?? "#").length,
      lineIndex: index,
      snippet,
    });
  }
  return sections;
}

/** Only multi-section artifacts get a chapter directory; no fake entries. */
export function shouldShowArtifactToc(sections: readonly ArtifactReadingSection[]): boolean {
  return sections.length >= 2;
}

/** Reading progress (0–100) for the active section index. */
export function artifactReadingProgress(activeIndex: number, total: number): number {
  if (total <= 0) return 0;
  if (total === 1) return 100;
  const clamped = Math.min(Math.max(activeIndex, 0), total - 1);
  return Math.round((clamped / (total - 1)) * 100);
}

export function sectionIdForTitle(title: string): string {
  let hash = 0;
  for (let index = 0; index < title.length; index += 1) {
    hash = (hash * 31 + title.charCodeAt(index)) | 0;
  }
  return `section:${(hash >>> 0).toString(36)}`;
}

/** Collapses a conversation turn into one timeline summary line. */
export function summarizeTurnForTimeline(text: string, max = 80): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max).trimEnd()}…`;
}
