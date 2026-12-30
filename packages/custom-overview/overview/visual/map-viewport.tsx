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
import {
  cameraBounds,
  constrain,
  fitCamera,
  limit,
  maxZoom as defaultMaxZoom,
  minZoom as defaultMinZoom,
  visit,
  zoomCamera,
  type Camera,
  type Point,
  type Size,
  type ViewBounds,
} from "./camera";
import { PlotButton, usePlotSize } from "@multica/views/common/plot-frame";

type Drag = { pointer: number; start: Point; camera: Camera; moved: boolean };
type Center = Point & { key: string; minimum?: number };
type Marker = Point & { color: string };
type Frame = { key: string; bounds: ViewBounds };
type ViewProps = {
  title: string;
  scene: Size;
  target?: Center | null;
  frame?: Frame | null;
  origin?: Point;
  markers?: Marker[];
  children: ReactNode | ((visible: ViewBounds, scale: number) => ReactNode);
  className?: string;
  onClear?: () => void;
  minScale?: number;
  maxScale?: number;
  minZoom?: number;
  maxZoom?: number;
  initialFrame?: ViewBounds | null;
  initialMaxScale?: number;
  initialScale?: number;
  initialWidthFit?: boolean;
  wheelPan?: boolean;
  overlay?: (camera: Camera) => ReactNode;
};

