"use client";

import {
  Archive,
  ArrowRight,
  Check,
  Code2,
  FileSearch,
  Rocket,
  type IconComponent,
} from "@multica/ui/icons";
import { DELIVERY_COPY } from "./copy";
import { DELIVERY_PHASES, type PhaseId } from "./model";

const PHASE_ICONS: Record<PhaseId, IconComponent> = {
  requirements: FileSearch,
  development: Code2,
  release: Rocket,
  retrospective: Archive,
};

const PHASE_COLORS: Record<PhaseId, string> = {
  requirements: "#52e0ad",
  development: "#47d7ff",
  release: "#f7bf65",
  retrospective: "#a78bfa",
};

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
      className="relative overflow-hidden rounded-[16px] border border-[#1b2a3a] bg-[#0a1019]"
    >
      <div className="grid grid-cols-4">
        {DELIVERY_PHASES.map((phase, index) => {
          const Icon = PHASE_ICONS[phase.id];
          const color = PHASE_COLORS[phase.id];
          const selected = phase.id === active;
          return (
            <button
              key={phase.id}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(phase.id)}
              className="group relative min-w-0 border-r border-[#1b2a3a] px-4 py-4 text-left outline-none transition-colors duration-150 last:border-r-0 hover:bg-[#101b28] focus-visible:z-10 focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#47d7ff] motion-reduce:transition-none"
              style={selected ? { background: `linear-gradient(110deg, ${color}12, transparent 72%)` } : undefined}
            >
              <div className="flex items-center gap-3">
                <div
                  className="relative grid size-10 shrink-0 place-items-center rounded-[12px] border"
                  style={{ borderColor: `${color}45`, background: `${color}0d`, color }}
                >
                  <Icon size={19} strokeWidth={1.7} />
                  {phase.status === "completed" ? (
                    <span className="absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-[#52e0ad] text-[#07120e]">
                      <Check size={10} strokeWidth={3} />
                    </span>
                  ) : null}
                  {phase.status === "running" ? (
                    <span className="absolute -right-1 -top-1 size-2.5 rounded-full bg-[#47d7ff] shadow-[0_0_12px_#47d7ff] motion-safe:animate-pulse motion-reduce:animate-none" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[15px] font-semibold text-[#e8f0f8]">{phase.title}</span>
                    <span className="font-mono text-[13px] tabular-nums" style={{ color }}>
                      {phase.metric}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-[12px] text-[#718399]">{phase.detail}</p>
                </div>
              </div>
              <div className="mt-3 h-0.5 overflow-hidden rounded-full bg-[#182534]">
                <div
                  className="h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
                  style={{
                    width: phase.status === "completed" ? "100%" : phase.id === "development" ? "68%" : "0%",
                    background: color,
                    boxShadow: `0 0 10px ${color}80`,
                  }}
                />
              </div>
              {index < DELIVERY_PHASES.length - 1 ? (
                <span className="absolute -right-2.5 top-8 z-10 grid size-5 place-items-center rounded-full border border-[#26384b] bg-[#0a1019] text-[#496076]">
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
