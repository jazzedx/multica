"use client";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useReducedMotion } from "@multica/core/appearance";
import { useTheme } from "@multica/ui/components/common/theme-provider";
import { Maximize2, Minimize2, Moon, Sun } from "@multica/ui/icons";
import { useT } from "../i18n";
import { cn } from "@multica/ui/lib/utils";

type PlotId = "overview" | "agents" | "squads" | "tasks" | "usage" | "workload" | "trend" | "missions";
type Palette = "day" | "night";

const ExitPlot = createContext<(() => Promise<void>) | null>(null);

export function PlotJump({
  title,
  children,
  onJump,
}: {
  title: string;
  children: ReactNode;
  onJump: () => void;
}) {
  const exit = useContext(ExitPlot);
  return (
    <PlotButton
      title={title}
      onClick={async () => {
        if (exit) await exit();
        requestAnimationFrame(onJump);
      }}
    >
      {children}
    </PlotButton>
  );
}

export function PlotButton({
  title,
  active,
  onClick,
  children,
  disabled,
  className,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cn("viz-button", className)}
      aria-label={title}
      title={title}
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function PlotFrame({
  id,
  title,
  icon,
  tools,
  caption,
  children,
  className,
  fill,
}: {
  id: PlotId;
  title: string;
  icon: ReactNode;
  tools?: ReactNode;
  caption?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Let the frame take the height its parent column gives it (opt-in). */
  fill?: boolean;
}) {
  const { t } = useT("overview");
  const ref = useRef<HTMLElement>(null);
  // The canvas follows the app theme. The sun/moon button overrides one panel
  // until the app theme changes, so switching the theme always re-syncs.
  const { resolvedTheme } = useTheme();
  const appPalette: Palette = resolvedTheme === "dark" ? "night" : "day";
  const [override, setOverride] = useState<Palette | null>(null);
  const [syncedTheme, setSyncedTheme] = useState(resolvedTheme);
  if (syncedTheme !== resolvedTheme) {
    // Reset during render so the stale override never paints a frame.
    setSyncedTheme(resolvedTheme);
    setOverride(null);
  }
  const palette = override ?? appPalette;
  const native = palette === appPalette;
  const [expanded, setExpanded] = useState(false);
  const [inPage, setInPage] = useState(false);
  const reduce = useReducedMotion();
  useEffect(() => {
    const update = () => setExpanded(document.fullscreenElement === ref.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  // Embedded browsers can expose requestFullscreen but reject the request.
  // Keep this exact DOM tree in the top layer so selections and focus survive.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !inPage) return;
    const active = document.activeElement;
    if (el.showPopover && !el.matches(":popover-open")) el.showPopover();
    if (active instanceof HTMLElement && el.contains(active)) active.focus({ preventScroll: true });
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        setInPage(false);
      }
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [inPage]);
  const full = expanded || inPage;
  const toggle = async () => {
    if (inPage) {
      setInPage(false);
      return;
    }
    if (expanded) {
      await document.exitFullscreen().catch(() => setExpanded(document.fullscreenElement === ref.current));
      return;
    }
    const el = ref.current;
    if (el && document.fullscreenEnabled && el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // Fall through to an in-page presentation.
      }
    }
    setInPage(true);
  };
  return (
    <section
      ref={ref}
      data-viz={id}
      popover={inPage ? "manual" : undefined}
      data-expanded={full || undefined}
      data-palette={palette}
      data-native={native || undefined}
      data-still={reduce || undefined}
      data-fill={fill || undefined}
      className={cn("viz-frame", className)}
      aria-label={title}
    >
      <header className="viz-toolbar">
        <div className="viz-heading">
          <span className="viz-symbol">{icon}</span>
          <h2 className="truncate text-title-sm font-semibold">{title}</h2>
          {caption}
        </div>
        {tools && <div className="viz-actions">{tools}</div>}
        <div className="viz-display">
          <PlotButton
            title={palette === "day" ? t(($) => $.viz_night) : t(($) => $.viz_day)}
            onClick={() => setOverride(palette === "day" ? "night" : "day")}
          >
            {palette === "day" ? <Moon /> : <Sun />}
          </PlotButton>
          <PlotButton
            title={full ? t(($) => $.viz_collapse) : t(($) => $.viz_expand)}
            onClick={() => void toggle()}
          >
            {full ? <Minimize2 /> : <Maximize2 />}
          </PlotButton>
        </div>
      </header>
      <ExitPlot.Provider value={full ? toggle : null}>{children}</ExitPlot.Provider>
    </section>
  );
}

// Keep text and hit areas in CSS pixels at every sidebar width and zoom level.
export function usePlotSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth,
        height = el.clientHeight;
      if (width && height)
        setBox((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, ...box };
}
