"use client";

import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import {
  experienceFeedbackTypeDocumentLabel,
  experienceFeedbackTypeLabel,
  experienceFeedbackTypeTone,
} from "./feedback-labels";
import { FeedbackTypeDot } from "./feedback-type-tag";

const TYPE_KEYS = ["problem", "optimization", "requirement"] as const;

/**
 * Type as a segmented control rather than a dropdown: three choices with a
 * one-line hint each is the whole decision, and showing them inline saves the
 * reader from opening a menu to learn what the words mean.
 */
export function FeedbackTypePicker({
  id,
  value,
  onValueChange,
  className,
}: {
  id?: string;
  value: string;
  onValueChange: (typeKey: string) => void;
  className?: string;
}) {
  const { t } = useT("issues");
  return (
    <div
      id={id}
      role="radiogroup"
      aria-label={t(($) => $.feedback_board.type)}
      className={cn("grid gap-1.5 sm:grid-cols-3", className)}
    >
      {TYPE_KEYS.map((typeKey) => {
        const selected = value === typeKey;
        return (
          <button
            key={typeKey}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onValueChange(typeKey)}
            className={cn(
              "flex min-w-0 flex-col gap-1 rounded-lg border border-border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              selected
                ? cn("bg-surface-raised ring-2 ring-inset", toneRingClass(typeKey))
                : "bg-card hover:bg-surface-hover",
            )}
          >
            <span className="flex items-center gap-1.5 text-body-sm font-semibold">
              <FeedbackTypeDot typeKey={typeKey} />
              {experienceFeedbackTypeLabel(t, typeKey)}
            </span>
            <span className="line-clamp-2 text-micro leading-4 text-muted-foreground">
              {t(($) => $.feedback_ui.type_hint[typeKey])}
            </span>
            <span className="sr-only">{experienceFeedbackTypeDocumentLabel(t, typeKey)}</span>
          </button>
        );
      })}
    </div>
  );
}

function toneRingClass(typeKey: string): string {
  switch (experienceFeedbackTypeTone(typeKey)) {
    case "problem":
      return "ring-destructive/50";
    case "optimization":
      return "ring-info/50";
    case "requirement":
      return "ring-warning/50";
    default:
      return "ring-border";
  }
}
