import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";

export const TASK_RELAY_PHASE_IDS = ["req", "design", "dev", "test", "audit", "merge", "sync"] as const;

export function TaskRelayProgress({
  columnId,
  className,
}: {
  columnId: string;
  className?: string;
}) {
  const { t } = useBoardsT();
  const index = TASK_RELAY_PHASE_IDS.indexOf(columnId as (typeof TASK_RELAY_PHASE_IDS)[number]);
  if (index < 0) return null;
  const active = index;
  const label = t(($) => $.task.relay_progress_aria);
  return (
    <span
      className={cn("inline-flex h-[5px] w-[86px] shrink-0 gap-0.5", className)}
      role="img"
      aria-label={label}
      title={label}
    >
      {TASK_RELAY_PHASE_IDS.map((id, index) => (
        <span
          key={id}
          className={cn(
            "min-w-0 flex-1 rounded-[3px] bg-input",
            index < active && "bg-muted-foreground/45",
            index === active && "bg-brand",
            id === "audit" && index > active && "bg-transparent ring-1 ring-inset ring-border/70",
          )}
        />
      ))}
    </span>
  );
}