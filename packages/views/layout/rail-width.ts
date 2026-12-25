"use client";

import { useCallback, useEffect, useState } from "react";

/** The rail's narrowest width: the 56px it has always been. */
export const RAIL_WIDTH_MIN = 56;
/** Widths move on the 4px grid so the rail edge lines up with the card. */
export const RAIL_WIDTH_STEP = 4;
/** Device-level preference, like `sidebar_width`; not synced across devices. */
export const RAIL_WIDTH_STORAGE_KEY = "app_rail_width";
/** The three named widths the rail menu offers, same grid as dragging. */
export const RAIL_WIDTH_PRESETS = [56, 72, 96] as const;

export interface RailBounds {
  min: number;
  default: number;
  max: number;
}

/**
 * The widths a viewport allows. Below `md` the rail only lives in the compact
 * nav sheet, so the bounds are the minimum everywhere the rail is hidden. From
 * `xl` up the rail starts wide enough for "FDE 工作台" (72px) and can grow to
 * 96px; a laptop keeps the compact 56px default and may grow to 72px.
 */
export function railBounds(viewport: number): RailBounds {
  if (viewport >= 1280) return { min: RAIL_WIDTH_MIN, default: 72, max: 96 };
  if (viewport >= 1024) return { min: RAIL_WIDTH_MIN, default: RAIL_WIDTH_MIN, max: 72 };
  return { min: RAIL_WIDTH_MIN, default: RAIL_WIDTH_MIN, max: RAIL_WIDTH_MIN };
}

function snapToStep(width: number): number {
  return Math.round(width / RAIL_WIDTH_STEP) * RAIL_WIDTH_STEP;
}

export function clampRailWidth(width: number, viewport: number): number {
  const bounds = railBounds(viewport);
  const safe = Number.isFinite(width) ? width : bounds.min;
  return Math.max(bounds.min, Math.min(bounds.max, snapToStep(safe)));
}

function readViewport(): number {
  return typeof window === "undefined" ? 1280 : window.innerWidth;
}

function readStored(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(RAIL_WIDTH_STORAGE_KEY);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The rail width preference. The stored width is kept as the person chose it:
 * a narrower viewport only clamps what is shown, so returning to a wide window
 * restores the wider rail. `commit` writes the preference; `reset` drops it and
 * falls back to the viewport's default.
 */
export function useRailWidth(enabled = true) {
  // Start from the wide default on both server and client so the first client
  // render matches the server markup; the effect below reads the real viewport.
  const [viewport, setViewport] = useState(1280);
  const [stored, setStored] = useState<number | null>(null);

  useEffect(() => {
    setViewport(readViewport());
    setStored(readStored());
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onResize = () => setViewport(readViewport());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [enabled]);

  const bounds = railBounds(viewport);
  const width = !enabled
    ? RAIL_WIDTH_MIN
    : stored === null
      ? bounds.default
      : clampRailWidth(stored, viewport);
  const resolvedMax = enabled ? bounds.max : RAIL_WIDTH_MIN;

  const commit = useCallback(
    (next: number) => {
      if (!enabled) return;
      const clamped = clampRailWidth(next, viewport);
      setStored(clamped);
      try {
        window.localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, String(clamped));
      } catch {
        // Storage can be unavailable (private mode); the width still applies.
      }
    },
    [enabled, viewport],
  );

  const reset = useCallback(() => {
    if (!enabled) return;
    setStored(null);
    try {
      window.localStorage.removeItem(RAIL_WIDTH_STORAGE_KEY);
    } catch {
      // Storage can be unavailable (private mode); the default still applies.
    }
  }, [enabled]);

  return { width, resolvedMax, commit, reset };
}
