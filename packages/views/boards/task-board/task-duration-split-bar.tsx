import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { formatWaitSpan } from "./task-board-format";
import type { DurationSegments } from "./task-stats-data";

// --success and --warning share one lightness in light mode, so the human
// segment uses the categorical orange to stay distinct without hue vision.
const PARTS = [
  { key: "agentMs" as const, className: "bg-success" },
  { key: "humanMs" as const, className: "bg-chart-cat-2" },
  { key: "runtimeMs" as const, className: "bg-chart-4" },
  { key: "queueMs" as const, className: "bg-muted-foreground/35" },
] satisfies ReadonlyArray<{ key: keyof DurationSegments; className: string }>;

export function TaskDurationSplitBar({
  segments,
  className,
}: {
  segments: DurationSegments;
  className?: string;
}) {
  const { t } = useBoardsT();
  const total =
    segments.agentMs + segments.humanMs + segments.runtimeMs + segments.queueMs;
  if (total <= 0) {
    return <span className="text-caption text-muted-foreground">—</span>;
  }
  const aria = t(($) => $.task.stats.split_aria, {
    agent: formatWaitSpan(segments.agentMs),
    human: formatWaitSpan(segments.humanMs),
    runtime: formatWaitSpan(segments.runtimeMs),
    queue: formatWaitSpan(segments.queueMs),
  });
  return (
    <span
      className={cn(
        "flex h-2 w-[min(100%,16.25rem)] overflow-hidden rounded-xs bg-muted",
        className,
      )}
      role="img"
      aria-label={aria}
      title={aria}
    >
      {PARTS.map(({ key, className: partClass }) => {
        const ms = segments[key];
        if (ms <= 0) return null;
        return (
          <span
            key={key}
            className={cn("min-w-px", partClass)}
            style={{ width: `${(ms / total) * 100}%` }}
          />
        );
      })}
    </span>
  );
}

export function TaskDurationSplitLegend({ className }: { className?: string }) {
  const { t } = useBoardsT();
  const items = [
    { className: "bg-success", label: t(($) => $.task.stats.legend_agent) },
    { className: "bg-chart-cat-2", label: t(($) => $.task.stats.legend_human) },
    { className: "bg-chart-4", label: t(($) => $.task.stats.legend_runtime) },
    { className: "bg-muted-foreground/35", label: t(($) => $.task.stats.legend_queue) },
  ];
  return (
    <ul
      className={cn(
        "m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1 p-0 text-caption text-muted-foreground",
        className,
      )}
    >
      {items.map((item) => (
        <li key={item.label} className="inline-flex items-center gap-1.5">
          <span className={cn("inline-block size-2.5 shrink-0 rounded-xs", item.className)} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}