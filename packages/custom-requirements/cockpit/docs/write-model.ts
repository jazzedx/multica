import type { DocumentCitation } from "./material-model";
import {
  buildG3SoftRisks,
  buildInlineDiff,
  buildInlineSources,
  type InlineArtifactRef,
  type InlineDiffResult,
} from "./inline-artifact-model";
import type { DocsCatalog } from "./model";

/**
 * MULT-186 pure model for the v2 docs workbench artifact write path:
 * targeted AI revisions (prompt building, section-scoped apply, change
 * summary, sources and risks) and the shared pending-status header update.
 * Nothing here invents content, sources or diffs; every value is derived from
 * the current document, the assistant's reply and the real catalog.
 */

/** Server caps one assistant message at 4000 runes; keep a safety margin. */
export const MAX_REVISION_PROMPT_RUNES = 3600;
const MAX_REVISION_TARGET_RUNES = 2800;

export interface RevisionTarget {
  /** User-entered target, or "全文" for a whole-document revision. */
  target: string;
  mode: "document" | "section" | "line";
  startLine: number;
  endLine: number;
  matchedLine?: number;
  headingLine?: string;
  sectionTitle?: string;
}

export type ArtifactRevisionRequestResult =
  | { ok: true; message: string; target: RevisionTarget }
  | { ok: false; error: string };

function runeLength(value: string): number {
  return Array.from(value).length;
}

function normalizeContent(content: string): string {
  return (content ?? "").replace(/\r\n?/g, "\n");
}

function splitLines(content: string): string[] {
  return normalizeContent(content).split("\n");
}

interface HeadingInfo {
  index: number;
  level: number;
  title: string;
  raw: string;
}

function headingOf(line: string): HeadingInfo | null {
  const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
  if (!match) return null;
  return {
    index: 0,
    level: match[1]!.length,
    title: match[2]!.trim(),
    raw: line,
  };
}

function trimTrailingBlankLines(lines: readonly string[], start: number, endExclusive: number): number {
  let end = endExclusive;
  while (end > start + 1 && lines[end - 1]!.trim() === "") end -= 1;
  return end;
}

function sectionRange(
  lines: readonly string[],
  headings: readonly HeadingInfo[],
  heading: HeadingInfo,
): { startLine: number; endLine: number } {
  const next = headings.find((candidate) => candidate.index > heading.index && candidate.level <= heading.level);
  const endExclusive = trimTrailingBlankLines(lines, heading.index, next ? next.index : lines.length);
  return { startLine: heading.index, endLine: endExclusive - 1 };
}

function lineRange(lines: readonly string[], lineIndex: number): string[] {
  const linesBefore = lines.slice(Math.max(0, lineIndex - 4), lineIndex);
  const targetLine = lines[lineIndex] ?? "";
  const linesAfter = lines.slice(lineIndex + 1, Math.min(lines.length, lineIndex + 5));
  return [...linesBefore, targetLine, ...linesAfter];
}

/**
 * Locates the requested target inside the current content: a Markdown
 * heading section containing the target, a rule/line target inside its
 * enclosing section, or the whole document when no target is given.
 */
export function resolveRevisionTarget(content: string, rawTarget: string): RevisionTarget | null {
  const target = rawTarget.trim();
  const lines = splitLines(content);
  if (!target) {
    return {
      target: "全文",
      mode: "document",
      startLine: 0,
      endLine: Math.max(0, lines.length - 1),
    };
  }
  const needle = target.toLowerCase();
  const headings: HeadingInfo[] = [];
  lines.forEach((line, index) => {
    const heading = headingOf(line);
    if (heading) headings.push({ ...heading, index });
  });

  const headingMatch = headings.find(
    (heading) =>
      heading.title.toLowerCase().includes(needle) || heading.raw.toLowerCase().includes(needle),
  );
  if (headingMatch) {
    const range = sectionRange(lines, headings, headingMatch);
    return {
      target,
      mode: "section",
      ...range,
      headingLine: lines[headingMatch.index],
      sectionTitle: headingMatch.title,
    };
  }

  const matchedLine = lines.findIndex((line) => line.toLowerCase().includes(needle));
  if (matchedLine < 0) return null;

  let enclosing: HeadingInfo | null = null;
  for (const heading of headings) {
    if (heading.index <= matchedLine) enclosing = heading;
    else break;
  }
  if (enclosing) {
    const range = sectionRange(lines, headings, enclosing);
    const block = lines.slice(range.startLine, range.endLine + 1).join("\n");
    if (runeLength(block) <= MAX_REVISION_TARGET_RUNES) {
      return {
        target,
        mode: "section",
        ...range,
        matchedLine,
        headingLine: lines[enclosing.index],
        sectionTitle: enclosing.title,
      };
    }
    return {
      target,
      mode: "line",
      startLine: matchedLine,
      endLine: matchedLine,
      matchedLine,
    };
  }
  return {
    target,
    mode: "line",
    startLine: matchedLine,
    endLine: matchedLine,
    matchedLine,
  };
}

