/**
 * Repair common Mermaid source slips produced by chat models before the
 * source reaches Mermaid's parser.
 *
 * - Flowchart/graph node and edge labels containing unquoted parentheses,
 *   brackets or braces (for example `Q[生成报告(JSON/HTML)]`) are parser
 *   errors; Mermaid accepts the same label when it is quoted.
 * - An `xychart-beta` whose `title="..."` line was emitted before the diagram
 *   keyword fails diagram-type detection; Mermaid expects `title "..."` after
 *   the keyword.
 *
 * Valid diagrams and already quoted labels are returned unchanged.
 */

const ID_CHAR_RE = /[\p{L}\p{N}_]/u;
const SPECIAL_LABEL_CHAR_RE = /[()[\]{}]/;
const FLOWCHART_HEADER_RE = /^\s*(?:flowchart|graph)\b/;
const SKIP_FLOWCHART_LINE_RE =
  /^\s*(?:%%|subgraph\b|classDef\b|class\b|style\b|linkStyle\b|click\b|direction\b|end\b)/;

interface ShapeMatch {
  open: string;
  close: string;
  contentStart: number;
  contentEnd: number;
  endIndex: number;
}

function isIdChar(ch: string | undefined): boolean {
  return ch !== undefined && ID_CHAR_RE.test(ch);
}

function quoteLabelIfNeeded(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return content;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return content;
  if (content.includes('"')) return content;
  if (!SPECIAL_LABEL_CHAR_RE.test(content)) return content;
  return `"${content}"`;
}

/** Find the closing delimiter of a shape whose opener/closer wrap balanced chars. */
function findBalancedClose(
  line: string,
  start: number,
  openChar: string,
  closeChar: string,
  depth: number,
): number | null {
  for (let index = start; index < line.length; index++) {
    const ch = line[index];
    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) return index;
    }
  }
  return null;
}

function balancedShape(
  line: string,
  pos: number,
  openChar: string,
  closeChar: string,
  count: number,
): ShapeMatch | null {
  const contentStart = pos + count;
  const closeEnd = findBalancedClose(line, contentStart, openChar, closeChar, count);
  if (closeEnd === null) return null;
  return {
    open: openChar.repeat(count),
    close: closeChar.repeat(count),
    contentStart,
    contentEnd: closeEnd - count + 1,
    endIndex: closeEnd + 1,
  };
}

function findEarliestClose(
  line: string,
  start: number,
  closers: readonly string[],
): { index: number; close: string } | null {
  let best: { index: number; close: string } | null = null;
  for (const close of closers) {
    const index = line.indexOf(close, start);
    if (index === -1) continue;
    if (!best || index < best.index) best = { index, close };
  }
  return best;
}

function taggedShape(
  line: string,
  pos: number,
  open: string,
  closers: readonly string[],
): ShapeMatch | null {
  const contentStart = pos + open.length;
  const found = findEarliestClose(line, contentStart, closers);
  if (!found) return null;
  return {
    open,
    close: found.close,
    contentStart,
    contentEnd: found.index,
    endIndex: found.index + found.close.length,
  };
}

function parseShapeAt(line: string, pos: number): ShapeMatch | null {
  const rest = line.slice(pos);
  if (rest.startsWith("(((")) return balancedShape(line, pos, "(", ")", 3);
  if (rest.startsWith("((")) return balancedShape(line, pos, "(", ")", 2);
  if (rest.startsWith("([")) return taggedShape(line, pos, "([", ["])"]);
  if (rest.startsWith("[(")) return taggedShape(line, pos, "[(", [")]"]);
  if (rest.startsWith("[[")) return taggedShape(line, pos, "[[", ["]]"]);
  if (rest.startsWith("[/")) return taggedShape(line, pos, "[/", ["/]", "\\]"]);
  if (rest.startsWith("[\\")) return taggedShape(line, pos, "[\\", ["\\]", "/]"]);
  if (rest.startsWith("{{")) return taggedShape(line, pos, "{{", ["}}"]);
  if (rest.startsWith("(")) return balancedShape(line, pos, "(", ")", 1);
  if (rest.startsWith("[")) return balancedShape(line, pos, "[", "]", 1);
  if (rest.startsWith("{")) return balancedShape(line, pos, "{", "}", 1);
  if (rest.startsWith(">")) return taggedShape(line, pos, ">", ["]"]);
  return null;
}