export function MapViewport({
  title,
  scene,
  target,
  frame,
  origin,
  markers,
  children,
  className,
  onClear,
  minScale,
  maxScale,
  minZoom,
  maxZoom,
  initialFrame,
  initialMaxScale,
  initialScale,
  initialWidthFit,
  wheelPan,
  overlay,
}: ViewProps) {
  const { t } = useT("overview");
  const { ref, width, height } = usePlotSize();
  const box = useMemo(() => ({ width, height }), [width, height]);
  const floor = minZoom ?? defaultMinZoom;
  const ceil = maxZoom ?? defaultMaxZoom;
  const [manual, setManual] = useState<Camera | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);
  const ignoreClick = useRef(false);
  const last = useRef<string | null>(null);
  const lastFrame = useRef<string | null>(null);
  const initial = useMemo(() => {
    if (initialWidthFit && box.width > 0) {
      const next = limit(box.width / scene.width, floor, ceil);
      return constrain({ x: 0, y: 0, scale: next }, scene, box, floor, ceil);
    }
    if (initialScale != null) {
      const next = limit(initialScale, floor, ceil);
      const worldWidth = scene.width * next;
      const x = worldWidth < box.width ? (box.width - worldWidth) / 2 : 0;
      return constrain({ x, y: 0, scale: next }, scene, box, floor, ceil);
    }
    if (initialFrame) {
      const spanX = Math.max(1, initialFrame.right - initialFrame.left);
      const spanY = Math.max(1, initialFrame.bottom - initialFrame.top);
      const cap = Math.max(floor, Math.min(ceil, initialMaxScale ?? 1.1));
      const next = limit(Math.min(box.width / spanX, box.height / spanY), floor, cap);
      const center = {
        x: (initialFrame.left + initialFrame.right) / 2,
        y: (initialFrame.top + initialFrame.bottom) / 2,
      };
      return constrain(
        { x: box.width / 2 - center.x * next, y: box.height / 2 - center.y * next, scale: next },
        scene,
        box,
        floor,
        ceil,
      );
    }
    const fit = fitCamera(scene, box, minScale, maxScale, floor, ceil);
    return origin ? visit(fit, origin, scene, box, 0, floor, ceil) : fit;
  }, [scene, box, origin, minScale, maxScale, floor, ceil, initialFrame, initialMaxScale, initialScale, initialWidthFit]);
  const camera = manual ? constrain(manual, scene, box, floor, ceil) : initial;
  const { x, y, scale } = camera;
  const visible = cameraBounds(camera, box);
  const fit = fitCamera(scene, box, minScale ?? floor, 1.3, floor, ceil);
  // Zoom buttons keep the visible content centered instead of a possibly
  // empty viewport center (wide level columns can leave gaps in the middle).
  const zoomAnchor = (): Point => {
    const center = { x: width / 2, y: height / 2 };
    if (!markers?.length) return center;
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (const marker of markers) {
      if (
        marker.x >= visible.left &&
        marker.x <= visible.right &&
        marker.y >= visible.top &&
        marker.y <= visible.bottom
      ) {
        sx += marker.x;
        sy += marker.y;
        count += 1;
      }
    }
    if (!count) return center;
    return { x: (sx / count) * scale + x, y: (sy / count) * scale + y };
  };
  const cropped = scene.width * scale > width + 1 || scene.height * scale > height + 1;
  const zoom = (value: number, at?: Point) =>
    setManual(zoomCamera(camera, value, at ?? zoomAnchor(), scene, box, floor, ceil));
  const showControls = width > 0 && height > 0;
  const miniPoints = useMemo(
    () => markers?.filter((_, index) => index % Math.ceil(markers.length / 240) === 0),
    [markers],
  );
  useLayoutEffect(() => {
    if (!target) {
      last.current = null;
      return;
    }
    if (!width || !height || target.key === last.current) return;
    last.current = target.key;
    setManual(visit({ x, y, scale }, target, scene, box, target.minimum, floor, ceil));
  }, [target, width, height, scene, box, x, y, scale, floor, ceil]);
  useLayoutEffect(() => {
    if (!frame) {
      lastFrame.current = null;
      return;
    }
    if (!width || !height || frame.key === lastFrame.current) return;
    lastFrame.current = frame.key;
    const spanX = Math.max(1, frame.bounds.right - frame.bounds.left);
    const spanY = Math.max(1, frame.bounds.bottom - frame.bounds.top);
    const cap = Math.max(floor, Math.min(ceil, 1.1));
    const next = limit(Math.min(width / spanX, height / spanY), floor, cap);
    const center = {
      x: (frame.bounds.left + frame.bounds.right) / 2,
      y: (frame.bounds.top + frame.bounds.bottom) / 2,
    };
    setManual(
      constrain(
        { x: width / 2 - center.x * next, y: height / 2 - center.y * next, scale: next },
        scene,
        box,
        floor,
        ceil,
      ),
    );
  }, [frame, width, height, scene, box, floor, ceil]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        const center = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        const factor = Math.exp(-limit(event.deltaY, -160, 160) * 0.006);
        setManual((prev) => {
          const current = prev ? constrain(prev, scene, box, floor, ceil) : initial;
          return zoomCamera(current, current.scale * factor, center, scene, box, floor, ceil);
        });
        return;
      }
      if (!wheelPan) return;
      event.preventDefault();
      const dx = event.shiftKey ? event.deltaY : event.deltaX;
      const dy = event.shiftKey ? 0 : event.deltaY;
      setManual((prev) => {
        const current = prev ? constrain(prev, scene, box, floor, ceil) : initial;
        return constrain(
          { x: current.x - dx, y: current.y - dy, scale: current.scale },
          scene,
          box,
          floor,
          ceil,
        );
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [ref, scene, box, initial, floor, ceil, wheelPan]);
  const finish = (e: PointerEvent) => {
    if (e.pointerId !== drag.current?.pointer) return;
    drag.current = null;
    setDragging(false);
  };
  return (
    <div className={"viz-viewport " + (className ?? "")}>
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
            start: { x: e.clientX, y: e.clientY },
            camera,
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
          const dx = e.clientX - current.start.x,
            dy = e.clientY - current.start.y;
          if (!current.moved) {
            if (Math.hypot(dx, dy) < 5) return;
            current.moved = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            ignoreClick.current = true;
          }
          setManual(
            constrain(
              { ...current.camera, x: current.camera.x + dx, y: current.camera.y + dy },
              scene,
              box,
              floor,
              ceil,
            ),
          );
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
          if (!(event.target as Element).closest('button,a,[role="button"]')) setManual(null);
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          const delta = 85;
          switch (e.key) {
            case "ArrowRight":
              setManual(constrain({ x: x - delta, y, scale }, scene, box, floor, ceil));
              break;
            case "ArrowLeft":
              setManual(constrain({ x: x + delta, y, scale }, scene, box, floor, ceil));
              break;
            case "ArrowUp":
              setManual(constrain({ x, y: y + delta, scale }, scene, box, floor, ceil));
              break;
            case "ArrowDown":
              setManual(constrain({ x, y: y - delta, scale }, scene, box, floor, ceil));
              break;
            case "0":
            case "Home":
              setManual(null);
              break;
            case "=":
            case "+":
              zoom(scale * 1.22);
              break;
            case "-":
              zoom(scale / 1.22);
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
        onFocus={(e) => {
          if (!e.target.matches(":focus-visible") || e.target === e.currentTarget) return;
          const p = e.target.getBoundingClientRect();
          const viewport = e.currentTarget.getBoundingClientRect();
          if (
            p.left < viewport.left ||
            p.right > viewport.right ||
            p.top < viewport.top ||
            p.bottom > viewport.bottom
          ) {
            const pos = {
              x: (p.left - viewport.left + p.width / 2 - x) / scale,
              y: (p.top - viewport.top + p.height / 2 - y) / scale,
            };
            setManual(visit(camera, pos, scene, box, 0, floor, ceil));
          }
        }}
      >
        {showControls && (
          <div
            className="viz-world"
            style={{
              width: scene.width,
              height: scene.height,
              transform: `translate3d(${x}px,${y}px,0) scale(${scale})`,
            }}
          >
            {typeof children === "function" ? children(visible, scale) : children}
          </div>
        )}
        {showControls && overlay ? <div className="viz-overlay">{overlay(camera)}</div> : null}
      </div>
      {cropped && showControls && miniPoints?.length ? (
        <button
          className="viz-mini"
          type="button"
          aria-label={t(($) => $.viz_mini)}
          title={t(($) => $.viz_mini)}
          onClick={(e) => {
            if (!e.detail) {
              setManual(fit);
              return;
            }
            const r = e.currentTarget.getBoundingClientRect();
            const pos = {
              x: ((e.clientX - r.left) * scene.width) / r.width,
              y: ((e.clientY - r.top) * scene.height) / r.height,
            };
            setManual(visit(camera, pos, scene, box, 0, floor, ceil));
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
              x={(126 * visible.left) / scene.width}
              y={(65 * visible.top) / scene.height}
              width={Math.max(3, (126 * width) / scale / scene.width)}
              height={Math.max(3, (65 * height) / scale / scene.height)}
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
            disabled={scale <= floor}
            onClick={() => zoom(scale / 1.22)}
          >
            <Minus />
          </PlotButton>
          <button
            type="button"
            className="viz-zoom"
            title={t(($) => $.viz_zoom_actual)}
            onClick={() => zoom(1)}
          >
            {Math.round(scale * 100)}%
          </button>
          <PlotButton
            title={t(($) => $.viz_zoom_in)}
            disabled={scale >= ceil}
            onClick={() => zoom(scale * 1.22)}
          >
            <Plus />
          </PlotButton>
          <PlotButton title={t(($) => $.viz_fit)} onClick={() => setManual(fit)}>
            <Scan />
          </PlotButton>
          <PlotButton title={t(($) => $.viz_reset)} onClick={() => setManual(null)}>
            <RotateCcw />
          </PlotButton>
        </div>
      </div>
    </div>
  );
}
