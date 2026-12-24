"use client";

import { useCallback, useEffect, useRef } from "react";
import { useT } from "../i18n";
import { RAIL_WIDTH_MIN, RAIL_WIDTH_STEP } from "./rail-width";

const RESIZE_DRAG_THRESHOLD = 2;

function clampToRange(width: number, min: number, max: number): number {
  const snapped = Math.round(width / RAIL_WIDTH_STEP) * RAIL_WIDTH_STEP;
  return Math.max(min, Math.min(max, snapped));
}

/**
 * The rail's trailing edge: drag to resize, double-click to restore the
 * viewport default, or focus it and use the arrow keys. It only renders where
 * the viewport lets the rail grow, so a laptop window keeps the plain rail.
 */
export function RailResizeHandle({
  width,
  max,
  onChange,
  onCommit,
  onCancel,
  onReset,
}: {
  width: number;
  max: number;
  /** Preview width while dragging (already snapped to the step). */
  onChange: (width: number) => void;
  /** Final width on release or a keyboard step; persisted. */
  onCommit: (width: number) => void;
  /** A drag was interrupted (pointercancel or window blur); drop the preview. */
  onCancel: () => void;
  onReset: () => void;
}) {
  const { t } = useT("layout");
  const cancelRef = useRef<(() => void) | null>(null);
  const draggedRef = useRef(false);

  useEffect(() => () => cancelRef.current?.(), []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      e.preventDefault();
      cancelRef.current?.();
      draggedRef.current = false;
      const handle = e.currentTarget;
      const rail = handle.closest<HTMLElement>('[data-slot="app-rail"]');
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startWidth = width;
      let latestWidth = startWidth;

      document.documentElement.setAttribute("data-rail-resizing", "true");
      rail?.setAttribute("data-rail-resizing", "true");

      const finish = (mode: "commit" | "cancel") => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onPointerCancel);
        window.removeEventListener("blur", onBlur);
        document.documentElement.removeAttribute("data-rail-resizing");
        rail?.removeAttribute("data-rail-resizing");
        if (draggedRef.current) {
          if (mode === "commit") onCommit(latestWidth);
          else onCancel();
        }
        cancelRef.current = null;
        if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture?.(pointerId);
      };
      const matches = (event: PointerEvent | undefined) =>
        event?.pointerId === undefined || event.pointerId === pointerId;
      const onMove = (event: PointerEvent) => {
        if (!matches(event)) return;
        const delta = event.clientX - startX;
        if (!draggedRef.current && Math.abs(delta) < RESIZE_DRAG_THRESHOLD) return;
        draggedRef.current = true;
        const next = clampToRange(startWidth + delta, RAIL_WIDTH_MIN, max);
        if (next === latestWidth) return;
        latestWidth = next;
        onChange(next);
      };
      const onUp = (event: PointerEvent) => {
        if (matches(event)) finish("commit");
      };
      const onPointerCancel = (event: PointerEvent) => {
        if (matches(event)) finish("cancel");
      };
      const onBlur = () => finish("cancel");

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("blur", onBlur);
      cancelRef.current = () => finish("cancel");
      handle.setPointerCapture?.(pointerId);
    },
    [max, onChange, onCancel, onCommit, width],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = (next: number) => {
        e.preventDefault();
        onCommit(clampToRange(next, RAIL_WIDTH_MIN, max));
      };
      if (e.key === "ArrowRight") step(width + RAIL_WIDTH_STEP);
      else if (e.key === "ArrowLeft") step(width - RAIL_WIDTH_STEP);
      else if (e.key === "Home") step(RAIL_WIDTH_MIN);
      else if (e.key === "End") step(max);
    },
    [max, onCommit, width],
  );

  if (max <= RAIL_WIDTH_MIN) return null;

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t(($) => $.rail.resize_width)}
      aria-valuemin={RAIL_WIDTH_MIN}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={onReset}
      data-slot="rail-resize-handle"
      data-rail-width-handle="true"
      className="absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize touch-none outline-none focus-visible:after:absolute focus-visible:after:inset-y-0 focus-visible:after:right-1 focus-visible:after:w-px focus-visible:after:bg-ring"
    />
  );
}
