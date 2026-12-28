import { ANALYSIS_GATE_SEQUENCE, analysisArtifacts, type AnalysisGateId } from "../../lifecycle";
import type { AnalysisPackage } from "./analysis-model";
import { summarizeKnowledgeRefs } from "./count-model";
import {
  ANALYSIS_ARTIFACT_CONFIGS,
  isOpenQuestion,
  stageDocMatchesRequirement,
  type AnalysisArtifactKind,
  type DocsCatalog,
} from "./model";

/**
 * MULT-131 pure projections for the studio workspace: G2–G5 step states,
 * context capsule counts from the assembled analysis package, G3 soft-risk
 * signing notes that round-trip through gate comments, and the requirement's
 * artifact list shared by the right-rail artifacts and versions tabs.
 */

export type StudioStepState = "done" | "now" | "pending";
export type StudioStepHint = "confirm" | "generate";

export interface StudioStep {
  gateId: AnalysisGateId;
  state: StudioStepState;
  hint: StudioStepHint | null;
}

export function buildStudioSteps(input: {
  approvedGates: readonly string[];
  nextGate: AnalysisGateId | null;
  /** Whether the artifact a gate signs off already exists. */
  artifactReady?: Partial<Record<AnalysisGateId, boolean>>;
}): StudioStep[] {
  return ANALYSIS_GATE_SEQUENCE.map((gateId) => {
    if (input.approvedGates.includes(gateId)) {
      return { gateId, state: "done", hint: null };
    }
    if (input.nextGate === gateId) {
      const ready = input.artifactReady?.[gateId];
      return {
        gateId,
        state: "now",
        hint: ready === false ? "generate" : "confirm",
      };
    }
    return { gateId, state: "pending", hint: null };
  });
}

export interface StudioContextCapsuleCounts {
  materials: number;
  materialFound: number;
  materialMissing: number;
  knowledge: number;
  knowledgeConfirmed: number;
  knowledgePending: number;
  knowledgeMissing: number;
  knowledgeDeprecated: number;
  pendingKnowledge: number;
  openQuestions: number;
  stageDocs: number;
}

export function buildStudioContextCapsules(
  pkg: Pick<AnalysisPackage, "materials" | "knowledge" | "openQuestions" | "stageDocs">,
): StudioContextCapsuleCounts {
  const materialFound = pkg.materials.filter((material) => material.found).length;
  const knowledge = summarizeKnowledgeRefs(
    pkg.knowledge.filter((ref) => !isOpenQuestion({ id: ref.id })),
  );
  return {
    materials: pkg.materials.length,
    materialFound,
    materialMissing: pkg.materials.length - materialFound,
    knowledge: knowledge.total,
    knowledgeConfirmed: knowledge.confirmed,
    knowledgePending: knowledge.pending,
    knowledgeMissing: knowledge.missing,
    knowledgeDeprecated: knowledge.deprecated,
    pendingKnowledge: knowledge.pending,
    openQuestions: pkg.openQuestions.length,
    stageDocs: pkg.stageDocs.length,
  };
}

export interface G3RiskRecord {
  count: number;
  risks: string[];
}

const G3_RISK_HEADER = /^PRD 确认风险签认（(\d+)\s*项）[：:]$/;
const GATE_3_MARKER = /<!--\s*pipeline:gate\s+gate=gate_3\s*-->/;

/**
 * Formats the gate note for a human G3 approval. The server persists the note
 * verbatim inside the `pipeline:gate gate=gate_3` comment, so the recorded
 * risk list is readable again after a refresh without new storage.
 */
export function formatG3RiskNote(risks: readonly string[], note?: string): string {
  const clean = risks.map((risk) => risk.trim()).filter(Boolean);
  const parts: string[] = [];
  if (clean.length > 0) {
    parts.push(
      [`PRD 确认风险签认（${clean.length} 项）：`, ...clean.map((risk) => `- ${risk}`)].join("\n"),
    );
  }
  const extra = note?.trim();
  if (extra) parts.push(extra);
  return parts.join("\n\n");
}

