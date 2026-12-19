import { COLLAB_COPY } from "./copy";

/**
 * The structured requirement analysis Mika returns in a real chat reply.
 *
 * Mika has no dedicated structured-output contract on the platform, so the
 * workbench asks for one fenced block named `analysis-package` inside the
 * reply and parses it here. Nothing is synthesised on the client: when the
 * reply carries no valid block, the page shows that no package exists yet.
 */
export interface AnalysisPackage {
  /** What the requirement is meant to achieve. */
  goal: string;
  /** In-scope behaviours and boundaries. */
  scope: string[];
  /** Explicitly out of scope. */
  exclusions: string[];
  /** Deliverables Mika expects. */
  deliverables: string[];
  /** How a person will accept the work. */
  acceptance: string[];
  /** Questions still waiting for the person's answer. */
  openQuestions: string[];
}

export const ANALYSIS_FENCE_LANGUAGE = "analysis-package";

/** One parsed package found in an assistant message. */
export interface AnalysisFinding {
  pkg: AnalysisPackage;
  /** Stable identity of the package content; a revision changes it. */
  fingerprint: string;
  /** The assistant message the package came from. */
  messageId: string;
}

const FENCE = /```([A-Za-z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g;

const KEYS = {
  goal: ["goal", "目标"],
  scope: ["scope", "范围", "范围与边界"],
  exclusions: ["exclusions", "exclusion", "排除项", "范围外"],
  deliverables: ["deliverables", "deliverable", "交付物"],
  acceptance: ["acceptance", "acceptanceCriteria", "acceptance_criteria", "验收标准"],
  openQuestions: ["openQuestions", "open_questions", "questions", "待确认项", "待确认问题"],
} as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pick(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (key in record) return record[key];
  }
  return undefined;
}

function stringList(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const trimmed = entry.trim();
    if (trimmed) items.push(trimmed);
  }
  return items;
}

/**
 * Validates one parsed JSON value as a package. A missing list reads as empty,
 * while a wrong type or an empty goal is rejected so a half-shaped object is
 * never shown as a confirmed analysis.
 */
export function normalizeAnalysisPackage(value: unknown): AnalysisPackage | null {
  const record = asRecord(value);
  if (!record) return null;
  const rawGoal = pick(record, KEYS.goal);
  const goal = typeof rawGoal === "string" ? rawGoal.trim() : "";
  if (!goal) return null;
  const lists = {
    scope: stringList(pick(record, KEYS.scope)),
    exclusions: stringList(pick(record, KEYS.exclusions)),
    deliverables: stringList(pick(record, KEYS.deliverables)),
    acceptance: stringList(pick(record, KEYS.acceptance)),
    openQuestions: stringList(pick(record, KEYS.openQuestions)),
  };
  if (Object.values(lists).some((value) => value === null)) return null;
  return {
    goal,
    scope: lists.scope ?? [],
    exclusions: lists.exclusions ?? [],
    deliverables: lists.deliverables ?? [],
    acceptance: lists.acceptance ?? [],
    openQuestions: lists.openQuestions ?? [],
  };
}

function parseBlock(body: string): AnalysisPackage | null {
  const text = body.trim();
  if (!text) return null;
  // The prompt asks for bare JSON; tolerate a leading prose line before `{`.
  const candidates = [text];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = normalizeAnalysisPackage(JSON.parse(candidate));
      if (parsed) return parsed;
    } catch {
      // Not JSON: try the next candidate.
    }
  }
  return null;
}

/**
 * All valid analysis packages in one reply's fenced blocks, in order. Only
 * fenced blocks are considered so JSON the person typed in prose never turns
 * into a package.
 */
export function parseAnalysisPackages(reply: string): AnalysisPackage[] {
  const found: AnalysisPackage[] = [];
  for (const match of reply.matchAll(FENCE)) {
    const language = (match[1] ?? "").trim().toLowerCase();
    const body = match[2] ?? "";
    const pkg = parseBlock(body);
    if (!pkg) continue;
    // A bare `json` fence only counts when its object actually carries the
    // package's goal plus at least one package list key.
    if (language && language !== ANALYSIS_FENCE_LANGUAGE && language !== "json") continue;
    found.push(pkg);
  }
  return found;
}

/** The last valid package in one assistant reply, or null when none exists. */
export function parseAnalysisPackage(reply: string): AnalysisPackage | null {
  return parseAnalysisPackages(reply).at(-1) ?? null;
}

/** Stable content identity of a package; a changed field changes the fingerprint. */
export function analysisFingerprint(pkg: AnalysisPackage): string {
  return JSON.stringify([
    pkg.goal,
    pkg.scope,
    pkg.exclusions,
    pkg.deliverables,
    pkg.acceptance,
    pkg.openQuestions,
  ]);
}

/** The reply text a person reads: the machine package block is rendered as a card instead. */
export function stripAnalysisPackages(reply: string): string {
  return reply
    .replace(FENCE, (whole, language: string, body: string) => {
      const lang = language.trim().toLowerCase();
      if (lang && lang !== ANALYSIS_FENCE_LANGUAGE && lang !== "json") return whole;
      return parseBlock(body) ? "" : whole;
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function listLines(items: readonly string[]): string[] {
  if (items.length === 0) return [`- ${COLLAB_COPY.mika.analysisEmptyList}`];
  return items.map((item) => `- ${item}`);
}

/** The package as markdown, for the handoff record on the root issue. */
export function formatAnalysisPackage(pkg: AnalysisPackage): string {
  const fields = COLLAB_COPY.mika.fields;
  return [
    `### ${fields.goal}`,
    pkg.goal,
    "",
    `### ${fields.scope}`,
    ...listLines(pkg.scope),
    "",
    `### ${fields.exclusions}`,
    ...listLines(pkg.exclusions),
    "",
    `### ${fields.deliverables}`,
    ...listLines(pkg.deliverables),
    "",
    `### ${fields.acceptance}`,
    ...listLines(pkg.acceptance),
    "",
    `### ${fields.openQuestions}`,
    ...listLines(pkg.openQuestions),
  ].join("\n");
}

