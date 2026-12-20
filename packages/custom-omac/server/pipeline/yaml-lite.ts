/**
 * Minimal deterministic YAML codec for pipeline config and workflow mapping.
 * Supports nested mappings, scalar block sequences, inline scalar arrays and
 * quoted strings — the subset `.pipeline/config.yaml` and `pipeline/workflow.yaml`
 * use. Avoids adding a runtime dependency to `@multica/custom-omac`.
 */

export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | YamlValue[] | { [key: string]: YamlValue };

const PLAIN_STRING = /^[^\s:#[\]{},&*!|>'"%@`]+$/u;
const RESERVED = new Set(["true", "false", "null", "~", "yes", "no", "on", "off"]);

function isPlainString(value: string): boolean {
  if (!PLAIN_STRING.test(value)) return false;
  if (value.startsWith("-") || value.endsWith(":")) return false;
  if (RESERVED.has(value.toLowerCase())) return false;
  return Number.isNaN(Number(value));
}

function emitScalar(value: YamlScalar): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("YAML cannot encode a non-finite number");
    return String(value);
  }
  return isPlainString(value) ? value : JSON.stringify(value);
}

function emitValue(value: YamlValue, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (value === null || typeof value !== "object") {
    return [`${pad}${emitScalar(value)}`];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${pad}[]`];
    const lines: string[] = [];
    for (const item of value) {
      if (item !== null && typeof item === "object") {
        throw new Error("YAML sequences of objects are not supported");
      }
      lines.push(`${pad}- ${emitScalar(item)}`);
    }
    return lines;
  }
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  if (entries.length === 0) return [`${pad}{}`];
  const lines: string[] = [];
  for (const [key, item] of entries) {
    const emittedKey = isPlainString(key) ? key : JSON.stringify(key);
    if (item === null || typeof item !== "object") {
      lines.push(`${pad}${emittedKey}: ${emitScalar(item)}`);
    } else if (Array.isArray(item)) {
      if (item.length === 0) {
        lines.push(`${pad}${emittedKey}: []`);
      } else {
        lines.push(`${pad}${emittedKey}:`);
        lines.push(...emitValue(item, indent + 2));
      }
    } else if (Object.keys(item).length === 0) {
      lines.push(`${pad}${emittedKey}: {}`);
    } else {
      lines.push(`${pad}${emittedKey}:`);
      lines.push(...emitValue(item, indent + 2));
    }
  }
  return lines;
}

export function stringifyYaml(value: YamlValue): string {
  return `${emitValue(value, 0).join("\n")}\n`;
}

interface SourceLine {
  indent: number;
  text: string;
}

function stripComment(raw: string): string {
  let quote: string | null = null;
  let escaped = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\" && quote === '"') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "#" && (index === 0 || /\s/.test(raw[index - 1]!))) {
      return raw.slice(0, index);
    }
  }
  return raw;
}

function preprocess(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const withoutComment = stripComment(raw).replace(/\s+$/, "");
    if (!withoutComment.trim()) continue;
    const indentMatch = /^[ ]*/.exec(withoutComment)!;
    if (withoutComment.includes("\t")) {
      throw new Error("YAML indentation must use spaces");
    }
    lines.push({ indent: indentMatch[0].length, text: withoutComment.slice(indentMatch[0].length) });
  }
  return lines;
}

function splitKey(text: string): [string, string] | null {
  let quote: string | null = null;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\" && quote === '"') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === ":" && (index + 1 === text.length || /\s/.test(text[index + 1]!))) {
      return [text.slice(0, index).trim(), text.slice(index + 1).trim()];
    }
  }
  return null;
}

function unquoteKey(raw: string): string {
  if (raw.startsWith('"')) return JSON.parse(raw) as string;
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  return raw;
}

function parseScalar(raw: string): YamlValue {
  const value = raw.trim();
  if (value === "" || value === "null" || value === "~") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "{}") return {};
  if (value.startsWith('"') || value.startsWith("'")) {
    if (value.startsWith('"')) return JSON.parse(value) as string;
    if (value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
    throw new Error(`Unterminated YAML string: ${value}`);
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    const items: YamlValue[] = [];
    let current = "";
    let quote: string | null = null;
    for (const char of inner) {
      if (quote) {
        current += char;
        if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        current += char;
      } else if (char === ",") {
        items.push(parseScalar(current));
        current = "";
      } else {
        current += char;
      }
    }
    if (current.trim()) items.push(parseScalar(current));
    return items;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function parseBlock(lines: SourceLine[], start: number, indent: number): [YamlValue, number] {
  const first = lines[start];
  if (!first) return [null, start];
  if (first.indent !== indent) throw new Error(`Unexpected indentation at line ${start + 1}`);
  if (first.text === "{}") return [{}, start + 1];
  if (first.text === "[]") return [[], start + 1];
  if (first.text.startsWith("- ") || first.text === "-") {
    return parseSequence(lines, start, indent);
  }
  return parseMapping(lines, start, indent);
}

function parseSequence(lines: SourceLine[], start: number, indent: number): [YamlValue[], number] {
  const items: YamlValue[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.indent !== indent || !(line.text.startsWith("- ") || line.text === "-")) break;
    const content = line.text === "-" ? "" : line.text.slice(2).trim();
    if (!content) {
      const next = lines[index + 1];
      if (!next || next.indent <= indent) throw new Error("Empty YAML sequence item");
      const [nested, nextIndex] = parseBlock(lines, index + 1, next.indent);
      items.push(nested);
      index = nextIndex;
      continue;
    }
    items.push(parseScalar(content));
    index += 1;
  }
  return [items, index];
}

function parseMapping(
  lines: SourceLine[],
  start: number,
  indent: number,
): [{ [key: string]: YamlValue }, number] {
  const result: { [key: string]: YamlValue } = {};
  let index = start;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.indent !== indent) break;
    if (line.text.startsWith("- ") || line.text === "-") break;
    const pair = splitKey(line.text);
    if (!pair) throw new Error(`Invalid YAML mapping entry: ${line.text}`);
    const key = unquoteKey(pair[0]);
    const rest = pair[1];
    if (rest === "") {
      const next = lines[index + 1];
      if (next && next.indent > indent) {
        const [nested, nextIndex] = parseBlock(lines, index + 1, next.indent);
        result[key] = nested;
        index = nextIndex;
      } else {
        result[key] = null;
        index += 1;
      }
    } else {
      result[key] = parseScalar(rest);
      index += 1;
    }
  }
  return [result, index];
}

export function parseYaml(source: string): YamlValue {
  const lines = preprocess(source);
  if (lines.length === 0) return {};
  const [value, nextIndex] = parseBlock(lines, 0, lines[0]!.indent);
  if (nextIndex !== lines.length) {
    throw new Error(`Unexpected YAML content at line ${nextIndex + 1}`);
  }
  return value;
}
