import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import type { EvidenceRef, ResolvedEvidence } from "./evidence-references";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/**
 * Citation card shared by knowledge pages and requirement pages: shows source,
 * time, speaker and position, and opens the original paragraph in one click.
 */
export function EvidenceReferenceCard({
  evidence,
  onOpen,
}: {
  evidence: ResolvedEvidence | null;
  onOpen?: (ref: EvidenceRef) => void;
}) {
  if (!evidence) return null;
  const { ref, material, paragraph, source, collectedAt, speaker, position } = evidence;
  return (
    <button
      type="button"
      data-evidence-ref={ref.materialId + "#" + ref.anchor}
      aria-label={`${RESEARCH_COPY.evidence.openEvidence} ${ref.materialId}#${ref.anchor}`}
      onClick={() => onOpen?.(ref)}
      className={cn(
        "grid w-full min-w-0 grid-cols-1 gap-1 rounded-lg border border-surface-border bg-surface px-2.5 py-2 text-left transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
        focusRing,
      )}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
        <span className="font-mono text-foreground">{ref.materialId}#{ref.anchor}</span>
        <span>{`${RESEARCH_COPY.evidence.sourceLabel}：${source || material.name}`}</span>
        <span>{`${RESEARCH_COPY.evidence.collectedAtLabel}：${collectedAt || "—"}`}</span>
        <span>{`${RESEARCH_COPY.evidence.speakerLabel}：${speaker}`}</span>
        <span>{`${RESEARCH_COPY.evidence.positionLabel}：${position}`}</span>
      </span>
      <span className="min-w-0 break-words text-label">{paragraph.text}</span>
    </button>
  );
}
