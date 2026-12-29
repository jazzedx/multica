"use client";

import type { ReactNode } from "react";
import { Activity, CirclePause } from "@multica/ui/icons";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@multica/ui/components/ui/hover-card";
import { cn } from "@multica/ui/lib/utils";
import type { WelinkNotifyEvent } from "@multica/core/welink-notify";

export function EventIcon({
  event,
  className,
}: {
  event: WelinkNotifyEvent | string;
  className?: string;
}) {
  const Icon = event === "blocked_task" ? CirclePause : Activity;
  return <Icon aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}

/** A read-only recipient chip (rounded-full, semantic info outline). */
export function RecipientChip({
  children,
  className,
  title,
}: {
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex max-w-40 shrink-0 items-center truncate rounded-full border border-info/40 px-2 py-0.5 text-caption leading-4 text-info",
        className,
      )}
    >
      <span className="truncate">{children}</span>
    </span>
  );
}

/**
 * The shared "first two + N" recipient column: never wraps and never grows the
 * row. When there are more than two names the overflow count opens a hover
 * card listing the rest.
 */
export function RecipientChips({
  names,
  empty,
  max = 2,
  testId,
}: {
  names: string[];
  empty?: ReactNode;
  max?: number;
  testId?: string;
}) {
  if (names.length === 0) {
    return (
      <span className="text-label text-muted-foreground" data-testid={testId}>
        {empty}
      </span>
    );
  }
  const shown = names.slice(0, max);
  const rest = names.slice(max);
  return (
    <span
      className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap"
      data-testid={testId}
    >
      {shown.map((name) => (
        <RecipientChip key={name}>{name}</RecipientChip>
      ))}
      {rest.length > 0 ? (
        <HoverCard>
          <HoverCardTrigger
            render={
              <span
                tabIndex={0}
                className="shrink-0 cursor-default rounded-full px-1 text-caption text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                data-testid={testId ? `${testId}-more` : undefined}
              >
                +{rest.length}
              </span>
            }
          />
          <HoverCardContent align="start" className="w-auto max-w-64 p-2">
            <div className="flex flex-wrap gap-1">
              {rest.map((name) => (
                <RecipientChip key={name}>{name}</RecipientChip>
              ))}
            </div>
          </HoverCardContent>
        </HoverCard>
      ) : null}
    </span>
  );
}

export function StatusDot({ tone }: { tone: "success" | "warning" | "destructive" | "muted" }) {
  const color =
    tone === "success"
      ? "bg-success"
      : tone === "warning"
        ? "bg-warning"
        : tone === "destructive"
          ? "bg-destructive"
          : "bg-muted-foreground/60";
  return <span aria-hidden="true" className={cn("inline-block size-1.5 shrink-0 rounded-full", color)} />;
}
