"use client";

import type { ReactNode } from "react";
import { Card, CardContent, CardHeader } from "@multica/ui/components/ui/card";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { Bot, CircleCheck, Clock, ListTodo, UserRound } from "@multica/ui/icons";
import { COCKPIT_COPY } from "./copy";
import { splitDuration, type PipelineMetrics } from "./metrics-model";

function MetricCard({
  icon,
  label,
  hint,
  children,
}: {
  icon: ReactNode;
  label: string;
  /** Omitted when the label says everything there is to say. */
  hint?: string;
  children: ReactNode;
}) {
  return (
    <Card size="sm" className="gap-2 shadow-none">
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <span className="truncate text-label text-muted-foreground">{label}</span>
        {icon}
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        <span className="text-display-sm leading-tight font-semibold tabular-nums">{children}</span>
        {hint && <span className="text-caption text-muted-foreground">{hint}</span>}
      </CardContent>
    </Card>
  );
}

/**
 * The cycle of a delivered task, largest unit first. The platform records no
 * "entered the terminal column" time, so this reads `updatedAt − createdAt`
 * and the card says so.
 */
function cycleText(ms: number | null): string {
  if (ms === null) return COCKPIT_COPY.noValue;
  const { days, hours, minutes } = splitDuration(ms);
  const unit = COCKPIT_COPY.metrics.unit;
  if (days > 0) {
    return hours > 0 ? `${days} ${unit.day} ${hours} ${unit.hour}` : `${days} ${unit.day}`;
  }
  if (hours > 0) {
    return minutes > 0
      ? `${hours} ${unit.hour} ${minutes} ${unit.minute}`
      : `${hours} ${unit.hour}`;
  }
  if (minutes > 0) return `${minutes} ${unit.minute}`;
  return COCKPIT_COPY.metrics.underMinute;
}

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

export function MetricsBar({ metrics }: { metrics: PipelineMetrics }) {
  const copy = COCKPIT_COPY.metrics;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <MetricCard
        icon={<ListTodo className={ICON_CLASS} aria-hidden="true" />}
        label={copy.active}
        hint={copy.activeHint}
      >
        <NumberFlow value={metrics.active} />
      </MetricCard>
      <MetricCard
        icon={<Bot className={ICON_CLASS} aria-hidden="true" />}
        label={copy.aiRunning}
      >
        <NumberFlow value={metrics.aiRunning} />
      </MetricCard>
      <MetricCard
        icon={<UserRound className={ICON_CLASS} aria-hidden="true" />}
        label={copy.waiting}
        hint={copy.waitingHint}
      >
        <NumberFlow value={metrics.waitingHuman} />
      </MetricCard>
      <MetricCard
        icon={<CircleCheck className={ICON_CLASS} aria-hidden="true" />}
        label={copy.deliveredToday}
        hint={copy.deliveredTodayHint}
      >
        <NumberFlow value={metrics.deliveredToday} />
      </MetricCard>
      <MetricCard
        icon={<Clock className={ICON_CLASS} aria-hidden="true" />}
        label={copy.medianCycle}
        hint={copy.medianCycleHint}
      >
        {cycleText(metrics.medianCycleMs)}
      </MetricCard>
    </div>
  );
}