function targetBlockText(lines: readonly string[], target: RevisionTarget): string {
  if (target.mode === "document") return lines.join("\n");
  if (target.mode === "section") {
    return lines.slice(target.startLine, target.endLine + 1).join("\n");
  }
  return lineRange(lines, target.startLine).join("\n");
}

function targetDescription(target: RevisionTarget): string {
  if (target.mode === "document") return "全文";
  if (target.mode === "section" && target.sectionTitle) {
    return `${target.target}（所在章节：${target.sectionTitle}）`;
  }
  return target.target;
}

/**
 * Builds the user message for a targeted artifact revision request. The
 * visible scope is the requested heading/rule block (never the whole
 * document when a section is selected); oversized requests fail explicitly
 * instead of silently truncating.
 */
export function buildArtifactRevisionRequest(input: {
  kindLabel: string;
  title: string;
  content: string;
  instruction: string;
  target?: string;
}): ArtifactRevisionRequestResult {
  const instruction = input.instruction.trim();
  if (!instruction) return { ok: false, error: "请输入修改指令" };
  const target = resolveRevisionTarget(input.content, input.target ?? "");
  if (!target) {
    return { ok: false, error: `未在当前产物中找到目标章节或规则「${(input.target ?? "").trim()}」` };
  }
  const lines = splitLines(input.content);
  const block = targetBlockText(lines, target);
  if (target.mode === "document" && runeLength(block) > MAX_REVISION_TARGET_RUNES) {
    return {
      ok: false,
      error: "当前文档较长，请指定要修改的章节或规则（如 R-08），不要整篇重写",
    };
  }
  if (target.mode === "section" && runeLength(block) > MAX_REVISION_TARGET_RUNES) {
    return {
      ok: false,
      error: "目标章节内容过长，请指定更具体的规则或行（如 R-08）",
    };
  }

  let message: string;
  if (target.mode === "document") {
    message = [
      `请修订产物「${input.title}」（${input.kindLabel}）的全文。`,
      `修改目标：全文`,
      `修改指令：${instruction}`,
      "要求：",
      "1. 只输出修订后的完整内容本身，不要输出解释、JSON 外壳或代码块围栏。",
      "2. 保留元数据头部（项目、关联需求、文档类型、状态/版本说明等）与未被要求修改的人工内容。",
      "3. 只依据给出的内容与项目事实；不要编造不存在的来源编号，无法确认的写「待确认」。",
      "",
      "当前内容：",
      block,
    ].join("\n");
  } else if (target.mode === "section") {
    message = [
      `请对产物「${input.title}」（${input.kindLabel}）做定向修订，只修改指定章节/规则，保持其余内容不变。`,
      `修改目标：${targetDescription(target)}`,
      `修改指令：${instruction}`,
      "要求：",
      "1. 只输出修订后的完整目标片段（保留该章节原有的 Markdown 标题行），不要输出解释、JSON 外壳或代码块围栏。",
      `2. 只修改与「${target.target}」相关的内容，保留片段内其他人工编写的内容。`,
      "3. 只依据给出的内容与项目事实；不要编造不存在的来源编号，无法确认的写「待确认」。",
      "",
      "当前目标内容：",
      block,
    ].join("\n");
  } else {
    message = [
      `请对产物「${input.title}」（${input.kindLabel}）的指定行做最小修订，只修改这一行，保持其他内容不变。`,
      `修改目标：${targetDescription(target)}`,
      `修改指令：${instruction}`,
      "要求：",
      "1. 只输出修订后的目标行本身（必要时可输出多行替换该行），不要输出解释、JSON 外壳或代码块围栏。",
      "2. 不要编造不存在的来源编号，无法确认的写「待确认」。",
      "",
      "目标行与上下文（只替换其中包含目标的那一行）：",
      block,
    ].join("\n");
  }

  if (runeLength(message) > MAX_REVISION_PROMPT_RUNES) {
    return {
      ok: false,
      error: `修订请求过长（${runeLength(message)} 字符，上限 ${MAX_REVISION_PROMPT_RUNES}），请缩短指令或指定更小的章节/规则`,
    };
  }
  return { ok: true, message, target };
}

