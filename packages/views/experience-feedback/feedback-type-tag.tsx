"use client";

import { cn } from "@multica/ui/lib/utils";
import { experienceFeedbackTypeLabel, experienceFeedbackTypeTone } from "./feedback-labels";

/**
 * One hue per feedback type (问题 / 优化 / 需求), so the kind of a document is
 * legible before reading it. Everywhere the type shows up — this tag, the
 * display-id prefix, the row's leading dot — resolves back to these tones.
 */
const TYPE_TONE: Record<string, { tag: string; dot: string; edge: string }> = {
  problem: {
    tag: "border-destructive/25 bg-destructive/10 text-destructive dark:bg-destructive/15 dark:text-destructive",
    dot: "bg-destructive",
    edge: "border-destructive/40",
  },
  optimization: {
    tag: "border-info/25 bg-info/10 text-info dark:bg-info/15",
    dot: "bg-info",
    edge: "border-info/40",
  },
  requirement: {
    tag: "border-violet-500/30 bg-violet-500/10 text-violet-600 dark:bg-violet-400/15 dark:text-violet-400",
    dot: "bg-violet-500",
    edge: "border-violet-500/40",
  },
};

const FALLBACK_TONE = {
  tag: "border-border bg-muted text-muted-foreground",
  dot: "bg-muted-foreground/60",
  edge: "border-border",
};

function toneFor(typeKey: string) {
  return TYPE_TONE[experienceFeedbackTypeTone(typeKey)] ?? FALLBACK_TONE;
}

export function FeedbackTypeTag({ typeKey, className }: { typeKey: string; className?: string }) {
  const label = experienceFeedbackTypeLabel(typeKey);
  return (
    <span
      className={cn(
        "inline-flex max-w-full shrink-0 truncate rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-4",
        toneFor(typeKey).tag,
        className,
      )}
    >
      {label}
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
