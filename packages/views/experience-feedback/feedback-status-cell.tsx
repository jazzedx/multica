"use client";

import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { cn } from "@multica/ui/lib/utils";
import {
  experienceFeedbackStatusDotVariant,
  experienceFeedbackStatusLabel,
} from "./feedback-labels";

function StatusDot({ variant }: { variant: ReturnType<typeof experienceFeedbackStatusDotVariant> }) {
  return (
    <span
      className={cn(
        "inline-block size-[7px] shrink-0 rounded-full align-middle",
        variant === "ring" && "border-[1.5px] border-muted-foreground/50 bg-transparent",
        variant === "brand" && "bg-brand",
        variant === "solid" && "bg-muted-foreground/70",
        variant === "pulse" &&
          "bg-brand motion-safe:animate-[feedback-status-pulse_1.4s_ease-in-out_infinite] motion-reduce:opacity-100",
      )}
      aria-hidden
    />
  );
}

export function FeedbackStatusCell({
  status,
  typeKey,
  showVerifyHint,
}: {
  status: string;
  typeKey: string;
  showVerifyHint?: boolean;
}) {
  const label = experienceFeedbackStatusLabel(status, typeKey);
  const dot = experienceFeedbackStatusDotVariant(status, typeKey);

  return (
    <span className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap">
      <span className="inline-flex items-center gap-1.5 min-w-0">
        <StatusDot variant={dot} />
        <span className="truncate text-body">{label}</span>
      </span>
      {showVerifyHint ? (
        <span className="shrink-0 rounded-md bg-warning/15 px-1 py-0.5 text-[10px] font-semibold text-warning">
          需你验证
        </span>
      ) : null}
    </span>
  );
}

export function feedbackRowNeedsVerifyHint(row: ExperienceFeedbackListItem): boolean {
  return row.status === "awaiting_verification" && row.permissions.can_verify;
}