function stripCodeFence(value: string): string {
  const trimmed = normalizeContent(value).trim();
  const match = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/.exec(trimmed);
  return (match ? match[1]! : trimmed).trim();
}

export type ArtifactRevisionApplyResult =
  | { ok: true; content: string }
  | { ok: false; error: string };

/**
 * Applies the assistant's revised block back onto the current document,
 * touching only the resolved line range so untouched human sections stay
 * byte-identical. An empty or unchanged reply is an explicit failure.
 */
export function applyArtifactRevision(input: {
  content: string;
  target: RevisionTarget;
  revised: string;
}): ArtifactRevisionApplyResult {
  const normalized = normalizeContent(input.content);
  const revised = stripCodeFence(input.revised);
  if (!revised) return { ok: false, error: "AI 未返回修订内容" };
  if (input.target.mode === "document") {
    const next =
      normalized.endsWith("\n") && !revised.endsWith("\n") ? `${revised}\n` : revised;
    if (next === normalized) return { ok: false, error: "AI 未生成任何修改，请调整指令后重试" };
    return { ok: true, content: next };
  }
  const lines = normalized.split("\n");
  let replacement = revised;
  if (
    input.target.mode === "section" &&
    input.target.headingLine &&
    !replacement.split("\n").some((line) => line.trimStart().startsWith("#"))
  ) {
    replacement = `${input.target.headingLine}\n${replacement}`;
  }
  const replacementLines = replacement.replace(/\r\n?/g, "\n").split("\n");
  const nextLines = [...lines];
  nextLines.splice(
    input.target.startLine,
    input.target.endLine - input.target.startLine + 1,
    ...replacementLines,
  );
  const next = nextLines.join("\n");
  if (next === normalized) return { ok: false, error: "AI 未生成任何修改，请调整指令后重试" };
  return { ok: true, content: next };
}

/**
 * Marks a document as awaiting confirmation at the next revision using the
 * existing `状态/版本说明` header convention (parsed by the server catalog).
 */
export function withPendingRevisionStatus(content: string, nextRevision: number): string {
  const normalized = normalizeContent(content);
  const label = `待确认 · v${nextRevision}`;
  const pattern = /^(\s*-\s*(?:状态\/版本说明|状态说明|版本说明|版本)\s*[：:]\s*).*$/m;
  if (!pattern.test(normalized)) return normalized;
  return normalized.replace(pattern, `$1${label}`);
}

export interface ArtifactRevisionSource {
  id: string;
  title: string;
  detail: string;
  fromCurrent: boolean;
}

export interface ArtifactRevisionDraft {
  target: string;
  targetLabel: string;
  instruction: string;
  baseRevision: number;
  nextRevision: number;
  content: string;
  diff: InlineDiffResult;
  whatChanged: string;
  changeSummary: string;
  changeItems: string[];
  sources: ArtifactRevisionSource[];
  risks: string[];
}

export type ArtifactRevisionDraftResult =
  | { ok: true; draft: ArtifactRevisionDraft }
  | { ok: false; error: string };

