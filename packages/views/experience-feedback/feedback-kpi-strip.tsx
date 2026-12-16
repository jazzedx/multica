"use client";

import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { cn } from "@multica/ui/lib/utils";

export type FeedbackBucket = "all" | "accepted" | "closed";

export function FeedbackKpiStrip({
  counts,
  bucket,
  onBucketChange,
}: {
  counts: { all: number; accepted: number; closed: number };
  bucket: FeedbackBucket;
  onBucketChange: (b: FeedbackBucket) => void;
}) {
  const cells: { key: FeedbackBucket; label: string }[] = [
    { key: "all", label: "全部" },
    { key: "accepted", label: "已接纳" },
    { key: "closed", label: "已闭环" },
  ];
  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="反馈 KPI">
      {cells.map(({ key, label }) => {
        const selected = bucket === key;
        const value = key === "all" ? counts.all : key === "accepted" ? counts.accepted : counts.closed;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={selected}
            onClick={() => onBucketChange(key)}
            className={cn(
              "flex min-w-0 flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring",
              selected ? "border-brand/60 bg-brand/5" : "bg-card",
            )}
          >
            <span className="text-caption font-medium text-muted-foreground">{label}</span>
            <span className="text-title-sm font-semibold tabular-nums text-foreground">
              <NumberFlow value={value} />
            </span>
          </button>
        );
      })}
    </div>
  );
}