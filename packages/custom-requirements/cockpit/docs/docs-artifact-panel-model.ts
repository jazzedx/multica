import {
  ANALYSIS_GATE_SEQUENCE,
  ANALYSIS_GATE_TITLES,
  nextAnalysisGate,
  type AnalysisGateId,
} from "../../lifecycle";
import type {
  GatePrecheckItemView,
  GatePrecheckOptionView,
  GatePrecheckReportView,
} from "../p3/model";
import type { InlineGateRecord, ParsedGateState } from "./inline-artifact-model";

export interface ArtifactDocSection {
  /** Numeric section key such as `4` or `4.3`; empty when the heading has none. */
  key: string;
  heading: string;
  level: number;
  lines: string[];
}

const HEADING_LINE = /^(#{1,6})\s+(.+?)\s*$/;
const HEADING_NUMBER = /^(\d+(?:\.\d+)*)[.、]?\s+/;
const NUMBERED_HEADING = /^(\d+(?:\.\d+)*)[.、]?\s+(\S.*)$/;
const SENTENCE_END = /[。；;:：]$/;

/** Splits a Markdown document into addressable sections for the artifact body. */
export function splitArtifactDocSections(content: string): ArtifactDocSection[] {
  const sections: ArtifactDocSection[] = [];
  let current: ArtifactDocSection = { key: "", heading: "", level: 0, lines: [] };
  const flush = () => {
    if (current.heading || current.lines.some((line) => line.trim() !== "")) {
      sections.push(current);
    }
  };
  for (const line of content.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = HEADING_LINE.exec(line);
    if (heading) {
      flush();
      const level = heading[1]?.length ?? 1;
      const text = (heading[2] ?? "").trim();
      const numbered = HEADING_NUMBER.exec(text);
      current = {
        key: numbered ? (numbered[1] ?? "") : "",
        heading: text,
        level,
        lines: [],
      };
      continue;
    }
    // Plain numbered lines ("4. 风险与假设", "4.3 风险等级与应对") act as
    // headings in the generated docs; a trailing sentence end marks body text.
    const plain = NUMBERED_HEADING.exec(line);
    if (plain && !SENTENCE_END.test(line.trim()) && line.trim().length <= 60) {
      flush();
      const key = plain[1] ?? "";
      current = {
        key,
        heading: line.trim(),
        level: key.includes(".") ? 3 : 2,
        lines: [],
      };
      continue;
    }
    current.lines.push(line);
  }
  flush();
  return sections;
}

/** Section key a precheck item asks the reader to complete (for example §4.3). */
export function locateTargetForItem(
  item: Pick<GatePrecheckItemView, "checklist" | "detail">,
): string | null {
  const text = `${item.detail} ${item.checklist}`;
  const explicit = /§\s*(\d+(?:\.\d+)*)/.exec(text);
  if (explicit) return explicit[1] ?? null;
  const leading = /^(\d+(?:\.\d+)*)[.、]?\s/.exec(item.checklist.trim());
  if (leading) return leading[1] ?? null;
  return null;
}

/** Index of the section a `去补全` target points at, or -1 when none matches. */
export function findArtifactSectionIndex(
  sections: readonly ArtifactDocSection[],
  target: string | null,
): number {
  if (!target) return -1;
  const exact = sections.findIndex((section) => section.key === target);
  if (exact >= 0) return exact;
  const prefix = `${target}.`;
  const nested = sections.findIndex((section) => section.key.startsWith(prefix));
  if (nested >= 0) return nested;
  return sections.findIndex((section) => section.heading.includes(target));
}

export type ArtifactGateItemKind = "supplement" | "confirm";

export interface ArtifactGateItemView {
  id: string;
  kind: ArtifactGateItemKind;
  title: string;
  detail: string;
  /** Scroll/focus target inside the doc body (`4.3`), when one can be derived. */
  target: string | null;
  question: string;
  options: GatePrecheckOptionView[];
  selectedOptionId: string;
  selectedOptionLabel: string;
  resolved: boolean;
}

export type ArtifactGateCardState = "passed" | "pending" | "locked";

export interface ArtifactGateCardView {
  gateId: AnalysisGateId;
  code: string;
  title: string;
  state: ArtifactGateCardState;
  record: InlineGateRecord | null;
  items: ArtifactGateItemView[];
  /** Gate that still has to pass before this one can be signed. */
  lockedBy: AnalysisGateId | null;
  canSign: boolean;
}

export function artifactGateCode(gateId: AnalysisGateId): string {
  return `G${gateId.split("_")[1] ?? ""}`;
}

/** Turns the live precheck report into the per-item rows of a pending gate card. */
export function artifactGateItemsFromPrecheck(
  report: GatePrecheckReportView | null,
): ArtifactGateItemView[] {
  if (!report || report.degraded || !report.available) return [];
  const seen = new Set<string>();
  const rows: ArtifactGateItemView[] = [];
  for (const item of [...report.items, ...report.signoffItems]) {
    if (item.status === "pass" && !item.requiresConfirmation) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const options = Array.isArray(item.options) ? item.options : [];
    const question = (item.question ?? "").trim();
    const selectedOptionId = item.selectedOptionId ?? "";
    const selectedOptionLabel = item.selectedOptionLabel ?? "";
    const hasOptions = options.length > 0;
    const kind: ArtifactGateItemKind =
      hasOptions || question !== ""
        ? "confirm"
        : item.status === "disputed" || (item.status === "pass" && Boolean(item.requiresConfirmation))
          ? "confirm"
          : "supplement";
    const resolved =
      kind !== "confirm"
        ? false
        : hasOptions
          ? options.some((option) => option.id === selectedOptionId) ||
            (selectedOptionLabel !== "" &&
              options.some((option) => option.label === selectedOptionLabel))
          : selectedOptionId === "ack";
    rows.push({
      id: item.id,
      kind,
      title: kind === "confirm" && question !== "" ? question : item.checklist,
      detail: item.detail,
      target: locateTargetForItem(item),
      question,
      options: options.map((option) => ({ id: option.id, label: option.label })),
      selectedOptionId,
      selectedOptionLabel,
      resolved,
    });
  }
  return rows;
}

export interface ArtifactGateCardsInput {
  approvedGates: readonly AnalysisGateId[];
  records: ParsedGateState["records"];
  /** Precheck report for the next gate (null when unavailable or not requested). */
  precheck: GatePrecheckReportView | null;
}

/**
 * Derives the G2→G5 gate cards shown at the bottom of the artifact panel.
 * Rules are read-only: a gate is `passed` only when the timeline carries its
 * approval marker, `pending` only when it is the next gate in sequence, and
 * everything after it stays `locked`.
 */
export function artifactGateCards(input: ArtifactGateCardsInput): ArtifactGateCardView[] {
  const next = nextAnalysisGate(input.approvedGates);
  return ANALYSIS_GATE_SEQUENCE.map((gateId) => {
    const passed = input.approvedGates.includes(gateId);
    const isNext = next === gateId;
    const state: ArtifactGateCardState = passed ? "passed" : isNext ? "pending" : "locked";
    const items =
      isNext && input.precheck && input.precheck.gateId === gateId
        ? artifactGateItemsFromPrecheck(input.precheck)
        : [];
    const unresolvedSupplements = items.some((item) => item.kind === "supplement");
    const unresolvedConfirms = items.some(
      (item) => item.kind === "confirm" && !item.resolved,
    );
    const blocked =
      unresolvedSupplements ||
      unresolvedConfirms ||
      (input.precheck?.gateId === gateId && input.precheck.conclusion === "blocked");
    return {
      gateId,
      code: artifactGateCode(gateId),
      title: ANALYSIS_GATE_TITLES[gateId],
      state,
      record: passed ? input.records[gateId] ?? null : null,
      items,
      lockedBy: state === "locked" ? next : null,
      canSign: state === "pending" && !blocked,
    };
  });
}

export type ArtifactSignatureState = "signed" | "awaiting";

/** Header status: every analysis gate approved means the artifact is signed. */
export function artifactSignatureState(
  approvedGates: readonly AnalysisGateId[],
): ArtifactSignatureState {
  const next = nextAnalysisGate(approvedGates);
  return next === null ? "signed" : "awaiting";
}

export function artifactVersionLabel(version: number): string {
  return `v${version}`;
}

/** Title shown in the artifact header: `<kind> · <requirement title>`. */
export function artifactHeaderTitle(kindLabel: string, requirementTitle: string): string {
  return requirementTitle.trim() ? `${kindLabel} · ${requirementTitle.trim()}` : kindLabel;
}