function repairFlowchartLine(line: string): string {
  let result = "";
  let index = 0;

  while (index < line.length) {
    const ch = line[index]!;

    if (ch === '"') {
      const end = line.indexOf('"', index + 1);
      const next = end === -1 ? line.length : end + 1;
      result += line.slice(index, next);
      index = next;
      continue;
    }

    if (ch === "|") {
      const end = line.indexOf("|", index + 1);
      if (end !== -1) {
        result += `|${quoteLabelIfNeeded(line.slice(index + 1, end))}|`;
        index = end + 1;
        continue;
      }
      result += ch;
      index++;
      continue;
    }

    if (isIdChar(ch) && !isIdChar(line[index - 1])) {
      let idEnd = index + 1;
      while (idEnd < line.length && isIdChar(line[idEnd])) idEnd++;
      const shape = parseShapeAt(line, idEnd);
      if (shape) {
        const content = line.slice(shape.contentStart, shape.contentEnd);
        result +=
          line.slice(index, idEnd) +
          shape.open +
          quoteLabelIfNeeded(content) +
          shape.close;
        index = shape.endIndex;
        continue;
      }
      result += line.slice(index, idEnd);
      index = idEnd;
      continue;
    }

    result += ch;
    index++;
  }

  return result;
}

function isFlowchartSource(source: string): boolean {
  let inFrontmatter = false;
  for (const rawLine of source.split("\n")) {
    const line = rawLine.replace(/\r$/, "").trim();
    if (!line) continue;
    if (!inFrontmatter && line === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line === "---") inFrontmatter = false;
      continue;
    }
    if (line.startsWith("%%")) continue;
    return FLOWCHART_HEADER_RE.test(line);
  }
  return false;
}

function repairFlowchartLabels(source: string): string {
  if (!isFlowchartSource(source)) return source;
  return source
    .split("\n")
    .map((rawLine) => {
      if (SKIP_FLOWCHART_LINE_RE.test(rawLine)) return rawLine;
      const hasCr = rawLine.endsWith("\r");
      const line = hasCr ? rawLine.slice(0, -1) : rawLine;
      const repaired = repairFlowchartLine(line);
      return hasCr ? `${repaired}\r` : repaired;
    })
    .join("\n");
}

function repairXychartTitle(source: string): string {
  const lines = source.split("\n");
  const stripCr = (line: string) => line.replace(/\r$/, "");

  let first = -1;
  for (let index = 0; index < lines.length; index++) {
    if (stripCr(lines[index]!).trim() !== "") {
      first = index;
      break;
    }
  }
  if (first === -1) return source;

  const titleMatch = /^\s*title\s*(?:=|:)?\s*(.+?)\s*$/.exec(stripCr(lines[first]!));
  if (!titleMatch) return source;

  let header = first + 1;
  while (header < lines.length && stripCr(lines[header]!).trim() === "") header++;
  if (header >= lines.length) return source;
  if (!/^\s*xychart(?:-beta)?\s*$/i.test(stripCr(lines[header]!))) return source;

  const rawTitle = titleMatch[1]!.trim();
  const alreadyQuoted =
    (rawTitle.startsWith('"') && rawTitle.endsWith('"')) ||
    (rawTitle.startsWith("'") && rawTitle.endsWith("'"));
  const titleLine = `  title ${alreadyQuoted ? rawTitle : `"${rawTitle}"`}`;

  const result = lines.slice();
  result.splice(first, 1);
  const headerIndex = header - 1;
  result.splice(headerIndex + 1, 0, titleLine);
  return result.join("\n");
}

export function repairMermaidSource(source: string): string {
  const withLabels = repairFlowchartLabels(source);
  return repairXychartTitle(withLabels);
}
