"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "@multica/ui/icons";
import { Slider } from "@multica/ui/components/ui/slider";
import { useT } from "@multica/views/i18n";
import { PlotButton } from "@multica/views/common/plot-frame";

export function usePlayback(count: number, delay = 1800) {
  const [step, setStep] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [speed, setSpeed] = useState(1);
  const index = step === null || count <= 0 ? null : Math.min(count - 1, step);
  const playing = running && index !== null && index < count - 1;
  useEffect(() => {
    if (!playing || index === null) return;
    const timer = setTimeout(() => {
      setStep(index + 1);
      if (index + 1 >= count - 1) setRunning(false);
    }, delay / speed);
    return () => clearTimeout(timer);
  }, [index, count, playing, delay, speed]);
  useEffect(() => {
    const pause = () => {
      if (document.hidden) setRunning(false);
    };
    document.addEventListener("visibilitychange", pause);
    return () => document.removeEventListener("visibilitychange", pause);
  }, []);
  return {
    index,
    count,
    playing,
    speed,
    cycleSpeed: () => setSpeed((s) => (s === 1 ? 2 : s === 2 ? 0.5 : 1)),
    toggle: () => {
      if (!playing && (index === null || index === count - 1)) setStep(0);
      setRunning(!playing && count > 1);
    },
    seek: (next: number | null) => {
      setRunning(false);
      setStep(next === null ? null : Math.max(0, Math.min(next, count - 1)));
    },
  };
}
export function Playback({
  state,
  label,
  stepTitle,
  onStart,
}: {
  state: ReturnType<typeof usePlayback>;
  label: string;
  stepTitle: (index: number) => string;
  onStart?: () => void;
}) {
  const { t } = useT("overview");
  const { count, index, playing, seek, speed, toggle } = state;
  if (count < 1) return null;
  const step = index === null ? 0 : index + 1;
  const change = (index: number) => {
    onStart?.();
    seek(index);
  };
  const title = index === null ? t(($) => $.viz_all) : stepTitle(index);
  return (
    <div className="viz-playback">
      <div className="viz-row gap-1">
        <PlotButton
          className="rounded-full bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
          title={playing ? t(($) => $.viz_pause) : t(($) => $.viz_play)}
          onClick={() => {
            if (!playing) onStart?.();
            toggle();
          }}
        >
          {playing ? <Pause /> : <Play />}
        </PlotButton>
        <PlotButton
          title={t(($) => $.viz_step_back)}
          disabled={index === 0}
          onClick={() => change((index ?? count) - 1)}
        >
          <ChevronLeft />
        </PlotButton>
        <PlotButton title={t(($) => $.viz_step_next)} disabled={step === count} onClick={() => change(step)}>
          <ChevronRight />
        </PlotButton>
      </div>
      <label className="viz-scrubber">
        <span className="viz-note">{label}</span>
        <Slider
          className="min-w-16 flex-1"
          min={0}
          max={count}
          step={1}
          value={step}
          aria-label={label}
          aria-valuetext={title}
          onValueChange={(n) => {
            const next = Array.isArray(n) ? n[0]! : n;
            if (next === 0) seek(null);
            else change(next - 1);
          }}
        />
      </label>
      <div className="viz-row gap-1">
        <span className="viz-step-label truncate" title={title}>
          {title}
        </span>
        <PlotButton title={t(($) => $.viz_speed)} onClick={state.cycleSpeed}>
          {speed}×
        </PlotButton>
        <PlotButton title={t(($) => $.viz_all_steps)} disabled={index === null} onClick={() => seek(null)}>
          <RotateCcw />
        </PlotButton>
      </div>
    </div>
  );
}
