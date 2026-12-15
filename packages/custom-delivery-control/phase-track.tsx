"use client";

import { ArrowRight, Check } from "@multica/ui/icons";
import { DELIVERY_COPY } from "./copy";
import { DELIVERY_PHASES, type PhaseId } from "./model";
import { DELIVERY_COLORS, PHASE_PRESENTATION } from "./presentation";

export function PhaseTrack({
  active,
  onSelect,
}: {
  active: PhaseId;
  onSelect: (phase: PhaseId) => void;
}) {
  return (
    <section
      aria-label={DELIVERY_COPY.phaseRail}
      className="relative overflow-hidden rounded-[16px] border border-(--delivery-border) bg-(--delivery-surface)"
    >
      <div className="grid grid-cols-4">
        {DELIVERY_PHASES.map((phase, index) => {
          const { icon: Icon, color } = PHASE_PRESENTATION[phase.id];
          const selected = phase.id === active;
          return (
            <button
              key={phase.id}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(phase.id)}
              className="group relative min-w-0 border-r border-(--delivery-border) px-4 py-4 text-left outline-none transition-colors duration-150 last:border-r-0 hover:bg-(--delivery-raised) focus-visible:z-10 focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--delivery-active) motion-reduce:transition-none"
              style={selected ? { background: `linear-gradient(110deg, ${color}12, transparent 72%)` } : undefined}
            >
              <div className="flex items-center gap-3">
                <div
                  className="relative grid size-10 shrink-0 place-items-center rounded-[12px] border"
                  style={{ borderColor: `${color}45`, background: `${color}0d`, color }}
                >
                  <Icon size={19} strokeWidth={1.7} />
                  {phase.status === "completed" ? (
                    <span className="absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-(--delivery-success) text-(--delivery-success-ink)">
                      <Check size={10} strokeWidth={3} />
                    </span>
                  ) : null}
                  {phase.status === "running" ? (
                    <span className="absolute -right-1 -top-1 size-2.5 rounded-full bg-(--delivery-active) shadow-[0_0_12px_var(--delivery-active-glow)] motion-safe:animate-pulse motion-reduce:animate-none" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-body-lg font-semibold text-(--delivery-text)">{phase.title}</span>
                    <span className="font-mono text-label tabular-nums" style={{ color }}>
                      {phase.metric ?? `${phase.progress}%`}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-caption text-(--delivery-muted)">{phase.detail}</p>
                </div>
              </div>
              <div className="mt-3 h-0.5 overflow-hidden rounded-full bg-(--delivery-track)">
                <div
                  className="h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
                  style={{
                    width: `${phase.progress}%`,
                    background: color,
                    boxShadow: `0 0 10px ${color}80`,
                  }}
                />
              </div>
              {index < DELIVERY_PHASES.length - 1 ? (
                <span
                  className="absolute -right-2.5 top-8 z-10 grid size-5 place-items-center rounded-full border border-(--delivery-border-strong) bg-(--delivery-surface)"
                  style={{ color: DELIVERY_COLORS.subtle }}
                >
                  <ArrowRight size={11} />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}