function truncate(value: string, max = 120): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function isStatusHeaderLine(text: string): boolean {
  return /^\s*-\s*(?:状态\/版本说明|状态说明|版本说明|版本)\s*[：:]/.test(text);
}

function collectRevisionRisks(input: {
  catalog: DocsCatalog | null;
  ref: Pick<InlineArtifactRef, "relatedRequirements">;
  content: string;
}): string[] {
  const risks: string[] = [];
  const push = (value: string) => {
    const clean = value.trim();
    if (clean && !risks.includes(clean)) risks.push(clean);
  };
  for (const requirementId of input.ref.relatedRequirements) {
    for (const risk of buildG3SoftRisks({ catalog: input.catalog, requirementId })) {
      push(risk);
      if (risks.length >= 4) break;
    }
    if (risks.length >= 4) break;
  }
  let pendingCount = 0;
  for (const rawLine of normalizeContent(input.content).split("\n")) {
    const line = rawLine.trim();
    if (!line || isStatusHeaderLine(line)) continue;
    if (!/(待确认|待补充)/.test(line)) continue;
    push(`待确认项：${truncate(line.replace(/^[-*+]\s*/, ""), 90)}`);
    pendingCount += 1;
    if (pendingCount >= 2 || risks.length >= 6) break;
  }
  return risks.slice(0, 6);
}

/**
 * Builds a reviewable revision draft from the assistant's revised text:
 * computes the real line diff against the current content, summarizes what
 * changed, and lists only real validated sources and catalog-backed risks.
 */
export function buildArtifactRevisionDraft(input: {
  ref: Pick<
    InlineArtifactRef,
    "kind" | "title" | "kindLabel" | "relatedRequirements" | "sourceKnowledgeIds" | "entry"
  >;
  catalog: DocsCatalog | null;
  content: string;
  baseRevision: number;
  target?: string;
  instruction: string;
  revised: string;
  citations?: readonly DocumentCitation[];
}): ArtifactRevisionDraftResult {
  const target = resolveRevisionTarget(input.content, input.target ?? "");
  if (!target) {
    return { ok: false, error: `未在当前产物中找到目标章节或规则「${(input.target ?? "").trim()}」` };
  }
  const applied = applyArtifactRevision({
    content: input.content,
    target,
    revised: input.revised,
  });
  if (!applied.ok) return { ok: false, error: applied.error };

  const nextRevision = input.baseRevision + 1;
  const content = withPendingRevisionStatus(applied.content, nextRevision);
  const diff = buildInlineDiff(input.content, content);
  const targetLabel =
    target.mode === "document"
      ? "全文"
      : target.mode === "section" && target.sectionTitle
        ? `${target.target}（${target.sectionTitle}）`
        : target.target;
  const whatChanged =
    target.mode === "document"
      ? "修订全文"
      : target.mode === "section"
        ? `定向修订 ${targetLabel}`
        : `定向修订目标行 ${target.target}`;
  const changeItems: string[] = [];
  for (const line of diff.lines) {
    if (line.type === "same" || isStatusHeaderLine(line.text)) continue;
    changeItems.push(`${line.type === "added" ? "+" : "-"} ${truncate(line.text)}`);
    if (changeItems.length >= 4) break;
  }

  const citations = input.citations ?? [];
  let sources: ArtifactRevisionSource[] = citations.map((citation) => ({
    id: citation.id,
    title: citation.title,
    detail: citation.quote ?? "",
    fromCurrent: false,
  }));
  if (sources.length === 0) {
    sources = buildInlineSources({
      ref: input.ref,
      catalog: input.catalog,
      content,
    }).map((source) => ({
      id: source.id,
      title: source.title,
      detail: source.detail,
      fromCurrent: true,
    }));
  }

  return {
    ok: true,
    draft: {
      target: target.target,
      targetLabel,
      instruction: input.instruction.trim(),
      baseRevision: input.baseRevision,
      nextRevision,
      content,
      diff,
      whatChanged,
      changeSummary: `${whatChanged}：${diff.summary}`,
      changeItems,
      sources,
      risks: collectRevisionRisks({
        catalog: input.catalog,
        ref: input.ref,
        content,
      }),
    },
  };
}
