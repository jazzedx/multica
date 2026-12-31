"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Minus, Plus, RotateCcw, Scan } from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import { PlotButton, usePlotSize } from "@multica/views/common/plot-frame";
import type { ViewBounds } from "./camera";

export const FOREST_DETAIL_ZOOM = 0.86;
const MAX_ZOOM = 1.8;

export type ForestFocus = {
  key: string;
  bounds?: ViewBounds;
  point?: { x: number; y: number };
  minimum?: number;
};

export type ForestView = {
  projectX: (worldX: number) => number;
  projectY: (worldY: number) => number;
  detailed: boolean;
  cardWidth: number;
  zoom: number;
  sx: number;
  width: number;
  height: number;
  visible: { top: number; bottom: number };
};

type Drag = { pointer: number; startY: number; offset: number; moved: boolean };

function clamp(value: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(value, hi));
}

type Props = {
  title: string;
  scene: { width: number; height: number };
  axis: Array<{ level: number; x: number }>;
  markers?: Array<{ x: number; y: number; color: string }>;
  focus?: ForestFocus | null;
  onClear?: () => void;
  children: (view: ForestView) => ReactNode;
};

/**
 * Forest viewport: the level columns always fit the canvas width, so only
 * the vertical axis zooms. Wheel zooms around the pointer; dragging or the
 * minimap moves vertically.
 */
