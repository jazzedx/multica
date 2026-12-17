"use client";

import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { cn } from "@multica/ui/lib/utils";

export type FeedbackBucket = "all" | "accepted" | "closed";
type FeedbackKpi = FeedbackBucket | "pending_admin" | "needs_verify";

export function FeedbackKpiStrip({
  counts,
  selected,
  onSelect,
}: {
  counts: Record<FeedbackBucket | "needs_verify", number> & { pending_admin?: number };
  selected: FeedbackKpi | null;
  onSelect: (key: FeedbackKpi) => void;
}) {
  const cells: { key: FeedbackKpi; label: string }[] = [
    { key: "all", label: "全部" },
    { key: "accepted", label: "已接纳" },
    { key: "closed", label: "已闭环" },
  ];
  if (counts.pending_admin !== undefined) {
    cells.push({ key: "pending_admin", label: "待受理" });
  }
  cells.push({ key: "needs_verify", label: "待我验证" });

  return (
    <div
      className={cn(
        "grid gap-2",
        counts.pending_admin === undefined ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3 sm:grid-cols-5",
      )}
      role="group"
      aria-label="反馈 KPI"
    >
      {cells.map(({ key, label }) => {
        const active = selected === key;
        const value = counts[key] ?? 0;
        return (
          <button
            key={key}
            type="button"
            aria-label={`${label} ${value}`}
            aria-pressed={active}
            onClick={() => onSelect(key)}
            className={cn(
              "flex min-w-0 flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring",
              active ? "border-brand/60 bg-brand/5" : "bg-card",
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