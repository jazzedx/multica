import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { UNKNOWN_SPEAKER } from "./evidence-model";
import { materialDisplayName } from "./model";
import type { EvidenceRef, ResolvedEvidence } from "./evidence-references";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/**
 * Citation card shared by knowledge pages, requirement pages and the review
 * queue: shows source, time, speaker and position, and opens the original
 * paragraph in one click.
 */
export function EvidenceReferenceCard({
  evidence,
  onOpen,
  reviewLocate,
}: {
  evidence: ResolvedEvidence | null;
  onOpen?: (ref: EvidenceRef) => void;
  reviewLocate?: string;
}) {
  if (!evidence) return null;
  const { ref, quote, source, collectedAt, position } = evidence;
  const materialName = evidence.materialName || materialDisplayName(evidence.material);
  const rawSpeaker = evidence.speakerLabel || evidence.speaker;
  const speakerLabel = rawSpeaker && rawSpeaker !== UNKNOWN_SPEAKER ? rawSpeaker : "—";
  return (
    <button
      type="button"
      data-evidence-ref={`${ref.materialId}#${ref.anchor}`}
      data-review-locate={reviewLocate}
      aria-label={`${RESEARCH_COPY.evidence.openEvidence} ${ref.materialId}#${ref.anchor}`}
      onClick={() => onOpen?.(ref)}
      className={cn(
        "grid w-full min-w-0 grid-cols-1 gap-1 rounded-lg border border-surface-border bg-surface px-2.5 py-2 text-left transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
        focusRing,
      )}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
        <span className="font-mono text-foreground">{`${materialName} · ${ref.anchor}`}</span>
      </span>
      <span className="min-w-0 break-words whitespace-pre-wrap text-label">{quote}</span>
      <span
        data-evidence-meta
        className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 text-caption text-muted-foreground"
      >
        <span>{`${RESEARCH_COPY.evidence.sourceLabel}${source || "—"}`}</span>
        <span>{`时间：${collectedAt || "—"}`}</span>
        <span>{`${RESEARCH_COPY.evidence.speakerLabel}：${speakerLabel}`}</span>
        <span>{`${RESEARCH_COPY.evidence.positionLabel}：${position}`}</span>
      </span>
      <span className="text-caption font-medium text-primary">
        {RESEARCH_COPY.evidence.locateOriginal}
      </span>
    </button>
  );
}
