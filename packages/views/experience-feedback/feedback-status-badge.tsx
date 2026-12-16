"use client";

import { cn } from "@multica/ui/lib/utils";
import { experienceFeedbackStatusLabel } from "./feedback-labels";

const STATUS_TONE: Record<string, string> = {
  pending: "bg-warning/15 text-warning",
  accepted: "bg-brand/10 text-brand",
  declined: "bg-muted text-muted-foreground",
  in_progress: "bg-info/15 text-info",
  awaiting_verification: "bg-warning/15 text-warning",
  closed: "bg-success/15 text-success",
};

export function FeedbackStatusBadge({
  status,
  typeKey,
}: {
  status: string;
  typeKey?: string;
}) {
  const label = experienceFeedbackStatusLabel(status, typeKey);
  return (
    <span
      className={cn(
        "inline-flex max-w-full truncate rounded-md px-1.5 py-0.5 text-caption font-medium",
        STATUS_TONE[status] ?? "bg-muted text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}