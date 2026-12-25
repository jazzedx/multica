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
import { Maximize2, Minimize2 } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../i18n";
import { cn } from "@multica/ui/lib/utils";

type PlotId = "overview" | "agents" | "squads" | "tasks" | "usage" | "workload" | "trend" | "missions" | "company";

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
  size = "sm",
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
  size?: "xs" | "sm" | "default" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size={size}
      className={cn(
        "text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground aria-disabled:opacity-50",
        className,
      )}
      aria-label={title}
      title={title}
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </Button>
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
      data-still={reduce || undefined}
      data-fill={fill || undefined}
      className={cn("viz-frame", className)}
      aria-label={title}
    >
      <header className="viz-toolbar">
        <div className="viz-heading">
          <span className="viz-symbol">{icon}</span>
          <h2 className="truncate text-title-sm font-medium">{title}</h2>
          {caption}
        </div>
        {tools && <div className="viz-actions">{tools}</div>}
        <div className="viz-display">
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
