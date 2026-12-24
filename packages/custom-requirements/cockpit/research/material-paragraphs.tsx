import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { UNKNOWN_SPEAKER, type MaterialParagraph } from "./evidence-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/**
 * Read-only paragraph list of a material's original text. Each paragraph shows
 * its stable anchor (`p-01` / `§2.1`), speaker and text; the paragraph targeted
 * by a deep link is highlighted and scrolled into view once.
 */
export function MaterialParagraphs({
  materialId,
  paragraphs,
  highlightAnchor,
}: {
  materialId: string;
  paragraphs: readonly MaterialParagraph[];
  highlightAnchor?: string | null;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const scrolledRef = useRef<string | null>(null);

  useEffect(() => {
    if (!highlightAnchor) return;
    if (scrolledRef.current === highlightAnchor) return;
    scrolledRef.current = highlightAnchor;
    const node = document.querySelector<HTMLElement>(`[data-anchor="${highlightAnchor}"]`);
    node?.scrollIntoView?.({ block: "center" });
  }, [highlightAnchor]);

  const copyAnchor = async (anchor: string) => {
    const text = `${materialId}#${anchor}`;
    try {
      await navigator.clipboard?.writeText?.(text);
    } catch {
      // Clipboard may be unavailable; the label still confirms the anchor.
    }
    setCopied(anchor);
    setTimeout(() => setCopied((current) => (current === anchor ? null : current)), 1500);
  };

  if (paragraphs.length === 0) {
    return (
      <p data-paragraphs-empty className="text-caption text-muted-foreground">
        {RESEARCH_COPY.materialBodyEmpty}
      </p>
    );
  }

  return (
    <ol aria-label={RESEARCH_COPY.evidence.anchorLabel} data-material-paragraphs className="grid min-w-0 grid-cols-1 gap-1.5">
      {paragraphs.map((paragraph) => {
        const highlighted = highlightAnchor === paragraph.anchor;
        const hasSpeaker = paragraph.speaker && paragraph.speaker !== UNKNOWN_SPEAKER;
        return (
          <li
            key={paragraph.anchor}
            data-anchor={paragraph.anchor}
            data-anchor-highlight={highlighted ? "" : undefined}
            aria-current={highlighted ? "true" : undefined}
            className={cn(
              "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-lg border bg-background px-2 py-1.5",
              highlighted && "border-primary/60 bg-primary/5",
            )}
          >
            <div className="flex shrink-0 flex-col items-start gap-0.5">
              <span className="font-mono text-caption text-muted-foreground" title={paragraph.label}>
                {paragraph.label}
              </span>
              <button
                type="button"
                aria-label={`${RESEARCH_COPY.evidence.copyAnchor} ${paragraph.anchor}`}
                title={copied === paragraph.anchor ? RESEARCH_COPY.evidence.anchorCopied : RESEARCH_COPY.evidence.copyAnchor}
                onClick={() => void copyAnchor(paragraph.anchor)}
                className={cn("flex items-center gap-0.5 rounded-sm text-caption text-muted-foreground hover:text-foreground", focusRing)}
              >
                {copied === paragraph.anchor ? (
                  <Check className="size-3" aria-hidden="true" />
                ) : (
                  <Copy className="size-3" aria-hidden="true" />
                )}
                {copied === paragraph.anchor ? RESEARCH_COPY.evidence.anchorCopied : null}
              </button>
            </div>
            <div className="min-w-0">
              {hasSpeaker ? (
                <p data-paragraph-speaker className="text-caption font-medium text-muted-foreground">
                  {paragraph.role ? `${paragraph.speaker}（${paragraph.role}）` : paragraph.speaker}
                </p>
              ) : null}
              <p className="min-w-0 break-words whitespace-pre-wrap text-label">{paragraph.text}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
