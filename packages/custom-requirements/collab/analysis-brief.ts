import { stepsInOrder } from "./config";
import type { FlowConfig, FlowStep, StepArtifact } from "./contract";
import type { ResearchBrief, ResearchPainPoint } from "./research-brief";
import { isPrdStep, scopeApprovalProblems } from "./scope";

/**
 * The product-analysis station's structured spec, parsed from the root
 * requirement's body or its registered PRD document. Everything here is pure
 * data in and data out: the page renders these items and never invents one.
 */
export type SpecPriority = "P0" | "P1" | "P2";

/** `aligned` is never inferred; it needs an explicit status in the spec text. */
export type SpecItemStatus = "draft" | "clarifying" | "review" | "aligned";

export type SpecFilter = "all" | "p0" | "clarifying";

export interface SpecItem {
  /** Normalised `REQ-001` id. */
  id: string;
  title: string;
  priority: SpecPriority | null;
  /** The pain point or research finding the item comes from, as written. */
  source: string | null;
  /** 0–100 when the spec states a mapping percentage. */
  mappingPercent: number | null;
  status: SpecItemStatus;
  businessRules: readonly string[];
  acceptanceCriteria: readonly string[];
}

export interface AnalysisBrief {
  items: readonly SpecItem[];
}

export const EMPTY_ANALYSIS_BRIEF: AnalysisBrief = { items: [] };

const ANALYSIS_STEP_IDS: readonly string[] = ["prd", "station_2", "station_3", "station_4"];
const ANALYSIS_TITLE = /产品分析|需求分析|UED\s*设计/;

/**
 * Whether a flow column is shown in the shared analysis workspace: the
 * product drafting step, the seeded 产品分析 / PRD 定稿 / UED 设计 columns, or
 * a column renamed to say 产品分析, 需求分析 or UED 设计. The stations keep
 * their own gates; only the workspace presentation is shared.
 */
export function isAnalysisStep(step: FlowStep): boolean {
  if (isPrdStep(step)) return true;
  if (ANALYSIS_STEP_IDS.includes(step.id)) return true;
  return ANALYSIS_TITLE.test(step.title.trim());
}

export interface StepTriggerPoint {
  stepTitle: string;
  /** Title of the nearest gate before the step that unlocks it, when the flow has one. */
  gateTitle: string | null;
}

/**
 * When a step is triggered: the step whose title matches and the gate right
 * before it that unlocks it. A flow that draws PRD 定稿 and UED 设计 as their
 * own stations answers which gate releases each one; null when no step matches.
 */
export function triggerPointFor(config: FlowConfig, pattern: RegExp): StepTriggerPoint | null {
  const steps = stepsInOrder(config);
  const step = steps.find((candidate) => pattern.test(candidate.title.trim()));
  if (!step) return null;
  const orderOf = new Map(steps.map((candidate) => [candidate.id, candidate.order]));
  const preceding = config.gates
    .filter(
      (gate) =>
        gate.unlocks.includes(step.id) && (orderOf.get(gate.afterStep) ?? 0) < step.order,
    )
    .sort(
      (a, b) => (orderOf.get(b.afterStep) ?? 0) - (orderOf.get(a.afterStep) ?? 0),
    );
  return { stepTitle: step.title, gateTitle: preceding[0]?.title ?? null };
}

const ITEM_HEADING = /^(#{2,6})\s+(REQ-\d+)[\s:：\-—–.、|｜]*(.*)$/i;
const ANY_HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*(?:[-*+]|\d+[.)、])\s+(.+)$/;
const PRIORITY_FIELD = /(?:\*\*)?(?:优先级|priority)(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(P[0-2])\b/i;
const SOURCE_FIELD = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:来源痛点|来源|source)(?:\*\*)?\s*[:：]\s*(.+)$/i;
const MAPPING_FIELD = /(?:\*\*)?(?:研发映射进度|映射进度|mapping)(?:\*\*)?\s*[:：]?\s*(?:\*\*)?\s*(\d{1,3})\s*%/i;
const STATUS_FIELD = /(?:\*\*)?(?:评审状态|状态|status)(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(已对齐|待澄清|待评审|草稿)/;
const RULE_LABEL = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:业务规则与前置条件|业务规则|前置条件|规则)(?:\*\*)?\s*[:：]\s*(.*)$/;
const ACCEPTANCE_LABEL = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:业务验收标准|验收标准|AC)(?:\*\*)?\s*[:：]\s*(.*)$/;
const SECTION_ONLY = /^\s*(?:\*\*)?(业务规则与前置条件|业务规则|前置条件|验收标准|业务验收标准)(?:\*\*)?\s*$/;
const RULE_HEADING = /业务规则|前置条件|规则/;
const ACCEPTANCE_HEADING = /验收标准|验收/;

