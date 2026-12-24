/**
 * Put every standalone Markdown image (or HTML `<img>`) line on its own block.
 *
 * The editor's image node is a block (`inline: false`), but Markdown treats a
 * non-blank line as a paragraph continuation. A draft such as
 * `【反馈说明】\n![shot](url)` (the feedback handover layout, pasted feedback
 * bodies, imported Markdown) therefore parsed the image *inside* the paragraph.
 * `@tiptap/markdown` builds the document from a token tree without validating
 * it against the schema, so the editor received
 * `paragraph("【反馈说明】\n", image)` — schema-invalid ("Invalid content for
 * node paragraph"). ProseMirror then throws on every edit command: Enter did
 * nothing (splitBlock → contentMatchAt on invalid content) and typing at the
 * end wiped the image (VTX-377).
 *
 * Inserting a blank line before/after such a line makes the Markdown parser
 * emit the image as the block node the schema expects. Fenced code blocks are
 * left untouched; an image that shares a line with text stays inline.
 */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
// A line that holds nothing but one Markdown image (alt has no `]`, URL has no
// whitespace/parens; an optional double-quoted title is allowed).
const MD_IMAGE_LINE_RE =
  /^[ \t]{0,3}!\[[^\]\n]*\]\((?:[^\s()]|\([^\s()]*\))+(?:\s+"[^"\n]*")?\)[ \t]*$/;
// A line that holds nothing but one HTML `<img ...>` tag.
const HTML_IMAGE_LINE_RE = /^[ \t]{0,3}<img\b[^>\n]*>[ \t]*$/i;

function isStandaloneImageLine(line: string): boolean {
  return MD_IMAGE_LINE_RE.test(line) || HTML_IMAGE_LINE_RE.test(line);
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

export function normalizeStandaloneImageBlocks(markdown: string): string {
  if (!markdown) return markdown;

  // Normalize CRLF/CR to LF for matching, then restore the original ending.
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r\n|\r|\n/);

  let fenceChar: string | null = null;
  let fenceLen = 0;
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1]!;
      if (fenceChar === null) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      out.push(line);
      continue;
    }

    if (fenceChar !== null || !isStandaloneImageLine(line)) {
      out.push(line);
      continue;
    }

    const prev = out[out.length - 1];
    if (prev !== undefined && !isBlank(prev)) out.push("");
    out.push(line);
    const next = lines[i + 1];
    if (next !== undefined && !isBlank(next)) out.push("");
  }

  return out.join(eol);
}
