"use client";

import { Archive, Check, Code2, Rocket, type IconComponent } from "@multica/ui/icons";
import type { DeliveryPhase, PhaseIcon } from "./model";

const PHASE_ICONS: Record<PhaseIcon, IconComponent> = {
  check: Check,
  code: Code2,
  launch: Rocket,
  report: Archive,
};

/** Four-phase status track shared by both console tabs. */
export function PhaseTrack({ phases }: { phases: readonly DeliveryPhase[] }) {
  return (
    <section
      aria-label="端到端交付流程"
      className="grid grid-cols-4 rounded-[14px] border border-[#1b2a3a] bg-[#080e16] px-3 py-2.5"
    >
      {phases.map((phase, index) => {
        const Icon = PHASE_ICONS[phase.icon];
        return (
          <div
            key={phase.id}
            className="relative flex min-w-0 items-center gap-2.5 px-2.5"
            data-phase={phase.id}
            data-active={phase.active}
          >
            {phase.active ? (
              <span className="absolute inset-x-1.5 -bottom-[11px] h-0.5 rounded-full" style={{ background: phase.color }} />
            ) : null}
            <div
              className="grid size-[34px] shrink-0 place-items-center rounded-[10px] border"
              style={{ borderColor: `${phase.color}45`, background: `${phase.color}0d`, color: phase.color }}
            >
              <Icon size={15} strokeWidth={1.8} />
            </div>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold" style={{ color: phase.color }}>
                {phase.label}
              </div>
              <div className="mt-0.5 truncate text-[10px] text-[#60768a]">{phase.detail}</div>
            </div>
            <span className="ml-auto font-mono text-[12px]" style={{ color: phase.color }}>
              {phase.count}
            </span>
            {index < phases.length - 1 ? (
              <span className="absolute -right-1 top-1/2 h-px w-2 -translate-y-1/2 bg-[#334e63]" />
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