/** Reads the risk list recorded by a prior G3 approval from the timeline. */
export function readG3RiskRecord(
  comments: readonly { content?: string | null }[],
): G3RiskRecord | null {
  let record: G3RiskRecord | null = null;
  for (const comment of comments) {
    const content = comment.content ?? "";
    if (!GATE_3_MARKER.test(content)) continue;
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const header = G3_RISK_HEADER.exec((lines[index] ?? "").trim());
      if (!header) continue;
      const count = Number(header[1]);
      const risks: string[] = [];
      for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
        const line = (lines[cursor] ?? "").trim();
        if (!line) break;
        const item = /^-\s+(.+)$/.exec(line);
        if (!item) break;
        risks.push((item[1] ?? "").trim());
      }
      if (risks.length > 0 && Number.isFinite(count) && count > 0) {
        record = { count, risks: risks.slice(0, count) };
      }
      break;
    }
  }
  return record;
}

export interface StudioArtifactMarker {
  step: string;
  title: string;
  docId?: string;
  kind?: string;
}

export interface StudioArtifactItem {
  docId: string;
  title: string;
  category: string;
  revision: number | null;
  /** Existing catalog `状态/版本说明` text; empty when unavailable. */
  status: string;
  registered: boolean;
  kind: AnalysisArtifactKind | null;
}

const KIND_BY_CATEGORY: Readonly<Record<string, AnalysisArtifactKind>> = {
  PRD: "prd",
  UED: "ued",
  契约与决策: "contract",
  "4A 架构": "architecture",
};

const KIND_ORDER = new Map<AnalysisArtifactKind, number>(
  ANALYSIS_ARTIFACT_CONFIGS.map((config, index) => [config.kind, index]),
);

function artifactOrder(item: StudioArtifactItem): number {
  return item.kind ? (KIND_ORDER.get(item.kind) ?? 99) : 99;
}

/**
 * Requirement-related stage docs from the catalog plus registered artifact
 * markers that cannot be resolved in the catalog yet. The same list drives
 * the artifacts card list and the versions tab.
 */
export function buildStudioArtifacts(input: {
  catalog: DocsCatalog | null;
  requirementId: string;
  markers: readonly StudioArtifactMarker[];
}): StudioArtifactItem[] {
  const report = analysisArtifacts(input.markers);
  const markerByDoc = new Map<string, { kind: AnalysisArtifactKind; title: string }>();
  for (const config of ANALYSIS_ARTIFACT_CONFIGS) {
    const current = report.current[config.kind];
    if (!current?.docId) continue;
    markerByDoc.set(current.docId, {
      kind: config.kind,
      title: current.title || config.label,
    });
  }

  const items: StudioArtifactItem[] = [];
  const seen = new Set<string>();
  for (const doc of input.catalog?.stageDocs ?? []) {
    if (!doc.docId || !stageDocMatchesRequirement(doc, input.requirementId)) continue;
    if (seen.has(doc.docId)) continue;
    seen.add(doc.docId);
    const marker = markerByDoc.get(doc.docId);
    const kind = marker?.kind ?? KIND_BY_CATEGORY[doc.category.trim()] ?? null;
    items.push({
      docId: doc.docId,
      title: doc.docTitle,
      category: doc.category,
      revision: doc.revision,
      status: doc.versionNote,
      registered: Boolean(marker),
      kind,
    });
  }

  for (const [docId, marker] of markerByDoc) {
    if (seen.has(docId)) continue;
    const config = ANALYSIS_ARTIFACT_CONFIGS.find((entry) => entry.kind === marker.kind);
    items.push({
      docId,
      title: marker.title,
      category: config?.category ?? marker.kind,
      revision: null,
      status: "",
      registered: true,
      kind: marker.kind,
    });
  }

  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (left, right) => artifactOrder(left.item) - artifactOrder(right.item) || left.index - right.index,
    )
    .map(({ item }) => item);
}
