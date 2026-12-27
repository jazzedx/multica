/**
 * Paragraph-level evidence references (`MAT-001#p-09`) shared by the materials
 * page, knowledge pages and requirement pages, plus the deep-link builder.
 */
import {
  anchorForQuote,
  resolveMaterialParagraphs,
  type ResolvedMaterialParagraph,
} from "./evidence-model";
import { materialDisplayName, type AssistantCitation, type KnowledgeBaseMaterial, type ProjectKnowledgeBase } from "./model";
import { workbenchUrl } from "../workbench-model";

export interface EvidenceRef {
  materialId: string;
  anchor: string;
}

export interface ResolvedEvidence {
  ref: EvidenceRef;
  material: KnowledgeBaseMaterial;
  paragraph: ResolvedMaterialParagraph;
  quote: string;
  materialName: string;
  source: string;
  collectedAt: string;
  speaker: string;
  speakerLabel: string;
  position: string;
  paragraphIndex: number;
}

const MATERIAL_ID_RE = /^MAT-\d{3,}$/;
const ANCHOR_RE = /^p-\d{2,}$/;

export function formatEvidenceRef(ref: EvidenceRef): string {
  return `${ref.materialId.trim().toUpperCase()}#${ref.anchor.trim()}`;
}

export function parseEvidenceRef(text: string): EvidenceRef | null {
  const normalized = (text ?? "")
    .replace(/\uFF03/g, "#")
    .replace(/\s+/g, "")
    .toUpperCase();
  const [materialId, anchor, extra] = normalized.split("#");
  if (extra !== undefined || !materialId || !anchor) return null;
  if (!MATERIAL_ID_RE.test(materialId)) return null;
  if (!ANCHOR_RE.test(anchor.toLowerCase())) return null;
  return { materialId, anchor: anchor.toLowerCase() };
}

/** Resolve a reference inside the given project catalog only (never跨项目). */
export function resolveEvidenceRef(
  catalog: ProjectKnowledgeBase | null,
  ref: EvidenceRef,
): ResolvedEvidence | null {
  if (!catalog) return null;
  const wanted = ref.materialId.trim().toUpperCase();
  const material = catalog.materials.find(
    (item) => item.materialId.trim().toUpperCase() === wanted,
  );
  if (!material) return null;
  const wantedAnchor = ref.anchor.trim().toLowerCase();
  const paragraph = resolveMaterialParagraphs(material).find(
    (item) => item.anchor.toLowerCase() === wantedAnchor,
  );
  if (!paragraph) return null;
  return {
    ref: { materialId: material.materialId, anchor: paragraph.anchor },
    material,
    paragraph,
    quote: paragraph.text,
    materialName: materialDisplayName(material),
    source: paragraph.source,
    collectedAt: paragraph.collectedAt,
    speaker: paragraph.speaker,
    speakerLabel: paragraph.speakerLabel,
    position: paragraph.position,
    paragraphIndex: paragraph.index,
  };
}

/** Deep link back to the material paragraph: `?zone=materials&material=…&anchor=…`. */
export function evidenceHref(
  slug: string,
  projectId: string,
  ref: EvidenceRef,
): string {
  return workbenchUrl(slug, "research", {
    project: projectId,
    zone: "materials",
    material: ref.materialId,
    anchor: ref.anchor,
  });
}

/** Parse the evidence deep-link params; invalid values are ignored. */
export function parseEvidenceParams(search: URLSearchParams | null | undefined): {
  material?: string;
  anchor?: string;
  materialStatus?: "all" | "failed" | "parsing" | "importing" | "ready";
} {
  if (!search) return {};
  const materialRaw = (search.get("material") ?? "").trim().toUpperCase();
  const anchorRaw = (search.get("anchor") ?? "").trim().toLowerCase();
  const statusRaw = (search.get("materialStatus") ?? "").trim().toLowerCase();
  const result: ReturnType<typeof parseEvidenceParams> = {};
  if (MATERIAL_URL_PATTERN.test(materialRaw)) result.material = materialRaw;
  if (ANCHOR_URL_PATTERN.test(anchorRaw)) result.anchor = anchorRaw;
  if (["all", "failed", "parsing", "importing", "ready"].includes(statusRaw)) {
    result.materialStatus = statusRaw as "all" | "failed" | "parsing" | "importing" | "ready";
  }
  return result;
}

const MATERIAL_URL_PATTERN = /^MAT-\d{3,}$/;
const ANCHOR_URL_PATTERN = /^p-\d{2,}$/;

/** Convert an assistant material citation into a paragraph reference. */
export function refFromCitation(
  material: Pick<KnowledgeBaseMaterial, "materialId" | "searchableText" | "speaker"> | null | undefined,
  citation: Pick<AssistantCitation, "id" | "quote" | "start" | "end">,
): EvidenceRef | null {
  if (!material) return null;
  const materialId = material.materialId.trim().toUpperCase();
  if (!MATERIAL_ID_RE.test(materialId)) return null;
  const anchor =
    anchorForQuote(material, { quote: citation.quote, start: citation.start, end: citation.end }) ??
    anchorForQuote(material, { quote: citation.quote });
  if (!anchor) return null;
  return { materialId, anchor };
}
