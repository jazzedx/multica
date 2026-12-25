"use client";

import { useEffect, useState } from "react";
import { useReducedMotion } from "@multica/core/appearance";
import { cn } from "@multica/ui/lib/utils";
import type { OpsResourceLevel } from "./ops-board-model";

const R = 16;
const C = 2 * Math.PI * R;

export function OpsRingGauge({
  label,
  value,
  level,
  className,
  live = false,
  pulseKey,
}: {
  label: string;
  value: number | null;
  level: OpsResourceLevel;
  className?: string;
  /** Connected sampler; enables idle track pulse. */
  live?: boolean;
  /** Changes when sample refreshes — brief value highlight. */
  pulseKey?: string | number;
}) {
  const reduceMotion = useReducedMotion();
  const [flash, setFlash] = useState(false);
  const pct = value == null ? 0 : Math.min(100, Math.max(0, value));
  const offset = C - (pct / 100) * C;
  const text = value == null ? "—" : `${Math.round(value)}`;

  useEffect(() => {
    if (reduceMotion || pulseKey == null) return;
    setFlash(true);
    const id = window.setTimeout(() => setFlash(false), 700);
    return () => window.clearTimeout(id);
  }, [pulseKey, reduceMotion]);

  const strokeClass =
    level === "bad" ? "stroke-destructive" : level === "warn" ? "stroke-warning" : "stroke-brand";

  return (
    <div className={cn("flex flex-col items-center gap-1", className)}>
      <div className="relative size-12">
        {live && !reduceMotion ? (
          <span
            className="pointer-events-none absolute inset-0 rounded-full border border-success/25 motion-reduce:animate-none animate-ping"
            style={{ animationDuration: "2.8s" }}
            aria-hidden="true"
          />
        ) : null}
        <svg viewBox="0 0 40 40" className="relative size-full -rotate-90" aria-hidden="true">
          <circle
            cx="20"
            cy="20"
            r={R}
            fill="none"
            className={cn(
              "stroke-border",
              live && !reduceMotion && "animate-pulse opacity-70 motion-reduce:animate-none motion-reduce:opacity-100",
            )}
            strokeWidth="3.5"
          />
          {value != null ? (
            <circle
              cx="20"
              cy="20"
              r={R}
              fill="none"
              strokeWidth="3.5"
              strokeLinecap="round"
              className={cn(
                strokeClass,
                "transition-[stroke-dashoffset,stroke] duration-200 ease-ui-out motion-reduce:transition-none",
                flash && "opacity-90",
              )}
              strokeDasharray={C}
              strokeDashoffset={offset}
            />
          ) : null}
        </svg>
        <span
          className={cn(
            "absolute inset-0 flex items-center justify-center text-caption font-medium tabular-nums transition-colors duration-150 ease-ui-out motion-reduce:transition-none",
            level === "warn" && "text-warning",
            level === "bad" && "text-destructive",
            flash && !reduceMotion && "text-foreground",
          )}
        >
          {text}
        </span>
      </div>
      <span className="max-w-18 truncate text-center text-caption text-muted-foreground">{label}</span>
    </div>
  );
}