export function ForestViewport({
  title,
  scene,
  axis,
  markers,
  focus,
  onClear,
  children,
}: Props) {
  const { t } = useT("overview");
  const { ref, width, height } = usePlotSize();
  const [zoomState, setZoomState] = useState<number | null>(null);
  const [offsetY, setOffsetY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);
  const ignoreClick = useRef(false);
  const lastFocus = useRef<string | null>(null);

  const sx = width > 0 ? width / scene.width : 1;
  const maxDepth = Math.max(0, axis.length - 1);
  const gap = 10;
  const cardWidth = Math.min(
    200,
    Math.max(110, (width - (maxDepth + 2) * gap) / Math.max(1, maxDepth + 1)),
  );
  const rawZoom = zoomState ?? sx;
  const fitZoom = height > 0 ? height / scene.height : sx;
  const minZoom = Math.max(0.01, Math.min(sx * 0.5, fitZoom));
  const clampZoom = (value: number) => clamp(value, minZoom, MAX_ZOOM);
  const zoom = clampZoom(rawZoom);
  const detailed = zoom >= FOREST_DETAIL_ZOOM;
  // Keep the level columns at the same screen positions in both dot and
  // card modes so horizontal fit never shifts while zooming vertically.
  const edge = cardWidth / 2 + gap;
  const clampOffset = (value: number, atZoom: number) => {
    const content = scene.height * atZoom;
    if (content <= height) return 0;
    return clamp(value, height - content, 0);
  };
  const offset = clampOffset(offsetY, zoom);
  const cameraRef = useRef({ zoom, offset });
  cameraRef.current = { zoom, offset };
  const metricsRef = useRef({ minZoom, height, width });
  metricsRef.current = { minZoom, height, width };

  const visible = useMemo(
    () => ({
      top: -offset / zoom,
      bottom: (height - offset) / zoom,
    }),
    [offset, zoom, height],
  );

  const projectX = (worldX: number) => {
    if (axis.length <= 1) return edge;
    const first = axis[0]!.x;
    const last = axis[axis.length - 1]!.x;
    const ratio = last > first ? clamp((worldX - first) / (last - first), 0, 1) : 0;
    return edge + ratio * Math.max(0, width - 2 * edge);
  };
  const projectY = (worldY: number) => worldY * zoom + offset;

  const applyZoom = (nextZoom: number, anchorY: number) => {
    const current = cameraRef.current;
    const next = clampZoom(nextZoom);
    const worldY = (anchorY - current.offset) / current.zoom;
    setZoomState(next);
    setOffsetY(clampOffset(anchorY - worldY * next, next));
  };
  const anchorY = () => {
    const current = cameraRef.current;
    if (!markers?.length) return height / 2;
    const top = -current.offset / current.zoom;
    const bottom = (height - current.offset) / current.zoom;
    let sum = 0;
    let count = 0;
    for (const marker of markers) {
      if (marker.y >= top && marker.y <= bottom) {
        sum += marker.y;
        count += 1;
      }
    }
    return count ? (sum / count) * current.zoom + current.offset : height / 2;
  };
  const reset = () => {
    setZoomState(null);
    setOffsetY(0);
  };

  useLayoutEffect(() => {
    if (!focus) {
      lastFocus.current = null;
      return;
    }
    if (!width || !height || focus.key === lastFocus.current) return;
    lastFocus.current = focus.key;
    if (focus.bounds) {
      const spanY = Math.max(1, focus.bounds.bottom - focus.bounds.top);
      const next = clampZoom(clamp(height / spanY, FOREST_DETAIL_ZOOM * 1.05, 1.6));
      const centerY = (focus.bounds.top + focus.bounds.bottom) / 2;
      setZoomState(next);
      setOffsetY(clampOffset(height / 2 - centerY * next, next));
    } else if (focus.point) {
      const current = cameraRef.current;
      const next = clampZoom(Math.max(current.zoom, focus.minimum ?? 1.05));
      setZoomState(next);
      setOffsetY(clampOffset(height / 2 - focus.point.y * next, next));
    }
  }, [focus, width, height, minZoom]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (!event.deltaY) return;
      const rect = el.getBoundingClientRect();
      const anchor = event.clientY - rect.top;
      const current = cameraRef.current;
      const metrics = metricsRef.current;
      const factor = Math.exp(-clamp(event.deltaY, -160, 160) * 0.002);
      const next = clamp(current.zoom * factor, metrics.minZoom, MAX_ZOOM);
      const worldY = (anchor - current.offset) / current.zoom;
      setZoomState(next);
      setOffsetY(
        scene.height * next <= metrics.height
          ? 0
          : clamp(anchor - worldY * next, metrics.height - scene.height * next, 0),
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [ref, scene.height]);

  const finish = (e: PointerEvent) => {
    if (e.pointerId !== drag.current?.pointer) return;
    drag.current = null;
    setDragging(false);
  };
  const cropped = scene.height * zoom > height + 1;
  const miniPoints = useMemo(
    () => markers?.filter((_, index) => index % Math.ceil(markers.length / 240) === 0),
    [markers],
  );
  const showControls = width > 0 && height > 0;

  return (
    <div className="viz-viewport">
      <div
        className="viz-camera viz-dots"
        ref={ref}
        role="group"
        aria-label={title}
        tabIndex={0}
        data-dragging={dragging || undefined}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          ignoreClick.current = false;
          drag.current = {
            pointer: e.pointerId,
            startY: e.clientY,
            offset,
            moved: false,
          };
        }}
        onPointerMove={(e) => {
          const current = drag.current;
          if (!current || current.pointer !== e.pointerId) return;
          if (e.buttons === 0) {
            finish(e);
            return;
          }
          const dy = e.clientY - current.startY;
          if (!current.moved) {
            if (Math.abs(dy) < 5) return;
            current.moved = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            ignoreClick.current = true;
          }
          setOffsetY(clampOffset(current.offset + dy, cameraRef.current.zoom));
        }}
        onPointerUp={finish}
        onLostPointerCapture={finish}
        onPointerCancel={finish}
        onClickCapture={(event) => {
          if (ignoreClick.current && event.detail > 0) {
            event.stopPropagation();
            event.preventDefault();
            ignoreClick.current = false;
          }
        }}
        onClick={(event) => {
          if (!(event.target as Element).closest('button,a,[role="button"]')) onClear?.();
        }}
        onDoubleClick={(event) => {
          if (!(event.target as Element).closest('button,a,[role="button"]')) reset();
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          const current = cameraRef.current;
          switch (e.key) {
            case "ArrowDown":
              setOffsetY(clampOffset(current.offset - 85, current.zoom));
              break;
            case "ArrowUp":
              setOffsetY(clampOffset(current.offset + 85, current.zoom));
              break;
            case "0":
            case "Home":
              reset();
              break;
            case "=":
            case "+":
              applyZoom(current.zoom * 1.3, height / 2);
              break;
            case "-":
              applyZoom(current.zoom / 1.3, height / 2);
              break;
            case "Escape":
              if (!onClear) return;
              onClear();
              break;
            default:
              return;
          }
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {showControls && (
          <>
            <div className="viz-forest-surface">
              {children({
                projectX,
                projectY,
                detailed,
                cardWidth,
                zoom,
                sx,
                width,
                height,
                visible,
              })}
            </div>
            <div className="viz-overlay">
              <div className="viz-forest-sticky-axis" aria-hidden="true">
                {axis.map((item) => (
                  <span key={item.level} style={{ left: projectX(item.x) }}>
                    {t(($) => $.hierarchy_level, { count: item.level })}
                  </span>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
      {cropped && showControls && miniPoints?.length ? (
        <button
          className="viz-mini"
          type="button"
          aria-label={t(($) => $.viz_mini)}
          title={t(($) => $.viz_mini)}
          onClick={(e) => {
            if (!e.detail) {
              reset();
              return;
            }
            const r = e.currentTarget.getBoundingClientRect();
            const worldY = ((e.clientY - r.top) * scene.height) / r.height;
            const current = cameraRef.current;
            setOffsetY(clampOffset(height / 2 - worldY * current.zoom, current.zoom));
          }}
        >
          <svg viewBox="0 0 126 65" width="126" height="65" preserveAspectRatio="none" aria-hidden="true">
            {miniPoints.map((point, i) => (
              <circle
                key={i}
                cx={(126 * point.x) / scene.width}
                cy={(65 * point.y) / scene.height}
                r="2"
                fill={point.color}
              />
            ))}
            <rect
              x="0"
              y={(65 * visible.top) / scene.height}
              width="126"
              height={Math.max(3, (65 * (visible.bottom - visible.top)) / scene.height)}
              fill="var(--viz-active)"
              stroke="var(--viz-aqua)"
              strokeWidth="1.5"
              rx="2"
            />
          </svg>
        </button>
      ) : null}
      <div className="viz-pan-tools">
        <span className="viz-note">{t(($) => $.viz_drag_map)}</span>
        <div className="viz-row">
          <PlotButton
            title={t(($) => $.viz_zoom_out)}
            disabled={zoom <= minZoom}
            onClick={() => applyZoom(zoom / 1.3, anchorY())}
          >
            <Minus />
          </PlotButton>
          <button
            type="button"
            className="viz-zoom"
            title={t(($) => $.viz_zoom_actual)}
            onClick={() => applyZoom(1, height / 2)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <PlotButton
            title={t(($) => $.viz_zoom_in)}
            disabled={zoom >= MAX_ZOOM}
            onClick={() => applyZoom(zoom * 1.3, anchorY())}
          >
            <Plus />
          </PlotButton>
          <PlotButton
            title={t(($) => $.viz_fit)}
            onClick={() => {
              setZoomState(clampZoom(fitZoom));
              setOffsetY(0);
            }}
          >
            <Scan />
          </PlotButton>
          <PlotButton title={t(($) => $.viz_reset)} onClick={reset}>
            <RotateCcw />
          </PlotButton>
        </div>
      </div>
    </div>
  );
}