const STATUS_BY_LABEL: Readonly<Record<string, SpecItemStatus>> = {
  已对齐: "aligned",
  待澄清: "clarifying",
  待评审: "review",
  草稿: "draft",
};

function stripFormatting(text: string): string {
  return text
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function deriveStatus(
  explicit: SpecItemStatus | null,
  rules: number,
  acceptance: number,
): SpecItemStatus {
  if (explicit) return explicit;
  if (rules === 0 || acceptance === 0) return "draft";
  return "review";
}

function parseItemBlock(
  id: string,
  rawTitle: string,
  headingLevel: number,
  blockLines: readonly string[],
): SpecItem {
  const normalisedId = id.toUpperCase();
  const title = stripFormatting(rawTitle).replace(/^[-—–:：\s]+/, "") || normalisedId;
  let priority: SpecPriority | null = null;
  let source: string | null = null;
  let mappingPercent: number | null = null;
  let explicitStatus: SpecItemStatus | null = null;
  const businessRules: string[] = [];
  const acceptanceCriteria: string[] = [];
  let section: "rules" | "acceptance" | null = null;

  for (const rawLine of blockLines) {
    const line = rawLine.trim();
    if (!line) continue;

    const heading = ANY_HEADING.exec(line);
    if (heading && heading[1]!.length > headingLevel) {
      const text = stripFormatting(heading[2] ?? "");
      section = RULE_HEADING.test(text)
        ? "rules"
        : ACCEPTANCE_HEADING.test(text)
          ? "acceptance"
          : null;
      continue;
    }

    const sectionOnly = SECTION_ONLY.exec(line);
    if (sectionOnly) {
      section = RULE_HEADING.test(sectionOnly[1]!) ? "rules" : "acceptance";
      continue;
    }

    const priorityMatch = PRIORITY_FIELD.exec(line);
    if (priorityMatch) {
      priority = priorityMatch[1]!.toUpperCase() as SpecPriority;
      continue;
    }
    const mappingMatch = MAPPING_FIELD.exec(line);
    if (mappingMatch) {
      const percent = Number(mappingMatch[1]);
      if (Number.isFinite(percent)) {
        mappingPercent = Math.max(0, Math.min(100, Math.round(percent)));
      }
      continue;
    }
    const sourceMatch = SOURCE_FIELD.exec(line);
    if (sourceMatch) {
      const value = stripFormatting(sourceMatch[1] ?? "");
      if (value) source = value;
      continue;
    }
    const statusMatch = STATUS_FIELD.exec(line);
    if (statusMatch) {
      explicitStatus = STATUS_BY_LABEL[statusMatch[1]!] ?? null;
      continue;
    }

    const ruleLabel = RULE_LABEL.exec(line);
    if (ruleLabel) {
      const value = stripFormatting(ruleLabel[1] ?? "");
      if (value) businessRules.push(value);
      section = "rules";
      continue;
    }
    const acceptanceLabel = ACCEPTANCE_LABEL.exec(line);
    if (acceptanceLabel) {
      const value = stripFormatting(acceptanceLabel[1] ?? "");
      if (value) acceptanceCriteria.push(value);
      section = "acceptance";
      continue;
    }

    const bullet = BULLET.exec(line);
    if (bullet && section) {
      const value = stripFormatting(bullet[1] ?? "");
      if (!value) continue;
      if (section === "rules") businessRules.push(value);
      else acceptanceCriteria.push(value);
    }
  }

  return {
    id: normalisedId,
    title,
    priority,
    source,
    mappingPercent,
    status: deriveStatus(explicitStatus, businessRules.length, acceptanceCriteria.length),
    businessRules,
    acceptanceCriteria,
  };
}

/**
 * Parses `### REQ-001 标题` blocks from Markdown. An item ends at the next
 * heading of the same or a higher level, so a later top-level section never
 * leaks its bullets into the last item. A body without REQ blocks yields an
 * empty list instead of a guessed item.
 */
export function parseSpecItems(markdown: string | null | undefined): SpecItem[] {
  const text = markdown?.replace(/\r\n?/g, "\n") ?? "";
  if (!text.trim()) return [];
  const items: SpecItem[] = [];
  let current: { id: string; title: string; level: number; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    items.push(parseItemBlock(current.id, current.title, current.level, current.lines));
    current = null;
  };

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    const itemHeading = ITEM_HEADING.exec(trimmed);
    if (itemHeading) {
      flush();
      current = {
        id: itemHeading[2]!,
        title: itemHeading[3] ?? "",
        level: itemHeading[1]!.length,
        lines: [],
      };
      continue;
    }
    if (!current) continue;
    const heading = ANY_HEADING.exec(trimmed);
    if (heading && heading[1]!.length <= current.level) {
      flush();
      continue;
    }
    current.lines.push(line);
  }
  flush();

  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export interface AnalysisSources {
  /** Registered PRD document content, preferred when it carries REQ blocks. */
  prdContent?: string | null;
  /** Root requirement issue body, the fallback source. */
  issueDescription?: string | null;
}

export function analysisBriefFromSources(sources: AnalysisSources): AnalysisBrief {
  const fromPrd = parseSpecItems(sources.prdContent);
  if (fromPrd.length > 0) return { items: fromPrd };
  return { items: parseSpecItems(sources.issueDescription) };
}

export interface SpecFilterCounts {
  all: number;
  p0: number;
  clarifying: number;
}

export function specFilterCounts(items: readonly SpecItem[]): SpecFilterCounts {
  return {
    all: items.length,
    p0: items.filter((item) => item.priority === "P0").length,
    clarifying: items.filter((item) => item.status === "clarifying").length,
  };
}

export function filterSpecItems(items: readonly SpecItem[], filter: SpecFilter): SpecItem[] {
  if (filter === "p0") return items.filter((item) => item.priority === "P0");
  if (filter === "clarifying") return items.filter((item) => item.status === "clarifying");
  return [...items];
}

export interface SpecOutlineCounts {
  items: number;
  clarifying: number;
  missingRules: number;
  missingAcceptance: number;
  missingSource: number;
}

export function specOutlineCounts(items: readonly SpecItem[]): SpecOutlineCounts {
  return {
    items: items.length,
    clarifying: items.filter((item) => item.status === "clarifying").length,
    missingRules: items.filter((item) => item.businessRules.length === 0).length,
    missingAcceptance: items.filter((item) => item.acceptanceCriteria.length === 0).length,
    missingSource: items.filter((item) => !item.source).length,
  };
}

export interface SpecTraceability {
  /** Items that name no source pain point. */
  unsourced: readonly SpecItem[];
  /** Research pain points no item references. */
  uncoveredPainPoints: readonly ResearchPainPoint[];
}

export function specTraceability(
  items: readonly SpecItem[],
  research: Pick<ResearchBrief, "painPoints">,
): SpecTraceability {
  const sources = items.flatMap((item) => (item.source ? [item.source] : []));
  const references = (source: string, point: ResearchPainPoint) =>
    source.includes(point.id) || (point.title.trim() !== "" && source.includes(point.title.trim()));
  return {
    unsourced: items.filter((item) => !item.source),
    uncoveredPainPoints: research.painPoints.filter(
      (point) => !sources.some((source) => references(source, point)),
    ),
  };
}

export interface AnalysisChecklistInput {
  config: Parameters<typeof scopeApprovalProblems>[0];
  gateId: string;
  artifacts: readonly StepArtifact[];
  items: readonly SpecItem[];
}

/**
 * What still blocks the station's gate: the scope gate's artifact rules plus
 * the spec's own gaps. Without parsed items only the scope rules apply, so an
 * unparsed document does not look like a failed review.
 */
export function analysisGateChecklist({
  config,
  gateId,
  artifacts,
  items,
}: AnalysisChecklistInput): string[] {
  const problems = [...scopeApprovalProblems(config, gateId, artifacts)];
  if (items.length === 0) return problems;
  const clarifying = items.filter((item) => item.status === "clarifying").length;
  if (clarifying > 0) problems.push(`还有 ${clarifying} 条需求待澄清`);
  const missingRules = items.filter((item) => item.businessRules.length === 0).length;
  if (missingRules > 0) problems.push(`还有 ${missingRules} 条需求缺少业务规则`);
  const missingAcceptance = items.filter((item) => item.acceptanceCriteria.length === 0).length;
  if (missingAcceptance > 0) problems.push(`还有 ${missingAcceptance} 条需求缺少验收标准`);
  return problems;
}
