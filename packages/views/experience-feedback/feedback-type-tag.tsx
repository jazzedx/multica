"use client";

import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { experienceFeedbackTypeLabel, experienceFeedbackTypeTone } from "./feedback-labels";

/**
 * One hue per feedback type (问题 / 优化 / 需求), so the kind of a document is
 * legible before reading it. Everywhere the type shows up — this tag, the
 * display-id prefix, the row's leading dot — resolves back to these tones.
 *
 * The tag's text stays `text-foreground`: brand and info both sit near 4.1:1
 * on their 10% tint, under the 4.5:1 an 11px label needs. The dot, border and
 * tint carry the hue; the label stays readable.
 */
const TYPE_TONE: Record<string, { tag: string; dot: string; edge: string }> = {
  problem: {
    tag: "border-destructive/25 bg-destructive/10 dark:bg-destructive/15",
    dot: "bg-destructive",
    edge: "border-destructive/40",
  },
  optimization: {
    tag: "border-info/25 bg-info/10 dark:bg-info/15",
    dot: "bg-info",
    edge: "border-info/40",
  },
  requirement: {
    tag: "border-warning/35 bg-warning/10 dark:bg-warning/15",
    dot: "bg-warning",
    edge: "border-warning/40",
  },
};

const FALLBACK_TONE = {
  tag: "border-border bg-muted",
  dot: "bg-muted-foreground/60",
  edge: "border-border",
};

function toneFor(typeKey: string) {
  return TYPE_TONE[experienceFeedbackTypeTone(typeKey)] ?? FALLBACK_TONE;
}

export function FeedbackTypeTag({ typeKey, className }: { typeKey: string; className?: string }) {
  const { t } = useT("issues");
  const label = experienceFeedbackTypeLabel(t, typeKey);
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-micro font-medium leading-4 text-foreground",
        toneFor(typeKey).tag,
        className,
      )}
    >
      <FeedbackTypeDot typeKey={typeKey} />
      <span className="truncate" title={label}>{label}</span>
    </span>
  );
}

/** The type as a bare dot, for slots too narrow for the tag. */
export function FeedbackTypeDot({ typeKey, className }: { typeKey: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-2 shrink-0 rounded-full", toneFor(typeKey).dot, className)}
    />
  );
}

/** Coloured left edge for a card, so a type reads at the frame. */
export function feedbackTypeEdgeClass(typeKey: string): string {
  return toneFor(typeKey).edge;
}
