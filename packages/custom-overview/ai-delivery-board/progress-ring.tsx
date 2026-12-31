"use client";

import { cn } from "@multica/ui/lib/utils";

/** Circular progress with a centered value; sized so the label never touches the stroke. */
export function ProgressRing({
  value,
  size = 64,
  className,
  label,
}: {
  value: number;
  size?: number;
  className?: string;
  label?: string;
}) {
  const clamped = Math.max(0, Math.min(100, value));
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const dash = (clamped / 100) * circumference;
  const text = Number.isInteger(clamped) ? `${clamped}%` : `${clamped.toFixed(1)}%`;
  return (
    <span
      className={cn("progress-ring", size <= 48 && "is-sm", className)}
      style={{ width: size, height: size }}
      role="img"
      aria-label={label ?? text}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="progress-ring-track" cx="50" cy="50" r={radius} />
        <circle
          className="progress-ring-fill"
          cx="50"
          cy="50"
          r={radius}
          strokeDasharray={`${clamped === 0 ? 0 : dash} ${circumference}`}
          style={{ strokeLinecap: clamped === 0 ? "butt" : "round" }}
          transform="rotate(-90 50 50)"
        />
      </svg>
      <span className="progress-ring-value" aria-hidden="true">
        {text}
      </span>
    </span>
  );
}
