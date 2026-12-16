"use client";

import { cn } from "@multica/ui/lib/utils";
import { experienceFeedbackTypeLabel } from "./feedback-labels";

const TYPE_TONE: Record<string, string> = {
  problem:
    "border-destructive/25 bg-destructive/10 text-destructive dark:bg-destructive/15 dark:text-destructive",
  optimization: "border-info/25 bg-info/10 text-info dark:bg-info/15",
  requirement: "border-brand/25 bg-brand/10 text-brand dark:bg-brand/15",
};

export function FeedbackTypeTag({ typeKey }: { typeKey: string }) {
  const label = experienceFeedbackTypeLabel(typeKey);
  return (
    <span
      className={cn(
        "inline-flex max-w-full truncate rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-4",
        TYPE_TONE[typeKey] ?? "border-border bg-muted text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}