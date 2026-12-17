"use client";

import { cn } from "@multica/ui/lib/utils";
import {
  experienceFeedbackTypeDocumentLabel,
  experienceFeedbackTypeLabel,
  experienceFeedbackTypeTone,
} from "./feedback-labels";
import { FeedbackTypeDot } from "./feedback-type-tag";

const TYPE_HINTS: Record<string, string> = {
  problem: "功能报错、界面异常等需要修复的问题",
  optimization: "已有功能用起来不顺手，希望更好用",
  requirement: "还没有的能力，希望新增",
};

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
  return (
    <div
      id={id}
      role="radiogroup"
      aria-label="反馈类型"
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
              {experienceFeedbackTypeLabel(typeKey)}
            </span>
            <span className="line-clamp-1 text-[11px] leading-4 text-muted-foreground">
              {TYPE_HINTS[experienceFeedbackTypeTone(typeKey)] ?? ""}
            </span>
            <span className="sr-only">{experienceFeedbackTypeDocumentLabel(typeKey)}</span>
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
      return "ring-violet-500/50";
    default:
      return "ring-border";
  }
}