/**
 * The package in the latest assistant reply, with the message it came from.
 * Older replies are kept in history, so the newest package wins.
 */
export function latestAnalysis(
  messages: readonly { id: string; role: string; content: string }[],
): AnalysisFinding | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "assistant") continue;
    const pkg = parseAnalysisPackage(message.content);
    if (pkg) return { pkg, fingerprint: analysisFingerprint(pkg), messageId: message.id };
  }
  return null;
}

/**
 * The message sent to Mika to bring a requirement into the conversation and
 * ask for the analysis package. It only restates the real requirement and the
 * real fixed stages; the reply itself always comes from Mika's chat session.
 */
export function buildAnalysisRequest(input: {
  identifier: string;
  title: string;
  description: string | null | undefined;
  stages: readonly { title: string }[];
}): string {
  const body = input.description?.trim() || "（需求正文为空，请先向我追问澄清。）";
  const stages = input.stages.map((stage, index) => `${index + 1}. ${stage.title}`).join("\n");
  return [
    `请分析需求 ${input.identifier}「${input.title}」，先追问不清楚的地方，再形成需求分析包。`,
    "",
    "## 需求正文",
    body,
    "",
    "## 固定流程阶段（来自真实工作流配置，只作参考，不要修改）",
    stages || "（暂无阶段）",
    "",
    "请用中文回复，内容包括：目标、范围与边界、排除项、交付物、验收标准、待确认项。并在回复末尾附上一个 ```analysis-package 代码块，内容为 JSON：",
    '{"goal":"...","scope":["..."],"exclusions":["..."],"deliverables":["..."],"acceptance":["..."],"openQuestions":["..."]}',
    "只依据需求正文与我的回答分析，不要编造未确认的事实；在我说确认之前不要派发或执行任务。",
  ].join("\n");
}
